import type { Prisma } from "../../../generated/prisma/client.js";
import { type Actor, transaction, fail, pagination } from "../../_shared/final-module-access.js";
import type { AuditQuery } from "../schemas/audit.schema.js";

// Fail closed: no ticket, chat, guest or consultation-request audit entries are exposed.
const allowed: Record<string, string[]> = {
  User: ["users.create_psychologist", "users.update", "users.status.active", "users.status.blocked", "users.status.archived", "users.revoke_sessions", "users.issue_password_reset"],
  Specialty: ["specialty.created", "specialty.updated", "specialty.activated", "specialty.deactivated"],
  StudentGroup: ["group.created", "group.updated", "group.restored", "group.archived"],
  StudentProfile: ["students.transfer", "students.verify_membership", "students.revoke_membership_verification"],
  PsychologistProfile: ["psychologists.update_profile", "psychologists.tickets.enable", "psychologists.tickets.disable", "psychologists.appointments.enable", "psychologists.appointments.disable"],
  TicketCategory: ["category.created", "category.updated", "category.activated", "category.deactivated"],
  AppointmentSlot: ["appointments.slot.created", "appointments.slot.blocked", "appointments.slot.restored"],
};
function visibleWhere(): Prisma.AuditLogWhereInput {
  return { OR: Object.entries(allowed).map(([targetType, actions]): Prisma.AuditLogWhereInput => ({ targetType, action: { in: actions } })) };
}
const logSelect = { id: true, actorUserId: true, action: true, targetType: true, targetId: true, outcome: true, createdAt: true, actorUser: { select: { id: true, username: true, firstName: true, lastName: true, middleName: true, role: true } } } satisfies Prisma.AuditLogSelect;
export async function listAudit(actor: Actor, input: AuditQuery) {
  return transaction(actor, ["ADMIN"], async (tx) => {
    const filters: Prisma.AuditLogWhereInput = {};
    if (input.actorUserId) filters.actorUserId = input.actorUserId;
    if (input.targetId) filters.targetId = input.targetId;
    if (input.targetType) filters.targetType = input.targetType;
    if (input.action) filters.action = input.action;
    if (input.outcome) filters.outcome = input.outcome;
    if (input.from || input.to) filters.createdAt = { ...(input.from ? { gte: input.from } : {}), ...(input.to ? { lt: input.to } : {}) };
    const where: Prisma.AuditLogWhereInput = { AND: [visibleWhere(), filters] };
    const total = await tx.auditLog.count({ where });
    const items = await tx.auditLog.findMany({ where, select: logSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (input.page - 1) * input.limit, take: input.limit });
    return { items, pagination: pagination(input.page, input.limit, total) };
  });
}
export async function getAudit(actor: Actor, id: string) {
  return transaction(actor, ["ADMIN"], async (tx) => {
    const where: Prisma.AuditLogWhereInput = { AND: [visibleWhere(), { id }] };
    const row = await tx.auditLog.findFirst({ where, select: logSelect });
    if (!row) fail(404, "AUDIT_NOT_FOUND", "Запись не найдена");
    return row;
  });
}
