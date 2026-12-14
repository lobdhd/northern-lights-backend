import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { ListStudentsInput, TransferStudentInput, VerifyStudentInput } from "../schemas/students.schema.js";

export class StudentsError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type StudentActor = { userId: string; sessionId: string };
type Tx = Prisma.TransactionClient;
const studentSelect = {
  userId: true, groupId: true, membershipVerifiedAt: true, createdAt: true, updatedAt: true,
  user: { select: { id: true, username: true, firstName: true, lastName: true, middleName: true, role: true, status: true } },
  group: { select: { id: true, code: true, admissionYear: true, graduationYear: true, isActive: true, archivedAt: true, specialty: { select: { id: true, code: true, name: true, isActive: true } } } },
} satisfies Prisma.StudentProfileSelect;
type StudentRecord = Prisma.StudentProfileGetPayload<{ select: typeof studentSelect }>;
function toStudent(row: StudentRecord) {
  return { ...row, membershipVerified: row.membershipVerifiedAt !== null };
}
function notFound(): never { throw new StudentsError(404, "STUDENT_NOT_FOUND", "Студент не найден"); }
function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }

// MARK: Access and transactions
async function assertActor(tx: Tx, actor: StudentActor, role: "ADMIN" | "STUDENT"): Promise<void> {
  const session = await tx.userSession.findFirst({
    where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } },
    select: { user: { select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } },
  });
  if (!session || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) {
    throw new StudentsError(401, "INVALID_SESSION", "Сессия недействительна");
  }
  if (session.user.role !== role) throw new StudentsError(403, "FORBIDDEN", "Недостаточно прав");
}
async function transaction<T>(actor: StudentActor, role: "ADMIN" | "STUDENT", fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx: Tx) => {
        await assertActor(tx, actor, role);
        return fn(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (hasCode(error, "P2034")) {
        if (attempt < 2) continue;
        throw new StudentsError(409, "WRITE_CONFLICT", "Конфликт изменений. Повторите запрос");
      }
      if (hasCode(error, "P2025")) notFound();
      throw error;
    }
  }
}
async function findStudent(tx: Tx, userId: string): Promise<StudentRecord> {
  const where: Prisma.StudentProfileWhereInput = { userId, user: { is: { role: "STUDENT" } } };
  const row = await tx.studentProfile.findFirst({ where, select: studentSelect });
  if (!row) return notFound();
  return row;
}
async function assertAvailableGroup(tx: Tx, groupId: string): Promise<void> {
  const group = await tx.studentGroup.findUnique({ where: { id: groupId }, select: { isActive: true, archivedAt: true, specialty: { select: { isActive: true } } } });
  if (!group) throw new StudentsError(404, "GROUP_NOT_FOUND", "Учебная группа не найдена");
  if (!group.isActive || group.archivedAt !== null || !group.specialty.isActive) throw new StudentsError(409, "GROUP_INACTIVE", "Учебная группа недоступна");
}
async function audit(tx: Tx, actor: StudentActor, userId: string, action: string): Promise<void> {
  await tx.auditLog.create({ data: { actorUserId: actor.userId, targetType: "StudentProfile", targetId: userId, action, outcome: "SUCCESS" } });
}

// MARK: Read
export async function listStudents(actor: StudentActor, input: ListStudentsInput) {
  const userWhere: Prisma.UserWhereInput = { role: "STUDENT" };
  if (input.status !== undefined) userWhere.status = input.status;
  if (input.search) {
    userWhere.AND = input.search.split(/\s+/).slice(0, 10).map((term: string): Prisma.UserWhereInput => ({
      OR: [{ username: { contains: term.toLowerCase() } }, { firstName: { contains: term } }, { lastName: { contains: term } }, { middleName: { contains: term } }],
    }));
  }
  const where: Prisma.StudentProfileWhereInput = { user: { is: userWhere } };
  if (input.groupId !== undefined) where.groupId = input.groupId;
  if (input.specialtyId !== undefined) where.group = { is: { specialtyId: input.specialtyId } };
  if (input.verified !== undefined) where.membershipVerifiedAt = input.verified ? { not: null } : null;
  const direction = input.sortOrder;
  let primaryOrder: Prisma.StudentProfileOrderByWithRelationInput;
  switch (input.sortBy) {
    case "firstName": primaryOrder = { user: { firstName: direction } }; break;
    case "username": primaryOrder = { user: { username: direction } }; break;
    case "createdAt": primaryOrder = { createdAt: direction }; break;
    case "updatedAt": primaryOrder = { updatedAt: direction }; break;
    case "membershipVerifiedAt": primaryOrder = { membershipVerifiedAt: direction }; break;
    default: primaryOrder = { user: { lastName: direction } };
  }
  const orderBy: Prisma.StudentProfileOrderByWithRelationInput[] = [primaryOrder, { userId: "asc" }];
  return transaction(actor, "ADMIN", async (tx) => {
    const total = await tx.studentProfile.count({ where });
    const rows = await tx.studentProfile.findMany({ where, select: studentSelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items: rows.map(toStudent), pagination: { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) } };
  });
}
export async function getStudent(actor: StudentActor, userId: string) {
  return transaction(actor, "ADMIN", async (tx) => toStudent(await findStudent(tx, userId)));
}
export async function getMyStudentProfile(actor: StudentActor) {
  return transaction(actor, "STUDENT", async (tx) => toStudent(await findStudent(tx, actor.userId)));
}

// MARK: Transfer and membership verification
export async function transferStudent(actor: StudentActor, userId: string, input: TransferStudentInput) {
  return transaction(actor, "ADMIN", async (tx) => {
    const current = await findStudent(tx, userId);
    if (current.user.status === "ARCHIVED") throw new StudentsError(409, "STUDENT_ARCHIVED", "Сначала восстановите аккаунт студента");
    if (current.groupId === input.groupId) return toStudent(current);
    await assertAvailableGroup(tx, input.groupId);
    const row = await tx.studentProfile.update({ where: { userId }, data: { groupId: input.groupId, membershipVerifiedAt: null }, select: studentSelect });
    await audit(tx, actor, userId, "students.transfer");
    return toStudent(row);
  });
}
export async function verifyStudent(actor: StudentActor, userId: string, input: VerifyStudentInput) {
  return transaction(actor, "ADMIN", async (tx) => {
    const current = await findStudent(tx, userId);
    if (input.verified) {
      if (current.user.status !== "ACTIVE") throw new StudentsError(409, "STUDENT_INACTIVE", "Аккаунт студента неактивен");
      await assertAvailableGroup(tx, current.groupId);
    }
    if ((current.membershipVerifiedAt !== null) === input.verified) return toStudent(current);
    const row = await tx.studentProfile.update({ where: { userId }, data: { membershipVerifiedAt: input.verified ? new Date() : null }, select: studentSelect });
    await audit(tx, actor, userId, input.verified ? "students.verify_membership" : "students.revoke_membership_verification");
    return toStudent(row);
  });
}
