import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateSpecialtyInput, ListSpecialtiesInput, UpdateSpecialtyInput, UpdateSpecialtyStatusInput } from "../schemas/specialties.schema.js";

// MARK: Errors and Select
export class SpecialtiesError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
const specialtySelect = {
  id: true,
  code: true,
  name: true,
  description: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { groups: true } },
} satisfies Prisma.SpecialtySelect;
type SpecialtyRecord = Prisma.SpecialtyGetPayload<{ select: typeof specialtySelect }>;
type Tx = Prisma.TransactionClient;
function toSpecialty({ _count, ...specialty }: SpecialtyRecord) {
  return { ...specialty, groupCount: _count.groups };
}
function notFound(): never { throw new SpecialtiesError(404, "SPECIALTY_NOT_FOUND", "Специальность не найдена"); }
function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

// MARK: Transactions and Audit
async function assertAdmin(tx: Tx, actorId: string) {
  const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } });
  if (!actor || actor.role !== "ADMIN" || actor.status !== "ACTIVE" || !actor.mfaCredential?.enabledAt) {
    throw new SpecialtiesError(403, "FORBIDDEN", "Недостаточно прав");
  }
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
        throw new SpecialtiesError(409, "WRITE_CONFLICT", "Конфликт изменений. Повторите запрос");
      }
      if (hasCode(error, "P2002")) throw new SpecialtiesError(409, "SPECIALTY_CODE_TAKEN", "Специальность с таким кодом уже существует");
      if (hasCode(error, "P2025")) notFound();
      throw error;
    }
  }
}
async function audit(tx: Tx, actorId: string, specialtyId: string, action: string) {
  await tx.auditLog.create({ data: { actorUserId: actorId, action, targetType: "Specialty", targetId: specialtyId, outcome: "SUCCESS" } });
}

// MARK: Read
export async function listSpecialties(input: ListSpecialtiesInput, actorId: string) {
  const where: Prisma.SpecialtyWhereInput = {};
  if (input.status !== "all") where.isActive = input.status === "active";
  if (input.search) {
    where.OR = [{ code: { contains: input.search.toUpperCase() } }, { name: { contains: input.search } }];
  }
  const orderBy: Prisma.SpecialtyOrderByWithRelationInput[] = [{ [input.sortBy]: input.sortOrder }, { id: "asc" }];
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actorId);
    const total = await tx.specialty.count({ where });
    const items = await tx.specialty.findMany({ where, select: specialtySelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items: items.map(toSpecialty), pagination: { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) } };
  }, { isolationLevel: "RepeatableRead" });
}
export async function getSpecialty(id: string, actorId: string) {
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actorId);
    const item = await tx.specialty.findUnique({ where: { id }, select: specialtySelect });
    if (!item) notFound();
    return toSpecialty(item);
  }, { isolationLevel: "RepeatableRead" });
}

// MARK: Create and Update
export async function createSpecialty(actorId: string, input: CreateSpecialtyInput) {
  return transaction(actorId, async (tx) => {
    const item = await tx.specialty.create({ data: { code: input.code, name: input.name, description: input.description ?? null, isActive: true }, select: specialtySelect });
    await audit(tx, actorId, item.id, "specialty.created");
    return toSpecialty(item);
  });
}
export async function updateSpecialty(actorId: string, id: string, input: UpdateSpecialtyInput) {
  return transaction(actorId, async (tx) => {
    const current = await tx.specialty.findUnique({ where: { id }, select: specialtySelect });
    if (!current) notFound();
    const data: Prisma.SpecialtyUpdateInput = {};
    if (input.code !== undefined && input.code !== current.code) data.code = input.code;
    if (input.name !== undefined && input.name !== current.name) data.name = input.name;
    if (input.description !== undefined && input.description !== current.description) data.description = input.description;
    if (Object.keys(data).length === 0) return toSpecialty(current);
    const item = await tx.specialty.update({ where: { id }, data, select: specialtySelect });
    await audit(tx, actorId, id, "specialty.updated");
    return toSpecialty(item);
  });
}

// MARK: Activation
export async function updateSpecialtyStatus(actorId: string, id: string, input: UpdateSpecialtyStatusInput) {
  return transaction(actorId, async (tx) => {
    const current = await tx.specialty.findUnique({ where: { id }, select: specialtySelect });
    if (!current) notFound();
    if (current.isActive === input.isActive) return toSpecialty(current);
    const item = await tx.specialty.update({ where: { id }, data: { isActive: input.isActive }, select: specialtySelect });
    await audit(tx, actorId, id, input.isActive ? "specialty.activated" : "specialty.deactivated");
    return toSpecialty(item);
  });
}
