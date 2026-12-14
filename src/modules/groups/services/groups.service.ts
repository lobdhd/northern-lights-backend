import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateGroupInput, ListGroupsInput, UpdateGroupInput, UpdateGroupStatusInput } from "../schemas/groups.schema.js";

// MARK: Errors and Select
export class GroupsError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
const groupSelect = {
  id: true,
  specialtyId: true,
  code: true,
  admissionYear: true,
  graduationYear: true,
  isActive: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  specialty: { select: { id: true, code: true, name: true, isActive: true } },
  _count: { select: { students: true } },
} satisfies Prisma.StudentGroupSelect;
type GroupRecord = Prisma.StudentGroupGetPayload<{ select: typeof groupSelect }>;
type Tx = Prisma.TransactionClient;
function toGroup({ _count, ...group }: GroupRecord) {
  return { ...group, studentCount: _count.students, registrationAvailable: group.isActive && group.specialty.isActive };
}
function notFound(): never { throw new GroupsError(404, "GROUP_NOT_FOUND", "Учебная группа не найдена"); }
function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
function assertYears(admissionYear: number | null, graduationYear: number | null) {
  if (admissionYear !== null && graduationYear !== null && graduationYear < admissionYear) {
    throw new GroupsError(400, "INVALID_GROUP_YEARS", "Год выпуска не может быть раньше года поступления");
  }
}

// MARK: Transactions and Audit
async function assertAdmin(tx: Tx, actorId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } });
  if (!actor || actor.role !== "ADMIN" || actor.status !== "ACTIVE" || !actor.mfaCredential?.enabledAt) {
    throw new GroupsError(403, "FORBIDDEN", "Недостаточно прав");
  }
}
async function assertActiveSpecialty(tx: Tx, specialtyId: string) {
  const specialty = await tx.specialty.findUnique({ where: { id: specialtyId }, select: { isActive: true } });
  if (!specialty) throw new GroupsError(404, "SPECIALTY_NOT_FOUND", "Специальность не найдена");
  if (!specialty.isActive) throw new GroupsError(409, "SPECIALTY_INACTIVE", "Специальность деактивирована");
}
async function transaction<T>(actorId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        await assertAdmin(tx, actorId);
        return fn(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (hasCode(error, "P2034")) {
        if (attempt < 2) continue;
        throw new GroupsError(409, "WRITE_CONFLICT", "Конфликт изменений. Повторите запрос");
      }
      if (hasCode(error, "P2002")) throw new GroupsError(409, "GROUP_CODE_TAKEN", "Группа с таким кодом уже существует");
      if (hasCode(error, "P2025")) notFound();
      throw error;
    }
  }
}
async function audit(tx: Tx, actorId: string, groupId: string, action: string) {
  await tx.auditLog.create({ data: { actorUserId: actorId, action, targetType: "StudentGroup", targetId: groupId, outcome: "SUCCESS" } });
}

// MARK: Read
export async function listGroups(input: ListGroupsInput, actorId: string) {
  const where: Prisma.StudentGroupWhereInput = {};
  if (input.status !== "all") where.isActive = input.status === "active";
  if (input.specialtyId !== undefined) where.specialtyId = input.specialtyId;
  if (input.admissionYear !== undefined) where.admissionYear = input.admissionYear;
  if (input.graduationYear !== undefined) where.graduationYear = input.graduationYear;
  if (input.search) {
    where.OR = [{ code: { contains: input.search.toUpperCase() } }, { specialty: { name: { contains: input.search } } }, { specialty: { code: { contains: input.search.toUpperCase() } } }];
  }
  const orderBy: Prisma.StudentGroupOrderByWithRelationInput[] = [{ [input.sortBy]: input.sortOrder }, { id: "asc" }];
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actorId);
    const total = await tx.studentGroup.count({ where });
    const items = await tx.studentGroup.findMany({ where, select: groupSelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items: items.map(toGroup), pagination: { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) } };
  }, { isolationLevel: "RepeatableRead" });
}
export async function getGroup(id: string, actorId: string) {
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actorId);
    const item = await tx.studentGroup.findUnique({ where: { id }, select: groupSelect });
    if (!item) notFound();
    return toGroup(item);
  }, { isolationLevel: "RepeatableRead" });
}

// MARK: Create and Update
export async function createGroup(actorId: string, input: CreateGroupInput) {
  return transaction(actorId, async (tx) => {
    await assertActiveSpecialty(tx, input.specialtyId);
    assertYears(input.admissionYear ?? null, input.graduationYear ?? null);
    const item = await tx.studentGroup.create({ data: { specialtyId: input.specialtyId, code: input.code, admissionYear: input.admissionYear ?? null, graduationYear: input.graduationYear ?? null, isActive: true, archivedAt: null }, select: groupSelect });
    await audit(tx, actorId, item.id, "group.created");
    return toGroup(item);
  });
}
export async function updateGroup(actorId: string, id: string, input: UpdateGroupInput) {
  return transaction(actorId, async (tx) => {
    const current = await tx.studentGroup.findUnique({ where: { id }, select: groupSelect });
    if (!current) notFound();
    const admissionYear = input.admissionYear === undefined ? current.admissionYear : input.admissionYear;
    const graduationYear = input.graduationYear === undefined ? current.graduationYear : input.graduationYear;
    assertYears(admissionYear, graduationYear);
    const data: Prisma.StudentGroupUpdateInput = {};
    if (input.specialtyId !== undefined && input.specialtyId !== current.specialtyId) {
      if (current._count.students > 0) throw new GroupsError(409, "GROUP_HAS_STUDENTS", "Нельзя изменить специальность группы, в которой есть студенты");
      await assertActiveSpecialty(tx, input.specialtyId);
      data.specialty = { connect: { id: input.specialtyId } };
    }
    if (input.code !== undefined && input.code !== current.code) data.code = input.code;
    if (admissionYear !== current.admissionYear) data.admissionYear = admissionYear;
    if (graduationYear !== current.graduationYear) data.graduationYear = graduationYear;
    if (Object.keys(data).length === 0) return toGroup(current);
    const item = await tx.studentGroup.update({ where: { id }, data, select: groupSelect });
    await audit(tx, actorId, id, "group.updated");
    return toGroup(item);
  });
}

// MARK: Archive and Restore
export async function updateGroupStatus(actorId: string, id: string, input: UpdateGroupStatusInput) {
  return transaction(actorId, async (tx) => {
    const current = await tx.studentGroup.findUnique({ where: { id }, select: groupSelect });
    if (!current) notFound();
    if (current.isActive === input.isActive) return toGroup(current);
    if (input.isActive) await assertActiveSpecialty(tx, current.specialtyId);
    const item = await tx.studentGroup.update({ where: { id }, data: { isActive: input.isActive, archivedAt: input.isActive ? null : new Date() }, select: groupSelect });
    await audit(tx, actorId, id, input.isActive ? "group.restored" : "group.archived");
    return toGroup(item);
  });
}
