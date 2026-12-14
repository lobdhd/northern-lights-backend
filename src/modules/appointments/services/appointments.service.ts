import type { Prisma } from "../../../generated/prisma/client.js";
import { type Actor, type Principal, type Tx, fail, forbidden, transaction, logAction, pagination } from "../../_shared/final-module-access.js";
import type { SlotsQuery, ScheduleQuery, CreateSlotInput, SlotStatusInput, AppointmentsQuery } from "../schemas/appointments.schema.js";

const publicPerson = { id: true, firstName: true, lastName: true, middleName: true } satisfies Prisma.UserSelect;
const activePsychologist = { user: { is: { role: "PSYCHOLOGIST", status: "ACTIVE", mfaCredential: { is: { enabledAt: { not: null } } } } } } satisfies Prisma.PsychologistProfileWhereInput;
const publicSlotSelect = { id: true, psychologistId: true, startsAt: true, endsAt: true, psychologist: { select: { jobTitle: true, office: true, user: { select: publicPerson } } } } satisfies Prisma.AppointmentSlotSelect;
const scheduleSelect = { ...publicSlotSelect, status: true, activeAppointment: { select: { id: true, status: true } }, createdAt: true, updatedAt: true } satisfies Prisma.AppointmentSlotSelect;
const baseAppointmentSelect = { id: true, slotId: true, status: true, confirmedAt: true, cancelledAt: true, completedAt: true, createdAt: true, updatedAt: true, slot: { select: publicSlotSelect } } satisfies Prisma.AppointmentSelect;
const managedSelect = { ...baseAppointmentSelect, requester: { select: publicPerson } } satisfies Prisma.AppointmentSelect;
const stateSelect = { id: true, requesterId: true, slotId: true, activeSlotId: true, status: true, slot: { select: { psychologistId: true, startsAt: true, endsAt: true } } } satisfies Prisma.AppointmentSelect;
const openStatuses: ("PENDING" | "CONFIRMED")[] = ["PENDING", "CONFIRMED"];
const day = 86400000;
function slotMissing(): never { return fail(404, "SLOT_NOT_FOUND", "Временной слот не найден"); }
function appointmentMissing(): never { return fail(404, "APPOINTMENT_NOT_FOUND", "Запись не найдена"); }
function unavailable(): never { return fail(409, "SLOT_UNAVAILABLE", "Время недоступно для записи"); }
function range(input: { from?: Date | undefined; to?: Date | undefined }, defaultFuture: boolean): { gte?: Date; lt?: Date } | undefined {
  const from = input.from ?? (defaultFuture ? new Date() : undefined);
  const to = input.to ?? (defaultFuture && from ? new Date(from.getTime() + 30 * day) : undefined);
  if (from && to && (from >= to || to.getTime() - from.getTime() > 90 * day)) fail(400, "INVALID_RANGE", "Некорректный диапазон");
  if (from && to) return { gte: from, lt: to };
  if (from) return { gte: from };
  if (to) return { lt: to };
  return undefined;
}
async function ensurePsychologist(tx: Tx, userId: string, accepting = false): Promise<void> {
  const where: Prisma.PsychologistProfileWhereInput = { userId, ...activePsychologist };
  if (accepting) where.isAcceptingAppointments = true;
  if (!await tx.psychologistProfile.findFirst({ where, select: { userId: true } })) unavailable();
}
function ownerScope(principal: Principal, requestedId?: string): string {
  if (principal.role === "PSYCHOLOGIST") {
    if (requestedId && requestedId !== principal.userId) forbidden();
    return principal.userId;
  }
  if (principal.role !== "ADMIN") forbidden();
  if (!requestedId) fail(400, "PSYCHOLOGIST_REQUIRED", "Укажите psychologistId");
  return requestedId;
}
function assertFuture(startsAt: Date, endsAt: Date): void {
  const now = Date.now();
  if (startsAt.getTime() <= now || endsAt.getTime() > now + 366 * day) fail(400, "INVALID_SLOT_TIME", "Слот должен находиться в будущем, не далее одного года");
}
async function assertNoOverlap(tx: Tx, psychologistId: string, startsAt: Date, endsAt: Date, excludedId?: string): Promise<void> {
  const where: Prisma.AppointmentSlotWhereInput = { psychologistId, startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };
  if (excludedId) where.id = { not: excludedId };
  if (await tx.appointmentSlot.findFirst({ where, select: { id: true } })) fail(409, "SLOT_OVERLAP", "В расписании уже существует пересекающийся слот");
}
export async function listAvailableSlots(actor: Actor, input: SlotsQuery) {
  return transaction(actor, [], async (tx, principal) => {
    const window = range(input, true);
    const where: Prisma.AppointmentSlotWhereInput = { status: "AVAILABLE", activeAppointment: { is: null }, startsAt: { ...window, gt: new Date() }, psychologist: { is: { ...activePsychologist, isAcceptingAppointments: true } }, psychologistId: input.psychologistId ? { equals: input.psychologistId, not: principal.userId } : { not: principal.userId } };
    const total = await tx.appointmentSlot.count({ where });
    const items = await tx.appointmentSlot.findMany({ where, select: publicSlotSelect, orderBy: [{ startsAt: "asc" }, { id: "asc" }], skip: (input.page - 1) * input.limit, take: input.limit });
    return { items, pagination: pagination(input.page, input.limit, total) };
  });
}
export async function listSchedule(actor: Actor, input: ScheduleQuery, scope: "mine" | "admin") {
  return transaction(actor, scope === "mine" ? ["PSYCHOLOGIST"] : ["ADMIN"], async (tx, principal) => {
    const where: Prisma.AppointmentSlotWhereInput = {};
    const psychologistId = scope === "mine" ? ownerScope(principal, input.psychologistId) : input.psychologistId;
    if (psychologistId) where.psychologistId = psychologistId;
    if (input.status) where.status = input.status;
    const window = range(input, false); if (window) where.startsAt = window;
    const total = await tx.appointmentSlot.count({ where });
    const items = await tx.appointmentSlot.findMany({ where, select: scheduleSelect, orderBy: [{ startsAt: "asc" }, { id: "asc" }], skip: (input.page - 1) * input.limit, take: input.limit });
    return { items, pagination: pagination(input.page, input.limit, total) };
  });
}
export async function createSlot(actor: Actor, input: CreateSlotInput) {
  return transaction(actor, ["PSYCHOLOGIST", "ADMIN"], async (tx, principal) => {
    const psychologistId = ownerScope(principal, input.psychologistId);
    assertFuture(input.startsAt, input.endsAt);
    await ensurePsychologist(tx, psychologistId);
    await assertNoOverlap(tx, psychologistId, input.startsAt, input.endsAt);
    const row = await tx.appointmentSlot.create({ data: { psychologistId, startsAt: input.startsAt, endsAt: input.endsAt }, select: scheduleSelect });
    await logAction(tx, principal, "appointments.slot.created", "AppointmentSlot", row.id);
    return row;
  });
}
export async function changeSlotStatus(actor: Actor, id: string, input: SlotStatusInput) {
  return transaction(actor, ["PSYCHOLOGIST", "ADMIN"], async (tx, principal) => {
    const row = await tx.appointmentSlot.findUnique({ where: { id }, select: { id: true, psychologistId: true, status: true, startsAt: true, endsAt: true, activeAppointment: { select: { id: true } } } });
    if (!row || (principal.role === "PSYCHOLOGIST" && row.psychologistId !== principal.userId)) slotMissing();
    if (row.status === input.status) return tx.appointmentSlot.findUniqueOrThrow({ where: { id }, select: scheduleSelect });
    if (row.activeAppointment) fail(409, "SLOT_BOOKED", "Сначала отмените активную запись");
    assertFuture(row.startsAt, row.endsAt);
    if (input.status === "AVAILABLE") await ensurePsychologist(tx, row.psychologistId);
    const updated = await tx.appointmentSlot.update({ where: { id }, data: { status: input.status }, select: scheduleSelect });
    await logAction(tx, principal, input.status === "BLOCKED" ? "appointments.slot.blocked" : "appointments.slot.restored", "AppointmentSlot", id);
    return updated;
  });
}
export async function bookAppointment(actor: Actor, slotId: string) {
  return transaction(actor, [], async (tx, principal) => {
    const slot = await tx.appointmentSlot.findUnique({ where: { id: slotId }, select: { psychologistId: true, startsAt: true, endsAt: true, status: true, activeAppointment: { select: { id: true } } } });
    if (!slot) slotMissing();
    if (slot.psychologistId === principal.userId) fail(409, "SELF_BOOKING", "Нельзя записаться к самому себе");
    if (slot.status !== "AVAILABLE" || slot.startsAt <= new Date() || slot.activeAppointment) unavailable();
    await ensurePsychologist(tx, slot.psychologistId, true);
    const overlap: Prisma.AppointmentWhereInput = { requesterId: principal.userId, activeSlotId: { not: null }, status: { in: openStatuses }, slot: { is: { startsAt: { lt: slot.endsAt }, endsAt: { gt: slot.startsAt } } } };
    if (await tx.appointment.findFirst({ where: overlap, select: { id: true } })) fail(409, "APPOINTMENT_OVERLAP", "У вас уже есть запись на это время");
    const row = await tx.appointment.create({ data: { requesterId: principal.userId, slotId, activeSlotId: slotId, status: "PENDING" }, select: baseAppointmentSelect });
    await logAction(tx, principal, "appointments.booked", "Appointment", row.id);
    return row;
  });
}
export async function listAppointments(actor: Actor, input: AppointmentsQuery, scope: "mine" | "managed" | "admin") {
  return transaction(actor, scope === "admin" ? ["ADMIN"] : scope === "managed" ? ["PSYCHOLOGIST"] : [], async (tx, principal) => {
    const where: Prisma.AppointmentWhereInput = {};
    const slotWhere: Prisma.AppointmentSlotWhereInput = {};
    if (scope === "mine") where.requesterId = principal.userId;
    const psychologistId = scope === "managed" ? ownerScope(principal, input.psychologistId) : input.psychologistId;
    if (psychologistId) slotWhere.psychologistId = psychologistId;
    if (input.status) where.status = input.status;
    const window = range(input, false); if (window) slotWhere.startsAt = window;
    if (Object.keys(slotWhere).length) where.slot = { is: slotWhere };
    const total = await tx.appointment.count({ where });
    const orderBy: Prisma.AppointmentOrderByWithRelationInput[] = [{ slot: { startsAt: "desc" } }, { id: "asc" }];
    const args = { where, orderBy, skip: (input.page - 1) * input.limit, take: input.limit };
    const items = scope === "managed" ? await tx.appointment.findMany({ ...args, select: managedSelect }) : await tx.appointment.findMany({ ...args, select: baseAppointmentSelect });
    return { items, pagination: pagination(input.page, input.limit, total) };
  });
}
export async function transitionAppointment(actor: Actor, id: string, action: "confirm" | "cancel" | "complete" | "no-show") {
  return transaction(actor, [], async (tx, principal) => {
    const row = await tx.appointment.findUnique({ where: { id }, select: stateSelect });
    if (!row) appointmentMissing();
    const requester = row.requesterId === principal.userId;
    const assigned = principal.role === "PSYCHOLOGIST" && row.slot.psychologistId === principal.userId;
    const admin = principal.role === "ADMIN";
    if (!requester && !assigned && !admin) appointmentMissing();
    if (action !== "cancel" && !assigned) forbidden();
    const now = new Date();
    let data: Prisma.AppointmentUncheckedUpdateManyInput;
    if (action === "confirm") {
      if (row.status === "CONFIRMED") return tx.appointment.findUniqueOrThrow({ where: { id }, select: baseAppointmentSelect });
      if (row.status !== "PENDING" || row.slot.startsAt <= now) fail(409, "INVALID_TRANSITION", "Подтвердить можно только будущую ожидающую запись");
      data = { status: "CONFIRMED", confirmedAt: now };
    } else if (action === "cancel") {
      if (row.status === "CANCELLED") return tx.appointment.findUniqueOrThrow({ where: { id }, select: baseAppointmentSelect });
      if (row.status !== "PENDING" && row.status !== "CONFIRMED") fail(409, "INVALID_TRANSITION", "Запись уже завершена");
      if (requester && !assigned && !admin && row.slot.startsAt <= now) fail(409, "APPOINTMENT_STARTED", "После начала консультации обратитесь к психологу");
      data = { status: "CANCELLED", cancelledAt: now, cancelledById: principal.userId, activeSlotId: null };
    } else {
      const status = action === "complete" ? "COMPLETED" : "NO_SHOW";
      if (row.status === status) return tx.appointment.findUniqueOrThrow({ where: { id }, select: baseAppointmentSelect });
      if (row.status !== "CONFIRMED" || row.slot.endsAt > now) fail(409, "INVALID_TRANSITION", "Завершить можно только подтверждённую запись после окончания консультации");
      data = { status, activeSlotId: null, ...(status === "COMPLETED" ? { completedAt: now } : {}) };
    }
    if (row.activeSlotId !== row.slotId) fail(409, "APPOINTMENT_CONFLICT", "Нарушена целостность активной записи");
    const update = await tx.appointment.updateMany({ where: { id, status: row.status, activeSlotId: row.slotId }, data });
    if (update.count !== 1) fail(409, "APPOINTMENT_CONFLICT", "Запись уже изменена");
    await logAction(tx, principal, `appointments.${action}`, "Appointment", id);
    return tx.appointment.findUniqueOrThrow({ where: { id }, select: baseAppointmentSelect });
  });
}
