import { handler } from "../../_shared/final-module-access.js";
import { idSchema, emptySchema, slotsQuerySchema, scheduleQuerySchema, createSlotSchema, slotStatusSchema, bookSchema, appointmentsQuerySchema } from "../schemas/appointments.schema.js";
import * as service from "../services/appointments.service.js";

export const available = handler((req, actor) => service.listAvailableSlots(actor, slotsQuerySchema.parse(req.query)));
export const mySchedule = handler((req, actor) => service.listSchedule(actor, scheduleQuerySchema.parse(req.query), "mine"));
export const adminSchedule = handler((req, actor) => service.listSchedule(actor, scheduleQuerySchema.parse(req.query), "admin"));
export const createSlot = handler((req, actor) => service.createSlot(actor, createSlotSchema.parse(req.body)), 201);
export const changeSlotStatus = handler((req, actor) => service.changeSlotStatus(actor, idSchema.parse(req.params).id, slotStatusSchema.parse(req.body)));
export const book = handler((req, actor) => service.bookAppointment(actor, bookSchema.parse(req.body).slotId), 201);
export const mine = handler((req, actor) => service.listAppointments(actor, appointmentsQuerySchema.parse(req.query), "mine"));
export const managed = handler((req, actor) => service.listAppointments(actor, appointmentsQuerySchema.parse(req.query), "managed"));
export const admin = handler((req, actor) => service.listAppointments(actor, appointmentsQuerySchema.parse(req.query), "admin"));
function transition(action: "confirm" | "cancel" | "complete" | "no-show") {
  return handler((req, actor) => { emptySchema.parse(req.body ?? {}); return service.transitionAppointment(actor, idSchema.parse(req.params).id, action); });
}
export const confirm = transition("confirm");
export const cancel = transition("cancel");
export const complete = transition("complete");
export const noShow = transition("no-show");
