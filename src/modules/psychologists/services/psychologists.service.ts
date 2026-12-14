import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { AvailablePsychologistsInput, ListPsychologistsInput, UpdateMyPsychologistInput, UpdatePsychologistInput, PsychologistAvailabilityInput } from "../schemas/psychologists.schema.js";

export class PsychologistsError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type PsychologistActor = { userId: string; sessionId: string };
type Tx = Prisma.TransactionClient;
type AccessRole = "ADMIN" | "PSYCHOLOGIST" | "AUTHENTICATED";
const directorySelect = {
  userId: true, jobTitle: true, bio: true, office: true,
  user: { select: { firstName: true, lastName: true, middleName: true } },
} satisfies Prisma.PsychologistProfileSelect;
const profileSelect = {
  ...directorySelect, isAcceptingTickets: true, isAcceptingAppointments: true, createdAt: true, updatedAt: true,
  user: { select: { id: true, username: true, firstName: true, lastName: true, middleName: true, role: true, status: true, mfaCredential: { select: { enabledAt: true } } } },
} satisfies Prisma.PsychologistProfileSelect;
type ProfileRecord = Prisma.PsychologistProfileGetPayload<{ select: typeof profileSelect }>;
function toProfile(row: ProfileRecord) {
  const { user: { mfaCredential, ...user }, ...profile } = row;
  return { ...profile, user: { ...user, mfaEnabled: Boolean(mfaCredential?.enabledAt) } };
}
function notFound(): never { throw new PsychologistsError(404, "PSYCHOLOGIST_NOT_FOUND", "Психолог не найден"); }
function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }

// MARK: Access and transactions
async function assertActor(tx: Tx, actor: PsychologistActor, role: AccessRole): Promise<void> {
  const session = await tx.userSession.findFirst({
    where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } },
    select: { user: { select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } },
  });
  if (!session || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) throw new PsychologistsError(401, "INVALID_SESSION", "Сессия недействительна");
  if (role !== "AUTHENTICATED" && session.user.role !== role) throw new PsychologistsError(403, "FORBIDDEN", "Недостаточно прав");
}
async function transaction<T>(actor: PsychologistActor, role: AccessRole, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx: Tx) => {
        await assertActor(tx, actor, role);
        return fn(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (hasCode(error, "P2034")) {
        if (attempt < 2) continue;
        throw new PsychologistsError(409, "WRITE_CONFLICT", "Конфликт изменений. Повторите запрос");
      }
      if (hasCode(error, "P2025")) notFound();
      throw error;
    }
  }
}
async function findProfile(tx: Tx, userId: string): Promise<ProfileRecord> {
  const where: Prisma.PsychologistProfileWhereInput = { userId, user: { is: { role: "PSYCHOLOGIST" } } };
  const row = await tx.psychologistProfile.findFirst({ where, select: profileSelect });
  if (!row) return notFound();
  return row;
}
async function audit(tx: Tx, actor: PsychologistActor, userId: string, action: string): Promise<void> {
  await tx.auditLog.create({ data: { actorUserId: actor.userId, action, targetType: "PsychologistProfile", targetId: userId, outcome: "SUCCESS" } });
}
function searchByName(search: string, includeUsername: boolean): Prisma.UserWhereInput[] {
  return search.split(/\s+/).slice(0, 10).map((term: string): Prisma.UserWhereInput => ({
    OR: [{ firstName: { contains: term } }, { lastName: { contains: term } }, { middleName: { contains: term } }, ...(includeUsername ? [{ username: { contains: term.toLowerCase() } }] : [])],
  }));
}
function pagination(page: number, limit: number, total: number) {
  return { page, limit, total, totalPages: Math.ceil(total / limit) };
}

// MARK: Directory and profiles
export async function listAvailablePsychologists(actor: PsychologistActor, input: AvailablePsychologistsInput) {
  const userWhere: Prisma.UserWhereInput = { role: "PSYCHOLOGIST", status: "ACTIVE", mfaCredential: { is: { enabledAt: { not: null } } } };
  if (input.search) userWhere.AND = searchByName(input.search, false);
  const where: Prisma.PsychologistProfileWhereInput = { isAcceptingAppointments: true, user: { is: userWhere }, userId: { not: actor.userId } };
  const orderBy: Prisma.PsychologistProfileOrderByWithRelationInput[] = [{ user: { lastName: "asc" } }, { user: { firstName: "asc" } }, { userId: "asc" }];
  return transaction(actor, "AUTHENTICATED", async (tx) => {
    const total = await tx.psychologistProfile.count({ where });
    const items = await tx.psychologistProfile.findMany({ where, select: directorySelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items, pagination: pagination(input.page, input.limit, total) };
  });
}
export async function listPsychologists(actor: PsychologistActor, input: ListPsychologistsInput) {
  const userWhere: Prisma.UserWhereInput = { role: "PSYCHOLOGIST" };
  if (input.status !== undefined) userWhere.status = input.status;
  if (input.search) userWhere.AND = searchByName(input.search, true);
  const where: Prisma.PsychologistProfileWhereInput = { user: { is: userWhere } };
  if (input.isAcceptingTickets !== undefined) where.isAcceptingTickets = input.isAcceptingTickets;
  if (input.isAcceptingAppointments !== undefined) where.isAcceptingAppointments = input.isAcceptingAppointments;
  const direction = input.sortOrder;
  let primaryOrder: Prisma.PsychologistProfileOrderByWithRelationInput;
  switch (input.sortBy) {
    case "firstName": primaryOrder = { user: { firstName: direction } }; break;
    case "createdAt": primaryOrder = { createdAt: direction }; break;
    case "updatedAt": primaryOrder = { updatedAt: direction }; break;
    default: primaryOrder = { user: { lastName: direction } };
  }
  const orderBy: Prisma.PsychologistProfileOrderByWithRelationInput[] = [primaryOrder, { userId: "asc" }];
  return transaction(actor, "ADMIN", async (tx) => {
    const total = await tx.psychologistProfile.count({ where });
    const rows = await tx.psychologistProfile.findMany({ where, select: profileSelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items: rows.map(toProfile), pagination: pagination(input.page, input.limit, total) };
  });
}
export async function getPsychologist(actor: PsychologistActor, userId: string) {
  return transaction(actor, "ADMIN", async (tx) => toProfile(await findProfile(tx, userId)));
}
export async function getMyPsychologist(actor: PsychologistActor) {
  return transaction(actor, "PSYCHOLOGIST", async (tx) => toProfile(await findProfile(tx, actor.userId)));
}

// MARK: Profile and availability updates
async function updateProfile(actor: PsychologistActor, role: "ADMIN" | "PSYCHOLOGIST", userId: string, input: UpdatePsychologistInput) {
  return transaction(actor, role, async (tx) => {
    const current = await findProfile(tx, userId);
    const data: Prisma.PsychologistProfileUpdateInput = {};
    if (input.bio !== undefined && input.bio !== current.bio) data.bio = input.bio;
    if (role === "ADMIN") {
      if (input.jobTitle !== undefined && input.jobTitle !== current.jobTitle) data.jobTitle = input.jobTitle;
      if (input.office !== undefined && input.office !== current.office) data.office = input.office;
    }
    if (!Object.keys(data).length) return toProfile(current);
    const row = await tx.psychologistProfile.update({ where: { userId }, data, select: profileSelect });
    await audit(tx, actor, userId, "psychologists.update_profile");
    return toProfile(row);
  });
}
export async function updateMyPsychologist(actor: PsychologistActor, input: UpdateMyPsychologistInput) {
  return updateProfile(actor, "PSYCHOLOGIST", actor.userId, input);
}
export async function updatePsychologist(actor: PsychologistActor, userId: string, input: UpdatePsychologistInput) {
  return updateProfile(actor, "ADMIN", userId, input);
}
async function updateAvailability(actor: PsychologistActor, role: "ADMIN" | "PSYCHOLOGIST", userId: string, input: PsychologistAvailabilityInput) {
  return transaction(actor, role, async (tx) => {
    const current = await findProfile(tx, userId);
    const data: Prisma.PsychologistProfileUpdateInput = {};
    const acceptingTickets = input.isAcceptingTickets ?? current.isAcceptingTickets;
    const acceptingAppointments = input.isAcceptingAppointments ?? current.isAcceptingAppointments;
    if ((acceptingTickets || acceptingAppointments) && current.user.status !== "ACTIVE") throw new PsychologistsError(409, "PSYCHOLOGIST_INACTIVE", "Аккаунт психолога неактивен");
    if ((acceptingTickets || acceptingAppointments) && !current.user.mfaCredential?.enabledAt) throw new PsychologistsError(409, "MFA_SETUP_REQUIRED", "Психолог должен настроить Google Authenticator");
    if (acceptingTickets !== current.isAcceptingTickets) data.isAcceptingTickets = acceptingTickets;
    if (acceptingAppointments !== current.isAcceptingAppointments) data.isAcceptingAppointments = acceptingAppointments;
    if (!Object.keys(data).length) return toProfile(current);
    const row = await tx.psychologistProfile.update({ where: { userId }, data, select: profileSelect });
    if (data.isAcceptingTickets !== undefined) await audit(tx, actor, userId, acceptingTickets ? "psychologists.tickets.enable" : "psychologists.tickets.disable");
    if (data.isAcceptingAppointments !== undefined) await audit(tx, actor, userId, acceptingAppointments ? "psychologists.appointments.enable" : "psychologists.appointments.disable");
    return toProfile(row);
  });
}
export async function updateMyAvailability(actor: PsychologistActor, input: PsychologistAvailabilityInput) {
  return updateAvailability(actor, "PSYCHOLOGIST", actor.userId, input);
}
export async function updatePsychologistAvailability(actor: PsychologistActor, userId: string, input: PsychologistAvailabilityInput) {
  return updateAvailability(actor, "ADMIN", userId, input);
}

// MARK: Personal workload (no ticket contents)
export async function getMyWorkload(actor: PsychologistActor) {
  return transaction(actor, "PSYCHOLOGIST", async (tx) => {
    const profile = await findProfile(tx, actor.userId);
    const psychologistId = profile.userId;
    const now = new Date();
    const activeWhere: Prisma.TicketWhereInput = { assignedPsychologistId: psychologistId, activeAssignment: { is: { psychologistId, outcome: "ACTIVE" } } };
    const inProgress = await tx.ticket.count({ where: { ...activeWhere, status: "IN_PROGRESS" } });
    const waitingForUser = await tx.ticket.count({ where: { ...activeWhere, status: "WAITING_FOR_USER" } });
    const completedAssignments = await tx.ticketAssignment.count({ where: { psychologistId, outcome: "COMPLETED" } });
    const releasedAssignments = await tx.ticketAssignment.count({ where: { psychologistId, outcome: "RELEASED" } });
    const upcomingWhere: Prisma.AppointmentWhereInput = { slot: { is: { psychologistId, endsAt: { gt: now } } }, activeSlotId: { not: null } };
    const pendingAppointments = await tx.appointment.count({ where: { ...upcomingWhere, status: "PENDING" } });
    const confirmedAppointments = await tx.appointment.count({ where: { ...upcomingWhere, status: "CONFIRMED" } });
    const completedAppointments = await tx.appointment.count({ where: { slot: { is: { psychologistId } }, status: "COMPLETED" } });
    return {
      isAcceptingTickets: profile.isAcceptingTickets, isAcceptingAppointments: profile.isAcceptingAppointments,
      tickets: { active: inProgress + waitingForUser, inProgress, waitingForUser, completedAssignments, releasedAssignments },
      appointments: { upcoming: pendingAppointments + confirmedAppointments, pending: pendingAppointments, confirmed: confirmedAppointments, completed: completedAppointments },
      asOf: now,
    };
  });
}
