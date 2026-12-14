import { z } from "zod";

const uuid = z.string().uuid();
const seq = z.string().regex(/^\d{1,10}$/).transform(Number).refine(n => n <= 4294967295);
const limit = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine(n => n <= 100);
export const ticketParamsSchema = z.object({ ticketId: uuid }).strict();
export const messageListSchema = z.object({ afterSequence: seq.optional(), beforeSequence: seq.optional(), limit: limit.optional() }).strict().refine(q => q.afterSequence === undefined || q.beforeSequence === undefined, "Выберите один курсор").transform(q => ({ ...q, limit: q.limit ?? 30 }));
export const sendMessageSchema = z.object({ clientMessageId: uuid, body: z.string().trim().min(1).max(8000) }).strict();
export const readMessagesSchema = z.object({ messageIds: z.array(uuid).min(1).max(100) }).strict();
export const socketJoinSchema = ticketParamsSchema;
export const socketSendSchema = sendMessageSchema.extend({ ticketId: uuid }).strict();
export const socketReadSchema = readMessagesSchema.extend({ ticketId: uuid }).strict();
export const socketAuthSchema = z.object({ token: z.string().min(1).max(4096) });
export type MessageListInput = z.infer<typeof messageListSchema>;
export type SendMessageInput = z.infer<typeof sendMessageSchema>;
export type ReadMessagesInput = z.infer<typeof readMessagesSchema>;
