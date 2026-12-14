import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import { authenticate } from "../../auth/services/auth.service.js";
import { requireAnonymousSession } from "../../anonymous/services/anonymous.service.js";
import type { MessageListInput, SendMessageInput, ReadMessagesInput } from "../schemas/messages.schema.js";
import { publishMessageEvent } from "./messages.events.js";

export class MessagesError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type MessageCredential = { kind: "user" | "anonymous"; token: string };
type Tx = Prisma.TransactionClient;
type Principal = { kind: "user"; userId: string; role: "STUDENT" | "PSYCHOLOGIST" | "ADMIN" } | { kind: "anonymous"; anonymousAccessId: string; ticketId: string };
type Participant = { principal: Principal; side: "AUTHOR" | "PSYCHOLOGIST" };
const working = ["IN_PROGRESS", "WAITING_FOR_USER"] as const;
const stateSelect = { id: true, authorId: true, isAnonymous: true, status: true, priority: true, assignedPsychologistId: true, messageSequence: true, firstResponseAt: true, activeAssignment: { select: { id: true, ticketId: true, psychologistId: true, outcome: true } } } satisfies Prisma.TicketSelect;
type TicketState = Prisma.TicketGetPayload<{ select: typeof stateSelect }>;
const messageSelect = { id: true, ticketId: true, senderUserId: true, senderType: true, clientMessageId: true, sequence: true, body: true, createdAt: true, attachments: { where: { scanStatus: "CLEAN" }, select: { id: true, fileName: true, mimeType: true, size: true, createdAt: true } }, readReceipts: { select: { readerUserId: true, anonymousAccessId: true, readAt: true } } } satisfies Prisma.TicketMessageSelect;
type DbMessage = Prisma.TicketMessageGetPayload<{ select: typeof messageSelect }>;
const readMessageSelect = { id: true, senderType: true } satisfies Prisma.TicketMessageSelect;
type ReadMessageRow = Prisma.TicketMessageGetPayload<{ select: typeof readMessageSelect }>;
function notFound(): never { throw new MessagesError(404, "TICKET_NOT_FOUND", "Обращение не найдено"); }
function invalidSession(): never { throw new MessagesError(401, "INVALID_SESSION", "Сессия недействительна"); }
function conflict(message = "Конфликт изменений. Повторите запрос"): never { throw new MessagesError(409, "MESSAGE_CONFLICT", message); }
function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }
function isWorking(ticket: TicketState): boolean { return working.some(status => status === ticket.status); }
export function credentialFromToken(token: unknown): MessageCredential {
  if (typeof token !== "string" || token.length > 4096 || !token || /\s/.test(token)) invalidSession();
  return { kind: token.startsWith("nla_") ? "anonymous" : "user", token };
}
async function transaction<T>(credential: MessageCredential, ticketId: string | undefined, fn: (tx: Tx, principal: Principal) => Promise<T>): Promise<T> {
  // JWT verification is repeated for every operation, including socket events.
  const verified = credential.kind === "user" ? await authenticate(credential.token) : null;
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx: Tx) => {
        if (credential.kind === "anonymous") {
          const session = await requireAnonymousSession(tx, credential.token, ticketId);
          return fn(tx, { kind: "anonymous", anonymousAccessId: session.anonymousAccessId, ticketId: session.ticketId });
        }
        if (!verified) invalidSession();
        const session = await tx.userSession.findFirst({ where: { id: verified.sessionId, userId: verified.user.id, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } }, select: { user: { select: { id: true, role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } } });
        if (!session || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) invalidSession();
        return fn(tx, { kind: "user", userId: session.user.id, role: session.user.role });
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (hasCode(error, "P2034") || hasCode(error, "P2002")) { if (attempt < 2) continue; conflict(); }
      if (hasCode(error, "P2025")) conflict();
      throw error;
    }
  }
}
export async function verifyMessageCredential(credential: MessageCredential): Promise<void> { await transaction(credential, undefined, async () => undefined); }
async function access(tx: Tx, principal: Principal, ticketId: string): Promise<{ ticket: TicketState; participant: Participant }> {
  const ticket = await tx.ticket.findUnique({ where: { id: ticketId }, select: stateSelect });
  if (!ticket) notFound();
  if (principal.kind === "anonymous") {
    if (principal.ticketId !== ticket.id || !ticket.isAnonymous || ticket.authorId !== null) notFound();
    return { ticket, participant: { principal, side: "AUTHOR" } };
  }
  if (!ticket.isAnonymous && ticket.authorId === principal.userId) return { ticket, participant: { principal, side: "AUTHOR" } };
  const assignment = ticket.activeAssignment;
  if (principal.role === "PSYCHOLOGIST" && isWorking(ticket) && ticket.assignedPsychologistId === principal.userId && assignment?.ticketId === ticket.id && assignment.psychologistId === principal.userId && assignment.outcome === "ACTIVE") return { ticket, participant: { principal, side: "PSYCHOLOGIST" } };
  return notFound();
}
function canSend(ticket: TicketState, participant: Participant): boolean {
  return isWorking(ticket) || (participant.side === "AUTHOR" && (ticket.status === "NEW" || ticket.status === "REOPENED"));
}
export async function getChatAccess(credential: MessageCredential, ticketId: string) {
  return transaction(credential, ticketId, async (tx, principal) => {
    const { ticket, participant } = await access(tx, principal, ticketId);
    return { ticketId, side: participant.side, canSend: canSend(ticket, participant), status: ticket.status, priority: ticket.priority, assignmentId: ticket.activeAssignment?.id ?? null, lastSequence: ticket.messageSequence };
  });
}
function mine(message: DbMessage, participant: Participant): boolean {
  if (message.senderType !== participant.side) return false;
  return participant.principal.kind === "anonymous" ? message.senderUserId === null : message.senderUserId === participant.principal.userId;
}
function wire(message: DbMessage, participant: Participant) {
  const { senderUserId: _sender, readReceipts, ...rest } = message;
  const isMine = mine(message, participant);
  const readByMe = readReceipts.some((r: DbMessage["readReceipts"][number]) => participant.principal.kind === "anonymous" ? r.anonymousAccessId === participant.principal.anonymousAccessId : r.readerUserId === participant.principal.userId);
  return { ...rest, isMine, readByMe, readByOther: isMine && readReceipts.length > 0 };
}
export async function listMessages(credential: MessageCredential, ticketId: string, input: MessageListInput) {
  return transaction(credential, ticketId, async (tx, principal) => {
    const { ticket, participant } = await access(tx, principal, ticketId);
    const { afterSequence, beforeSequence, limit } = input;
    const forward = afterSequence !== undefined;
    const where: Prisma.TicketMessageWhereInput = { ticketId };
    if (afterSequence !== undefined) {
      where.sequence = { gt: afterSequence };
    } else if (beforeSequence !== undefined) {
      where.sequence = { lt: beforeSequence };
    }
    const rows: DbMessage[] = await tx.ticketMessage.findMany({
      where,
      select: messageSelect,
      orderBy: { sequence: forward ? "asc" : "desc" },
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const selected = rows.slice(0, limit);
    if (!forward) selected.reverse();
    const items = selected.map((row: DbMessage) => wire(row, participant));
    return { items, hasMore, oldestSequence: items[0]?.sequence ?? null, newestSequence: items[items.length - 1]?.sequence ?? null, lastSequence: ticket.messageSequence, canSend: canSend(ticket, participant) };
  });
}
export type ScannedAttachment = { fileName: string; mimeType: string; data: Uint8Array };
type OutboundMessage = { clientMessageId: string; body: string | null };
export async function sendMessage(credential: MessageCredential, ticketId: string, input: SendMessageInput) {
  return saveMessage(credential, ticketId, input);
}
export async function sendAttachmentMessage(credential: MessageCredential, ticketId: string, input: OutboundMessage, attachment: ScannedAttachment) {
  return saveMessage(credential, ticketId, input, attachment);
}
async function saveMessage(credential: MessageCredential, ticketId: string, input: OutboundMessage, attachment?: ScannedAttachment) {
  const result = await transaction(credential, ticketId, async (tx, principal) => {
    const { ticket, participant } = await access(tx, principal, ticketId);
    const existing = await tx.ticketMessage.findUnique({ where: { ticketId_clientMessageId: { ticketId, clientMessageId: input.clientMessageId } }, select: messageSelect });
    if (existing) {
      if (!mine(existing, participant) || existing.body !== input.body) conflict("clientMessageId уже использован");
      const files = await tx.attachment.findMany({ where: { messageId: existing.id }, select: { fileName: true, mimeType: true, size: true, data: true, scanStatus: true }, take: 2 });
      if (attachment) {
        const file = files[0];
        if (files.length !== 1 || !file || file.scanStatus !== "CLEAN" || file.fileName !== attachment.fileName || file.mimeType !== attachment.mimeType || file.size !== attachment.data.byteLength || !Buffer.from(file.data).equals(Buffer.from(attachment.data))) conflict("clientMessageId уже использован");
      } else if (files.length) conflict("clientMessageId уже использован");
      return { message: wire(existing, participant), duplicate: true, statusChanged: false };
    }
    if (!canSend(ticket, participant)) throw new MessagesError(409, "CHAT_READ_ONLY", "Переписка доступна только для чтения");
    if (ticket.messageSequence >= 4294967295) conflict("Достигнут предел сообщений");
    const now = new Date();
    const statusChanged = participant.side === "AUTHOR" && ticket.status === "WAITING_FOR_USER";
    const updated = await tx.ticket.updateMany({ where: { id: ticketId, messageSequence: ticket.messageSequence, status: ticket.status, assignedPsychologistId: ticket.assignedPsychologistId }, data: { messageSequence: { increment: 1 }, lastMessageAt: now, ...(participant.side === "PSYCHOLOGIST" && !ticket.firstResponseAt ? { firstResponseAt: now } : {}), ...(statusChanged ? { status: "IN_PROGRESS" as const } : {}) } });
    if (updated.count !== 1) conflict();
    const data: Prisma.TicketMessageUncheckedCreateInput = {
      ticketId,
      senderUserId: principal.kind === "user" ? principal.userId : null,
      senderType: participant.side,
      clientMessageId: input.clientMessageId,
      sequence: ticket.messageSequence + 1,
      body: input.body,
      createdAt: now,
    };
    if (attachment) {
      data.attachments = { create: {
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        size: attachment.data.byteLength,
        data: new Uint8Array(attachment.data),
        scanStatus: "CLEAN",
        scannedAt: now,
      } };
    }
    const row: DbMessage = await tx.ticketMessage.create({ data, select: messageSelect });
    if (statusChanged) await tx.ticketStatusHistory.create({ data: { ticketId, actorType: principal.kind === "user" ? "USER" : "ANONYMOUS", actorUserId: principal.kind === "user" ? principal.userId : null, fromStatus: "WAITING_FOR_USER", toStatus: "IN_PROGRESS" } });
    return { message: wire(row, participant), duplicate: false, statusChanged };
  });
  if (!result.duplicate) {
    publishMessageEvent({ type: "message:new", ticketId });
    if (result.statusChanged) publishMessageEvent({ type: "ticket:updated", ticketId });
  }
  return { message: result.message, duplicate: result.duplicate };
}
export async function markMessagesRead(credential: MessageCredential, ticketId: string, input: ReadMessagesInput) {
  const result = await transaction(credential, ticketId, async (tx, principal) => {
    const { participant } = await access(tx, principal, ticketId);
    const ids: string[] = [...new Set<string>(input.messageIds)];
    const where: Prisma.TicketMessageWhereInput = { ticketId, id: { in: ids } };
    const rows: ReadMessageRow[] = await tx.ticketMessage.findMany({ where, select: readMessageSelect });
    if (rows.length !== ids.length) throw new MessagesError(404, "MESSAGE_NOT_FOUND", "Сообщение не найдено");
    const incoming = rows.filter((row: ReadMessageRow) => row.senderType !== participant.side);
    const data: Prisma.MessageReadReceiptCreateManyInput[] = incoming.map((row: ReadMessageRow) => ({
      messageId: row.id,
      readerUserId: principal.kind === "user" ? principal.userId : null,
      anonymousAccessId: principal.kind === "anonymous" ? principal.anonymousAccessId : null,
    }));
    const result = data.length ? await tx.messageReadReceipt.createMany({ data, skipDuplicates: true }) : { count: 0 };
    return { marked: result.count };
  });
  if (result.marked) publishMessageEvent({ type: "message:read", ticketId });
  return result;
}
export async function downloadChatAttachment(credential: MessageCredential, ticketId: string, attachmentId: string) {
  return transaction(credential, ticketId, async (tx, principal) => {
    await access(tx, principal, ticketId);
    const file = await tx.attachment.findFirst({ where: { id: attachmentId, scanStatus: "CLEAN", message: { ticketId } }, select: { fileName: true, mimeType: true, size: true, data: true } });
    if (!file) throw new MessagesError(404, "ATTACHMENT_NOT_FOUND", "Вложение не найдено");
    return file;
  });
}
