import { createHash, randomBytes } from "node:crypto";
import argon2 from "argon2";
import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateUserInput, ListUsersInput, UpdateUserInput, UpdateUserStatusInput } from "../schemas/users.schema.js";

// MARK: Types and public selection
export class UsersError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type AdminActor = { userId: string; sessionId: string };
type Tx = Prisma.TransactionClient;
const userSelect = {
  id: true, username: true, firstName: true, lastName: true, middleName: true, role: true, status: true,
  createdAt: true, updatedAt: true, lastLoginAt: true, passwordChangedAt: true,
  mfaCredential: { select: { enabledAt: true } },
  studentProfile: { select: { groupId: true, membershipVerifiedAt: true, group: { select: { id: true, code: true, specialty: { select: { id: true, name: true } } } } } },
  psychologistProfile: { select: { userId: true, jobTitle: true, office: true, isAcceptingTickets: true, isAcceptingAppointments: true } },
} satisfies Prisma.UserSelect;
type UserRecord = Prisma.UserGetPayload<{ select: typeof userSelect }>;
function toUser({ mfaCredential, ...user }: UserRecord) { return { ...user, mfaEnabled: Boolean(mfaCredential?.enabledAt) }; }
function notFound(): never { throw new UsersError(404, "USER_NOT_FOUND", "Пользователь не найден"); }
function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }
function secret(): string { return randomBytes(32).toString("base64url"); }
function hash(value: string): string { return createHash("sha256").update(value).digest("hex"); }

// MARK: Authorization and transactions
async function assertAdmin(tx: Tx, actor: AdminActor) {
  const session = await tx.userSession.findFirst({ where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } }, select: { user: { select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } } });
  if (!session || session.user.status !== "ACTIVE" || session.user.role !== "ADMIN" || !session.user.mfaCredential?.enabledAt) throw new UsersError(403, "FORBIDDEN", "Недостаточно прав или сессия недействительна");
}
async function transaction<T>(actor: AdminActor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => { await assertAdmin(tx, actor); return fn(tx); }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (hasCode(error, "P2034")) {
        if (attempt < 2) continue;
        throw new UsersError(409, "WRITE_CONFLICT", "Конфликт изменений. Повторите запрос");
      }
      if (hasCode(error, "P2025")) notFound();
      throw error;
    }
  }
}
async function target(tx: Tx, actor: AdminActor, id: string) {
  const user = await tx.user.findUnique({ where: { id }, select: userSelect });
  if (!user) notFound();
  if (id === actor.userId || user.role === "ADMIN") throw new UsersError(403, "ADMIN_TARGET_FORBIDDEN", "Изменение аккаунтов администраторов через этот модуль запрещено");
  return user;
}
async function audit(tx: Tx, actor: AdminActor, targetId: string, action: string) {
  await tx.auditLog.create({ data: { actorUserId: actor.userId, targetType: "User", targetId, action, outcome: "SUCCESS" } });
}
async function revokeSessions(tx: Tx, userId: string, now: Date) {
  const result = await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
  return result.count;
}
async function revokeResetTokens(tx: Tx, userId: string, now: Date) {
  await tx.passwordResetToken.updateMany({ where: { userId, revokedAt: null, usedAt: null }, data: { revokedAt: now } });
}

// MARK: Read
export async function listUsers(actor: AdminActor, input: ListUsersInput) {
  const where: Prisma.UserWhereInput = {};
  if (input.role !== undefined) where.role = input.role;
  if (input.status !== undefined) where.status = input.status;
  if (input.groupId !== undefined) where.studentProfile = { is: { groupId: input.groupId } };
  if (input.search) {
    const terms = input.search.split(/\s+/).slice(0, 10);
    where.AND = terms.map((term) => ({ OR: [{ username: { contains: term.toLowerCase() } }, { firstName: { contains: term } }, { lastName: { contains: term } }, { middleName: { contains: term } }] }));
  }
  const orderBy: Prisma.UserOrderByWithRelationInput[] = [{ [input.sortBy]: input.sortOrder }, { id: "asc" }];
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actor);
    const total = await tx.user.count({ where });
    const items = await tx.user.findMany({ where, select: userSelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items: items.map(toUser), pagination: { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) } };
  }, { isolationLevel: "RepeatableRead" });
}
export async function getUser(actor: AdminActor, id: string) {
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actor);
    const user = await tx.user.findUnique({ where: { id }, select: userSelect });
    if (!user) notFound();
    return toUser(user);
  }, { isolationLevel: "RepeatableRead" });
}

// MARK: Create psychologist
export async function createUser(actor: AdminActor, input: CreateUserInput) {
  const initialPassword = secret();
  const passwordHash = await argon2.hash(initialPassword, { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 4 });
  try {
    return await transaction(actor, async (tx) => {
      const user = await tx.user.create({ data: {
        username: input.username, firstName: input.firstName, lastName: input.lastName, middleName: input.middleName ?? null,
        role: "PSYCHOLOGIST", status: "ACTIVE", passwordHash,
        psychologistProfile: { create: { isAcceptingTickets: false, isAcceptingAppointments: false } },
      }, select: userSelect });
      await audit(tx, actor, user.id, "users.create_psychologist");
      return { user: toUser(user), initialPassword };
    });
  } catch (error) {
    if (hasCode(error, "P2002")) throw new UsersError(409, "USERNAME_TAKEN", "Имя пользователя уже занято");
    throw error;
  }
}

// MARK: Update and status
export async function updateUser(actor: AdminActor, id: string, input: UpdateUserInput) {
  return transaction(actor, async (tx) => {
    await target(tx, actor, id);
    const user = await tx.user.update({ where: { id }, data: {
      ...(input.firstName !== undefined ? { firstName: input.firstName } : {}),
      ...(input.lastName !== undefined ? { lastName: input.lastName } : {}),
      ...(input.middleName !== undefined ? { middleName: input.middleName } : {}),
    }, select: userSelect });
    await audit(tx, actor, id, "users.update");
    return toUser(user);
  });
}
export async function updateUserStatus(actor: AdminActor, id: string, input: UpdateUserStatusInput) {
  return transaction(actor, async (tx) => {
    const current = await target(tx, actor, id);
    if (current.status === input.status) return toUser(current);
    const now = new Date();
    if (input.status !== "ACTIVE") {
      if (current.role === "PSYCHOLOGIST") {
        const assigned = await tx.ticketAssignment.count({ where: { psychologistId: id, outcome: "ACTIVE" } });
        const booked = await tx.appointment.count({ where: { status: { in: ["PENDING", "CONFIRMED"] }, slot: { psychologistId: id } } });
        if (assigned || booked) throw new UsersError(409, "PSYCHOLOGIST_HAS_ACTIVE_WORK", "Нельзя отключить аккаунт: есть незавершённая работа");
        await tx.psychologistProfile.updateMany({ where: { userId: id }, data: { isAcceptingTickets: false, isAcceptingAppointments: false } });
      }
      await revokeSessions(tx, id, now);
      await revokeResetTokens(tx, id, now);
      await tx.mfaCredential.deleteMany({ where: { userId: id, enabledAt: null } });
    }
    const user = await tx.user.update({ where: { id }, data: { status: input.status }, select: userSelect });
    await audit(tx, actor, id, `users.status.${input.status.toLowerCase()}`);
    return toUser(user);
  });
}
export async function revokeUserSessions(actor: AdminActor, id: string) {
  return transaction(actor, async (tx) => {
    await target(tx, actor, id);
    const revokedCount = await revokeSessions(tx, id, new Date());
    await audit(tx, actor, id, "users.revoke_sessions");
    return { revokedCount };
  });
}

// MARK: Reset token (second factor remains mandatory)
export async function issuePasswordReset(actor: AdminActor, id: string) {
  const resetToken = secret();
  return transaction(actor, async (tx) => {
    const user = await target(tx, actor, id);
    if (user.status !== "ACTIVE") throw new UsersError(409, "USER_INACTIVE", "Аккаунт неактивен");
    // An administrator who knows the reset token must never be able to sign in as a student without MFA.
    if (!user.mfaCredential?.enabledAt) throw new UsersError(409, "SAFE_RESET_UNAVAILABLE", "Административный сброс без настроенной MFA недоступен");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);
    await revokeResetTokens(tx, id, now);
    await tx.passwordResetToken.create({ data: { userId: id, issuedById: actor.userId, tokenHash: hash(resetToken), expiresAt } });
    await audit(tx, actor, id, "users.issue_password_reset");
    return { username: user.username, resetToken, expiresAt };
  });
}
