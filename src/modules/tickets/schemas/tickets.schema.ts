import { z } from "zod";

// MARK: Fields
const uuid = z.string().uuid();
const type = z.enum(["CONSULTATION", "INCIDENT_REPORT", "SUPPORT_REQUEST"]);
const status = z.enum(["NEW", "IN_PROGRESS", "WAITING_FOR_USER", "RESOLVED", "CLOSED", "REOPENED"]);
const priority = z.enum(["LOW", "NORMAL", "HIGH", "CRITICAL"]);
const page = z.string().regex(/^[1-9]\d{0,4}$/).transform(Number);
const limit = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((n) => n <= 100, "Максимум 100 записей");
export const ticketParamsSchema = z.object({ id: uuid }).strict();
export const createTicketSchema = z.object({ categoryId: uuid, type: type.optional(), subject: z.string().trim().min(1).max(255), description: z.string().trim().min(1).max(10000), urgentRequested: z.boolean().optional() }).strict();
export const listTicketsSchema = z.object({ categoryId: uuid.optional(), type: type.optional(), status: status.optional(), priority: priority.optional(), page: page.optional(), limit: limit.optional() }).strict().transform((q) => ({ ...q, page: q.page ?? 1, limit: q.limit ?? 20 }));
export const listHistorySchema = z.object({ outcome: z.enum(["RELEASED", "COMPLETED"]).optional(), page: page.optional(), limit: limit.optional() }).strict().transform((q) => ({ ...q, page: q.page ?? 1, limit: q.limit ?? 20 }));
export const updateTicketStatusSchema = z.object({ status: z.enum(["IN_PROGRESS", "WAITING_FOR_USER"]) }).strict();
export const updateTicketPrioritySchema = z.object({ priority }).strict();
export const createTicketNoteSchema = z.object({ body: z.string().trim().min(1).max(10000) }).strict();
export const emptyBodySchema = z.object({}).strict();
export const paginationSchema = z.object({ page: page.optional(), limit: limit.optional() }).strict().transform((q) => ({ page: q.page ?? 1, limit: q.limit ?? 20 }));
export type CreateTicketInput = z.infer<typeof createTicketSchema>;
export type ListTicketsInput = z.infer<typeof listTicketsSchema>;
export type ListHistoryInput = z.infer<typeof listHistorySchema>;
export type UpdateTicketStatusInput = z.infer<typeof updateTicketStatusSchema>;
export type UpdateTicketPriorityInput = z.infer<typeof updateTicketPrioritySchema>;
export type CreateTicketNoteInput = z.infer<typeof createTicketNoteSchema>;
export type PaginationInput = z.infer<typeof paginationSchema>;
