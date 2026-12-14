import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { AnonymousCreateInput, AnonymousRecoverInput, AnonymousHistoryInput } from "../schemas/anonymous.schema.js";

// MARK: Configuration and contracts
export class AnonymousError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
type Tx = Prisma.TransactionClient;
export type AnonymousPrincipal = { ticketId: string; anonymousAccessId: string; sessionId: string };
const sessionSeconds = 24 * 60 * 60;
const tokenPattern = /^nla_[A-Za-z0-9_-]{43}$/;
const ticketSelect = { id: true, categoryId: true, category: { select: { id: true, code: true, name: true } }, type: true, subject: true, description: true, status: true, priority: true, urgentRequested: true, isAnonymous: true, assignedPsychologistId: true, firstResponseAt: true, lastMessageAt: true, triagedAt: true, resolvedAt: true, closedAt: true, createdAt: true, updatedAt: true } satisfies Prisma.TicketSelect;
const dummyHash = createHash("sha256").update(randomBytes(32)).digest("hex");
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function secret(): string { return randomBytes(32).toString("base64url"); }
function equalHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex"); const y = Buffer.from(b, "hex");
  return x.length === y.length && timingSafeEqual(x, y);
}
function invalidSession(): never { throw new AnonymousError(401, "INVALID_ANONYMOUS_SESSION", "Анонимная сессия недействительна"); }
function invalidRecovery(): never { throw new AnonymousError(401, "INVALID_ANONYMOUS_RECOVERY", "Неверный номер обращения или секрет восстановления"); }
function notFound(): never { throw new AnonymousError(404, "TICKET_NOT_FOUND", "Обращение не найдено"); }
function conflict(message = "Состояние обращения изменилось. Повторите запрос"): never { throw new AnonymousError(409, "TICKET_CONFLICT", message); }
function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }
export function anonymousPolicy() {
  const policyVersion = process.env.AUTH_POLICY_VERSION;
  if (!policyVersion || policyVersion.length > 50) throw new Error("Missing or invalid AUTH_POLICY_VERSION");
  return { policyVersion };
}
async function transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(fn, { isolationLevel: "Serializable" }); }
    catch (error) {
      if (hasCode(error, "P2034")) { if (attempt < 2) continue; conflict(); }
      if (hasCode(error, "P2025") || hasCode(error, "P2002")) conflict();
      throw error;
    }
  }
}
async function createSession(tx: Tx, anonymousAccessId: string) {
  const sessionToken = `nla_${secret()}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + sessionSeconds * 1000);
  await tx.anonymousSession.create({ data: { anonymousAccessId, tokenHash: hash(sessionToken), expiresAt, lastUsedAt: now } });
  return { sessionToken, expiresAt, expiresIn: sessionSeconds };
}
async function audit(tx: Tx, ticketId: string, action: string) {
  await tx.auditLog.create({ data: { actorUserId: null, action, targetType: "Ticket", targetId: ticketId, outcome: "SUCCESS" } });
}

// MARK: Anonymous auth (reuse inside Messages / Attachments transactions)
export async function requireAnonymousSession(tx: Tx, token: string, ticketId?: string): Promise<AnonymousPrincipal> {
  if (!tokenPattern.test(token)) invalidSession();
  const session = await tx.anonymousSession.findUnique({ where: { tokenHash: hash(token) }, select: {
    id: true, revokedAt: true, expiresAt: true, anonymousAccess: { select: { id: true, ticketId: true, revokedAt: true, ticket: { select: { isAnonymous: true, authorId: true } } } },
  } });
  if (!session || session.revokedAt || session.expiresAt <= new Date() || session.anonymousAccess.revokedAt || !session.anonymousAccess.ticket.isAnonymous || session.anonymousAccess.ticket.authorId !== null) invalidSession();
  if (ticketId !== undefined && session.anonymousAccess.ticketId !== ticketId) notFound();
  return { ticketId: session.anonymousAccess.ticketId, anonymousAccessId: session.anonymousAccess.id, sessionId: session.id };
}

// MARK: Creation and recovery
export async function createAnonymousTicket(input: AnonymousCreateInput) {
  const { policyVersion } = anonymousPolicy();
  if (input.policyVersion !== policyVersion || input.policyAccepted !== true) throw new AnonymousError(409, "POLICY_VERSION_CHANGED", "Подтвердите актуальную политику");
  const recoverySecret = secret();
  return transaction(async (tx) => {
    const category = await tx.ticketCategory.findFirst({ where: { id: input.categoryId, isActive: true }, select: { id: true, defaultPriority: true } });
    if (!category) throw new AnonymousError(400, "INVALID_CATEGORY", "Категория недоступна");
    const priority = input.urgentRequested && (category.defaultPriority === "LOW" || category.defaultPriority === "NORMAL") ? "HIGH" : category.defaultPriority;
    const now = new Date();
    const ticket = await tx.ticket.create({ data: { authorId: null, isAnonymous: true, categoryId: category.id, type: input.type ?? "SUPPORT_REQUEST", subject: input.subject, description: input.description, urgentRequested: input.urgentRequested ?? false, priority, status: "NEW" }, select: ticketSelect });
    const access = await tx.anonymousAccess.create({ data: { ticketId: ticket.id, secretHash: hash(recoverySecret), policyVersion, policyAcceptedAt: now }, select: { id: true } });
    await tx.ticketStatusHistory.create({ data: { ticketId: ticket.id, actorType: "ANONYMOUS", actorUserId: null, toStatus: "NEW", toPriority: priority } });
    await audit(tx, ticket.id, "ticket.created");
    return { ticket, recoverySecret, ...await createSession(tx, access.id) };
  });
}
export async function recoverAnonymousSession(input: AnonymousRecoverInput) {
  return transaction(async (tx) => {
    const access = await tx.anonymousAccess.findUnique({ where: { ticketId: input.ticketId }, select: { id: true, secretHash: true, revokedAt: true, ticket: { select: { isAnonymous: true, authorId: true } } } });
    const valid = equalHash(hash(input.recoverySecret), access?.secretHash ?? dummyHash);
    if (!access || !valid || access.revokedAt || !access.ticket.isAnonymous || access.ticket.authorId !== null) invalidRecovery();
    await tx.anonymousSession.updateMany({ where: { anonymousAccessId: access.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return { ticketId: input.ticketId, ...await createSession(tx, access.id) };
  });
}
export async function logoutAnonymous(token: string) {
  return transaction(async (tx) => {
    const principal = await requireAnonymousSession(tx, token);
    await tx.anonymousSession.updateMany({ where: { id: principal.sessionId, revokedAt: null }, data: { revokedAt: new Date() } });
    return { revoked: true };
  });
}

// MARK: Ticket access and status lifecycle
export async function getAnonymousTicket(token: string, ticketId: string) {
  return transaction(async (tx) => {
    await requireAnonymousSession(tx, token, ticketId);
    const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select: ticketSelect });
    if (!ticket) notFound();
    return ticket;
  });
}
export async function listAnonymousHistory(token: string, ticketId: string, input: AnonymousHistoryInput) {
  return transaction(async (tx) => {
    await requireAnonymousSession(tx, token, ticketId);
    const where = { ticketId };
    const total = await tx.ticketStatusHistory.count({ where });
    const items = await tx.ticketStatusHistory.findMany({ where, select: { id: true, fromStatus: true, toStatus: true, fromPriority: true, toPriority: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], skip: (input.page - 1) * input.limit, take: input.limit });
    return { items, pagination: { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) } };
  });
}
async function changeStatus(token: string, ticketId: string, action: "close" | "reopen") {
  return transaction(async (tx) => {
    await requireAnonymousSession(tx, token, ticketId);
    const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select: { ...ticketSelect, activeAssignment: { select: { id: true } } } });
    if (!ticket) notFound();
    if (ticket.assignedPsychologistId !== null || ticket.activeAssignment !== null) conflict("Обращение ещё назначено психологу");
    if (action === "close" && ticket.status === "CLOSED") return tx.ticket.findUniqueOrThrow({ where: { id: ticketId }, select: ticketSelect });
    if (action === "close" && ticket.status !== "RESOLVED") conflict("Закрыть можно только решённое обращение");
    if (action === "reopen" && ticket.status !== "RESOLVED" && ticket.status !== "CLOSED") conflict("Повторно открыть можно только решённое или закрытое обращение");
    const nextStatus = action === "close" ? "CLOSED" : "REOPENED";
    const data: Prisma.TicketUncheckedUpdateManyInput = action === "close" ? { status: nextStatus, closedAt: new Date() } : { status: nextStatus, resolvedAt: null, closedAt: null };
    const changed = await tx.ticket.updateMany({ where: { id: ticketId, status: ticket.status, isAnonymous: true, authorId: null, assignedPsychologistId: null, activeAssignment: { is: null } }, data });
    if (changed.count !== 1) conflict();
    await tx.ticketStatusHistory.create({ data: { ticketId, actorType: "ANONYMOUS", actorUserId: null, fromStatus: ticket.status, toStatus: nextStatus } });
    await audit(tx, ticketId, action === "close" ? "ticket.closed" : "ticket.reopened");
    return tx.ticket.findUniqueOrThrow({ where: { id: ticketId }, select: ticketSelect });
  });
}
export async function closeAnonymousTicket(token: string, ticketId: string) { return changeStatus(token, ticketId, "close"); }
export async function reopenAnonymousTicket(token: string, ticketId: string) { return changeStatus(token, ticketId, "reopen"); }
