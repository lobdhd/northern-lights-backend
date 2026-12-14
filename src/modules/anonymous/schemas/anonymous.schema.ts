import { z } from "zod";
import { createTicketSchema, paginationSchema } from "../../tickets/schemas/tickets.schema.js";

// MARK: Validation
export const anonymousCreateSchema = createTicketSchema.extend({
  policyVersion: z.string().trim().min(1).max(50),
  policyAccepted: z.literal(true),
}).strict();
export const anonymousRecoverSchema = z.object({
  ticketId: z.string().uuid(),
  recoverySecret: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
}).strict();
export const anonymousParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const anonymousEmptySchema = z.object({}).strict();
export const anonymousHistorySchema = paginationSchema;
export type AnonymousCreateInput = z.infer<typeof anonymousCreateSchema>;
export type AnonymousRecoverInput = z.infer<typeof anonymousRecoverSchema>;
export type AnonymousHistoryInput = z.infer<typeof anonymousHistorySchema>;
