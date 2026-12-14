import { z } from "zod";

const uuid = z.string().uuid();
const dateTime = z.string().datetime({ offset: true }).transform(value => new Date(value)).refine(value => Number.isFinite(value.getTime()));
const page = z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).optional().transform(v => v ?? 1);
const limit = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine(v => v <= 100).optional().transform(v => v ?? 20);
export const auditParamsSchema = z.object({ id: uuid }).strict();
export const auditQuerySchema = z.object({ actorUserId: uuid.optional(), targetId: uuid.optional(), targetType: z.enum(["User", "Specialty", "StudentGroup", "StudentProfile", "PsychologistProfile", "TicketCategory", "AppointmentSlot"]).optional(), action: z.string().trim().min(1).max(100).optional(), outcome: z.enum(["SUCCESS", "DENIED", "FAILURE"]).optional(), from: dateTime.optional(), to: dateTime.optional(), page, limit }).strict().refine(v => !v.from || !v.to || v.from < v.to, { message: "Некорректный диапазон дат" });
export type AuditQuery = z.infer<typeof auditQuerySchema>;
