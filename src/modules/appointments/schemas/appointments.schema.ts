import { z } from "zod";

const uuid = z.string().uuid();
const dateTime = z.string().datetime({ offset: true }).transform(value => new Date(value)).refine(value => Number.isFinite(value.getTime()));
const page = z.string().regex(/^[1-9]\d{0,4}$/).transform(Number).optional().transform(v => v ?? 1);
const limit = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine(v => v <= 100).optional().transform(v => v ?? 20);
const range = { from: dateTime.optional(), to: dateTime.optional() };
function validRange(value: { from?: Date | undefined; to?: Date | undefined }): boolean {
  return !value.from || !value.to || (value.to > value.from && value.to.getTime() - value.from.getTime() <= 90 * 86400000);
}
export const idSchema = z.object({ id: uuid }).strict();
export const emptySchema = z.object({}).strict();
export const slotsQuerySchema = z.object({ ...range, psychologistId: uuid.optional(), page, limit }).strict().refine(validRange, { message: "Некорректный диапазон, максимум 90 дней" });
export const scheduleQuerySchema = z.object({ ...range, psychologistId: uuid.optional(), status: z.enum(["AVAILABLE", "BLOCKED"]).optional(), page, limit }).strict().refine(validRange, { message: "Некорректный диапазон, максимум 90 дней" });
export const createSlotSchema = z.object({ psychologistId: uuid.optional(), startsAt: dateTime, endsAt: dateTime }).strict().refine(v => v.endsAt > v.startsAt && v.endsAt.getTime() - v.startsAt.getTime() >= 15 * 60000 && v.endsAt.getTime() - v.startsAt.getTime() <= 120 * 60000, { message: "Продолжительность консультации: от 15 до 120 минут" });
export const slotStatusSchema = z.object({ status: z.enum(["AVAILABLE", "BLOCKED"]) }).strict();
export const bookSchema = z.object({ slotId: uuid }).strict();
export const appointmentsQuerySchema = z.object({ ...range, psychologistId: uuid.optional(), status: z.enum(["PENDING", "CONFIRMED", "COMPLETED", "CANCELLED", "NO_SHOW"]).optional(), page, limit }).strict().refine(validRange, { message: "Некорректный диапазон, максимум 90 дней" });
export type SlotsQuery = z.infer<typeof slotsQuerySchema>;
export type ScheduleQuery = z.infer<typeof scheduleQuerySchema>;
export type CreateSlotInput = z.infer<typeof createSlotSchema>;
export type SlotStatusInput = z.infer<typeof slotStatusSchema>;
export type AppointmentsQuery = z.infer<typeof appointmentsQuerySchema>;
