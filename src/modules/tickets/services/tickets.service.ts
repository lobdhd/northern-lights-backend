import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateTicketInput, ListTicketsInput, ListHistoryInput, UpdateTicketStatusInput, UpdateTicketPriorityInput, CreateTicketNoteInput, PaginationInput } from "../schemas/tickets.schema.js";

// MARK: Errors and contracts
export class TicketsError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type TicketActor = { userId: string; sessionId: string };
type Tx = Prisma.TransactionClient;
type Role = "STUDENT" | "PSYCHOLOGIST" | "ADMIN";
type Status = "NEW" | "IN_PROGRESS" | "WAITING_FOR_USER" | "RESOLVED" | "CLOSED" | "REOPENED";
type Priority = "LOW" | "NORMAL" | "HIGH" | "CRITICAL";
type Principal = { id: string; role: Role };
const openStatuses: Status[] = ["NEW", "REOPENED"];
const workingStatuses: Status[] = ["IN_PROGRESS", "WAITING_FOR_USER"];
const categorySelect = { id: true, code: true, name: true } satisfies Prisma.TicketCategorySelect;
const metadataSelect = { id: true, categoryId: true, category: { select: categorySelect }, type: true, status: true, priority: true, urgentRequested: true, isAnonymous: true, createdAt: true, updatedAt: true, triagedAt: true, resolvedAt: true, closedAt: true } satisfies Prisma.TicketSelect;
const adminSelect = { ...metadataSelect, assignedPsychologistId: true, firstResponseAt: true } satisfies Prisma.TicketSelect;
const ownSelect = { ...metadataSelect, subject: true, description: true, assignedPsychologistId: true, firstResponseAt: true, lastMessageAt: true } satisfies Prisma.TicketSelect;
const assignedSelect = { ...ownSelect, author: { select: { id: true, firstName: true, lastName: true, middleName: true } } } satisfies Prisma.TicketSelect;
const stateSelect = { id: true, authorId: true, isAnonymous: true, status: true, priority: true, assignedPsychologistId: true, triagedAt: true, activeAssignment: { select: { id: true, ticketId: true, psychologistId: true, outcome: true } } } satisfies Prisma.TicketSelect;
type TicketState = Prisma.TicketGetPayload<{ select: typeof stateSelect }>;
const noteSelect = { id: true, ticketId: true, psychologistId: true, body: true, createdAt: true, updatedAt: true } satisfies Prisma.TicketNoteSelect;
function notFound(): never { throw new TicketsError(404, "TICKET_NOT_FOUND", "Обращение не найдено"); }
function forbidden(): never { throw new TicketsError(403, "FORBIDDEN", "Недостаточно прав"); }
function conflict(message = "Состояние обращения изменилось. Обновите данные"): never { throw new TicketsError(409, "TICKET_CONFLICT", message); }
function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }

// MARK: Auth and transaction
async function principal(tx: Tx, actor: TicketActor): Promise<Principal> {
  const session = await tx.userSession.findFirst({ where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } }, select: { user: { select: { id: true, role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } } });
  if (!session || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) throw new TicketsError(401, "INVALID_SESSION", "Сессия недействительна");
  return { id: session.user.id, role: session.user.role };
}
async function transaction<T>(actor: TicketActor, fn: (tx: Tx, user: Principal) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await prisma.$transaction(async (tx) => fn(tx, await principal(tx, actor)), { isolationLevel: "Serializable" }); }
    catch (error) {
      if (hasCode(error, "P2034")) { if (attempt < 2) continue; conflict("Конфликт параллельных изменений. Повторите запрос"); }
      if (hasCode(error, "P2002") || hasCode(error, "P2025")) conflict();
      throw error;
    }
  }
}
async function audit(tx: Tx, user: Principal, id: string, action: string) {
  await tx.auditLog.create({ data: { actorUserId: user.id, targetType: "Ticket", targetId: id, action, outcome: "SUCCESS" } });
}
async function history(tx: Tx, user: Principal, id: string, change: { fromStatus?: Status; toStatus?: Status; fromPriority?: Priority; toPriority?: Priority }) {
  await tx.ticketStatusHistory.create({ data: { ticketId: id, actorType: "USER", actorUserId: user.id, ...change } });
}
async function state(tx: Tx, id: string): Promise<TicketState> {
  const item = await tx.ticket.findUnique({ where: { id }, select: stateSelect });
  if (!item) notFound();
  return item;
}
function isOwner(ticket: TicketState, user: Principal): boolean { return !ticket.isAnonymous && ticket.authorId === user.id; }
function isAssigned(ticket: TicketState, user: Principal): boolean {
  return user.role === "PSYCHOLOGIST" && ticket.assignedPsychologistId === user.id && workingStatuses.includes(ticket.status) && ticket.activeAssignment?.ticketId === ticket.id && ticket.activeAssignment.psychologistId === user.id && ticket.activeAssignment.outcome === "ACTIVE";
}
function requireAssigned(ticket: TicketState, user: Principal) { if (!isAssigned(ticket, user)) notFound(); }
function requireOwner(ticket: TicketState, user: Principal) { if (!isOwner(ticket, user)) notFound(); }
function assertUnassigned(ticket: TicketState) { if (ticket.assignedPsychologistId !== null || ticket.activeAssignment !== null) conflict("Обращение уже назначено или требует проверки"); }
function assignedWhere(userId: string): Prisma.TicketWhereInput {
  return { assignedPsychologistId: userId, status: { in: workingStatuses }, activeAssignment: { is: { psychologistId: userId, outcome: "ACTIVE" } } };
}
async function transition(tx: Tx, ticket: TicketState, data: Prisma.TicketUncheckedUpdateManyInput) {
  const changed = await tx.ticket.updateMany({ where: { id: ticket.id, status: ticket.status, priority: ticket.priority, assignedPsychologistId: ticket.assignedPsychologistId }, data });
  if (changed.count !== 1) conflict();
}
async function endAssignment(tx: Tx, ticket: TicketState, user: Principal, outcome: "RELEASED" | "COMPLETED", now: Date) {
  if (!ticket.activeAssignment) conflict();
  const changed = await tx.ticketAssignment.updateMany({ where: { id: ticket.activeAssignment.id, ticketId: ticket.id, activeTicketId: ticket.id, psychologistId: user.id, outcome: "ACTIVE" }, data: { activeTicketId: null, outcome, endedAt: now, endedById: user.id } });
  if (changed.count !== 1) conflict();
}
function pagination(input: PaginationInput, total: number) { return { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) }; }
function paging(input: PaginationInput) { return { skip: (input.page - 1) * input.limit, take: input.limit }; }
function filters(input: ListTicketsInput): Prisma.TicketWhereInput {
  return { ...(input.categoryId ? { categoryId: input.categoryId } : {}), ...(input.type ? { type: input.type } : {}), ...(input.status ? { status: input.status } : {}), ...(input.priority ? { priority: input.priority } : {}) };
}
const newest = [{ createdAt: "desc" }, { id: "desc" }] satisfies Prisma.TicketOrderByWithRelationInput[];
const queueOrder = [{ priority: "desc" }, { urgentRequested: "desc" }, { createdAt: "asc" }, { id: "asc" }] satisfies Prisma.TicketOrderByWithRelationInput[];

// MARK: Create and read
export async function createTicket(actor: TicketActor, input: CreateTicketInput) {
  return transaction(actor, async (tx, user) => {
    const category = await tx.ticketCategory.findFirst({ where: { id: input.categoryId, isActive: true }, select: { id: true, defaultPriority: true } });
    if (!category) throw new TicketsError(400, "INVALID_CATEGORY", "Категория недоступна");
    const priority: Priority = input.urgentRequested && (category.defaultPriority === "LOW" || category.defaultPriority === "NORMAL") ? "HIGH" : category.defaultPriority;
    const item = await tx.ticket.create({ data: { authorId: user.id, isAnonymous: false, categoryId: category.id, type: input.type ?? "SUPPORT_REQUEST", subject: input.subject, description: input.description, urgentRequested: input.urgentRequested ?? false, priority, status: "NEW" }, select: ownSelect });
    await history(tx, user, item.id, { toStatus: "NEW", toPriority: priority });
    await audit(tx, user, item.id, "ticket.created");
    return item;
  });
}
export async function listOwn(actor: TicketActor, input: ListTicketsInput) {
  return transaction(actor, async (tx, user) => {
    const where: Prisma.TicketWhereInput = { ...filters(input), authorId: user.id, isAnonymous: false };
    const total = await tx.ticket.count({ where });
    const items = await tx.ticket.findMany({ where, select: ownSelect, orderBy: newest, ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}
export async function listQueue(actor: TicketActor, input: ListTicketsInput) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "PSYCHOLOGIST" && user.role !== "ADMIN") forbidden();
    const where: Prisma.TicketWhereInput = { AND: [filters(input), { status: { in: openStatuses }, assignedPsychologistId: null, activeAssignment: { is: null } }, ...(user.role === "PSYCHOLOGIST" ? [{ OR: [{ authorId: null }, { authorId: { not: user.id } }] }] : [])] };
    const total = await tx.ticket.count({ where });
    const items = await tx.ticket.findMany({ where, select: metadataSelect, orderBy: queueOrder, ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}
export async function listAssigned(actor: TicketActor, input: ListTicketsInput) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "PSYCHOLOGIST") forbidden();
    const where: Prisma.TicketWhereInput = { AND: [filters(input), assignedWhere(user.id)] };
    const total = await tx.ticket.count({ where });
    const items = await tx.ticket.findMany({ where, select: ownSelect, orderBy: queueOrder, ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}
export async function listAssignmentHistory(actor: TicketActor, input: ListHistoryInput) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "PSYCHOLOGIST") forbidden();
    const where: Prisma.TicketAssignmentWhereInput = { psychologistId: user.id, outcome: input.outcome ?? { in: ["RELEASED", "COMPLETED"] } };
    const total = await tx.ticketAssignment.count({ where });
    const items = await tx.ticketAssignment.findMany({ where, select: { id: true, ticketId: true, outcome: true, assignedAt: true, endedAt: true, ticket: { select: metadataSelect } }, orderBy: [{ endedAt: "desc" }, { id: "desc" }], ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}
export async function listAdmin(actor: TicketActor, input: ListTicketsInput) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "ADMIN") forbidden();
    const where = filters(input);
    const total = await tx.ticket.count({ where });
    const items = await tx.ticket.findMany({ where, select: adminSelect, orderBy: newest, ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}
export async function getAdmin(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "ADMIN") forbidden();
    const item = await tx.ticket.findUnique({ where: { id }, select: adminSelect });
    if (!item) notFound();
    return item;
  });
}
export async function getTicket(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    if (isOwner(ticket, user)) return tx.ticket.findUniqueOrThrow({ where: { id }, select: ownSelect });
    requireAssigned(ticket, user);
    const item = await tx.ticket.findUniqueOrThrow({ where: { id }, select: assignedSelect });
    return { ...item, author: item.isAnonymous ? null : item.author };
  });
}
export async function listStatusHistory(actor: TicketActor, id: string, input: PaginationInput) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    if (!isOwner(ticket, user) && !isAssigned(ticket, user)) notFound();
    const where = { ticketId: id };
    const total = await tx.ticketStatusHistory.count({ where });
    const items = await tx.ticketStatusHistory.findMany({ where, select: { id: true, fromStatus: true, toStatus: true, fromPriority: true, toPriority: true, createdAt: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}

// MARK: Assignment lifecycle
export async function claimTicket(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "PSYCHOLOGIST") forbidden();
    const profile = await tx.psychologistProfile.findUnique({ where: { userId: user.id }, select: { isAcceptingTickets: true } });
    if (!profile?.isAcceptingTickets) throw new TicketsError(409, "PSYCHOLOGIST_NOT_ACCEPTING", "Приём обращений отключён");
    const ticket = await state(tx, id);
    if (ticket.authorId === user.id) forbidden();
    if (!openStatuses.includes(ticket.status)) conflict("Обращение уже недоступно для принятия");
    assertUnassigned(ticket);
    const now = new Date();
    await transition(tx, ticket, { status: "IN_PROGRESS", assignedPsychologistId: user.id, triagedAt: ticket.triagedAt ?? now });
    await tx.ticketAssignment.create({ data: { ticketId: id, activeTicketId: id, psychologistId: user.id, assignedAt: now, outcome: "ACTIVE" } });
    await history(tx, user, id, { fromStatus: ticket.status, toStatus: "IN_PROGRESS" });
    await audit(tx, user, id, "ticket.claimed");
    const item = await tx.ticket.findUniqueOrThrow({ where: { id }, select: assignedSelect });
    return { ...item, author: item.isAnonymous ? null : item.author };
  });
}
export async function releaseTicket(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireAssigned(ticket, user);
    await endAssignment(tx, ticket, user, "RELEASED", new Date());
    await transition(tx, ticket, { status: "NEW", assignedPsychologistId: null });
    await history(tx, user, id, { fromStatus: ticket.status, toStatus: "NEW" });
    await audit(tx, user, id, "ticket.released");
    return tx.ticket.findUniqueOrThrow({ where: { id }, select: metadataSelect });
  });
}
export async function updateTicketStatus(actor: TicketActor, id: string, input: UpdateTicketStatusInput) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireAssigned(ticket, user);
    if (ticket.status !== input.status) {
      await transition(tx, ticket, { status: input.status });
      await history(tx, user, id, { fromStatus: ticket.status, toStatus: input.status });
      await audit(tx, user, id, "ticket.status_changed");
    }
    return tx.ticket.findUniqueOrThrow({ where: { id }, select: ownSelect });
  });
}
export async function resolveTicket(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireAssigned(ticket, user);
    const now = new Date();
    await endAssignment(tx, ticket, user, "COMPLETED", now);
    await transition(tx, ticket, { status: "RESOLVED", assignedPsychologistId: null, resolvedAt: now, closedAt: null });
    await history(tx, user, id, { fromStatus: ticket.status, toStatus: "RESOLVED" });
    await audit(tx, user, id, "ticket.resolved");
    return tx.ticket.findUniqueOrThrow({ where: { id }, select: metadataSelect });
  });
}
export async function closeTicket(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireOwner(ticket, user);
    if (ticket.status === "CLOSED") return tx.ticket.findUniqueOrThrow({ where: { id }, select: ownSelect });
    if (ticket.status !== "RESOLVED") conflict("Закрыть можно только решённое обращение");
    assertUnassigned(ticket);
    await transition(tx, ticket, { status: "CLOSED", closedAt: new Date() });
    await history(tx, user, id, { fromStatus: ticket.status, toStatus: "CLOSED" });
    await audit(tx, user, id, "ticket.closed");
    return tx.ticket.findUniqueOrThrow({ where: { id }, select: ownSelect });
  });
}
export async function reopenTicket(actor: TicketActor, id: string) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireOwner(ticket, user);
    if (ticket.status !== "RESOLVED" && ticket.status !== "CLOSED") conflict("Повторно открыть можно только решённое или закрытое обращение");
    assertUnassigned(ticket);
    await transition(tx, ticket, { status: "REOPENED", resolvedAt: null, closedAt: null });
    await history(tx, user, id, { fromStatus: ticket.status, toStatus: "REOPENED" });
    await audit(tx, user, id, "ticket.reopened");
    return tx.ticket.findUniqueOrThrow({ where: { id }, select: ownSelect });
  });
}
export async function updateTicketPriority(actor: TicketActor, id: string, input: UpdateTicketPriorityInput) {
  return transaction(actor, async (tx, user) => {
    if (user.role !== "ADMIN" && user.role !== "PSYCHOLOGIST") forbidden();
    const ticket = await state(tx, id);
    if (user.role !== "ADMIN") requireAssigned(ticket, user);
    if (!openStatuses.includes(ticket.status) && !workingStatuses.includes(ticket.status)) conflict("Изменять приоритет можно только у открытых обращений");
    if (ticket.priority !== input.priority || !ticket.triagedAt) {
      await transition(tx, ticket, { priority: input.priority, triagedAt: ticket.triagedAt ?? new Date() });
      if (ticket.priority !== input.priority) await history(tx, user, id, { fromPriority: ticket.priority, toPriority: input.priority });
      await audit(tx, user, id, "ticket.priority_changed");
    }
    return tx.ticket.findUniqueOrThrow({ where: { id }, select: metadataSelect });
  });
}

// MARK: Private psychologist notes
export async function listNotes(actor: TicketActor, id: string, input: PaginationInput) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireAssigned(ticket, user);
    const where = { ticketId: id, psychologistId: user.id };
    const total = await tx.ticketNote.count({ where });
    const items = await tx.ticketNote.findMany({ where, select: noteSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], ...paging(input) });
    return { items, pagination: pagination(input, total) };
  });
}
export async function createNote(actor: TicketActor, id: string, input: CreateTicketNoteInput) {
  return transaction(actor, async (tx, user) => {
    const ticket = await state(tx, id);
    requireAssigned(ticket, user);
    const item = await tx.ticketNote.create({ data: { ticketId: id, psychologistId: user.id, body: input.body }, select: noteSelect });
    await audit(tx, user, id, "ticket.note_created");
    return item;
  });
}
