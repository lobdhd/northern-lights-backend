import { prisma } from "../../../prisma/Client.js";
import type { Prisma } from "../../../generated/prisma/client.js";
import type { CreateCategoryInput, ListCategoriesInput, UpdateCategoryInput, UpdateCategoryStatusInput } from "../schemas/categories.schema.js";

// MARK: Errors and Select
export class CategoriesError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export type CategoryActor = { userId: string; sessionId: string };
const availableSelect = { id: true, code: true, name: true, description: true, sortOrder: true } satisfies Prisma.TicketCategorySelect;
const categorySelect = { ...availableSelect, defaultPriority: true, isActive: true, createdAt: true, updatedAt: true } satisfies Prisma.TicketCategorySelect;
type Tx = Prisma.TransactionClient;
function notFound(): never { throw new CategoriesError(404, "CATEGORY_NOT_FOUND", "Категория не найдена"); }
function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

// MARK: Transactions and Audit
async function assertAdmin(tx: Tx, actor: CategoryActor) {
  const session = await tx.userSession.findFirst({
    where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } },
    select: { user: { select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } },
  });
  if (!session || session.user.status !== "ACTIVE" || !session.user.mfaCredential?.enabledAt) throw new CategoriesError(401, "INVALID_SESSION", "Сессия недействительна");
  if (session.user.role !== "ADMIN") throw new CategoriesError(403, "FORBIDDEN", "Недостаточно прав");
}
async function transaction<T>(actor: CategoryActor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx) => {
        await assertAdmin(tx, actor);
        return fn(tx);
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (hasCode(error, "P2034")) {
        if (attempt < 2) continue;
        throw new CategoriesError(409, "WRITE_CONFLICT", "Конфликт изменений. Повторите запрос");
      }
      if (hasCode(error, "P2002")) throw new CategoriesError(409, "CATEGORY_CODE_TAKEN", "Категория с таким кодом уже существует");
      if (hasCode(error, "P2025")) notFound();
      throw error;
    }
  }
}
async function audit(tx: Tx, actor: CategoryActor, categoryId: string, action: string) {
  await tx.auditLog.create({ data: { actorUserId: actor.userId, action, targetType: "TicketCategory", targetId: categoryId, outcome: "SUCCESS" } });
}

// MARK: Read
export async function listAvailableCategories() {
  const items = await prisma.ticketCategory.findMany({ where: { isActive: true }, select: availableSelect, orderBy: [{ sortOrder: "asc" }, { name: "asc" }, { id: "asc" }] });
  return { items };
}
export async function listCategories(input: ListCategoriesInput, actor: CategoryActor) {
  const where: Prisma.TicketCategoryWhereInput = {};
  if (input.status !== "all") where.isActive = input.status === "active";
  if (input.defaultPriority !== undefined) where.defaultPriority = input.defaultPriority;
  if (input.search) where.OR = [{ code: { contains: input.search.toUpperCase() } }, { name: { contains: input.search } }];
  const orderBy: Prisma.TicketCategoryOrderByWithRelationInput[] = input.sortBy === "sortOrder" ? [{ sortOrder: input.sortOrder }, { name: "asc" }, { id: "asc" }] : [{ [input.sortBy]: input.sortOrder }, { id: "asc" }];
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actor);
    const total = await tx.ticketCategory.count({ where });
    const items = await tx.ticketCategory.findMany({ where, select: categorySelect, orderBy, skip: (input.page - 1) * input.limit, take: input.limit });
    return { items, pagination: { page: input.page, limit: input.limit, total, totalPages: Math.ceil(total / input.limit) } };
  }, { isolationLevel: "RepeatableRead" });
}
export async function getCategory(id: string, actor: CategoryActor) {
  return prisma.$transaction(async (tx) => {
    await assertAdmin(tx, actor);
    const item = await tx.ticketCategory.findUnique({ where: { id }, select: categorySelect });
    if (!item) notFound();
    return item;
  }, { isolationLevel: "RepeatableRead" });
}

// MARK: Create and Update
export async function createCategory(actor: CategoryActor, input: CreateCategoryInput) {
  return transaction(actor, async (tx) => {
    const item = await tx.ticketCategory.create({ data: { code: input.code, name: input.name, description: input.description ?? null, defaultPriority: input.defaultPriority ?? "NORMAL", sortOrder: input.sortOrder ?? 0, isActive: true }, select: categorySelect });
    await audit(tx, actor, item.id, "category.created");
    return item;
  });
}
export async function updateCategory(actor: CategoryActor, id: string, input: UpdateCategoryInput) {
  return transaction(actor, async (tx) => {
    const current = await tx.ticketCategory.findUnique({ where: { id }, select: categorySelect });
    if (!current) notFound();
    const data: Prisma.TicketCategoryUpdateInput = {};
    if (input.code !== undefined && input.code !== current.code) data.code = input.code;
    if (input.name !== undefined && input.name !== current.name) data.name = input.name;
    if (input.description !== undefined && input.description !== current.description) data.description = input.description;
    if (input.defaultPriority !== undefined && input.defaultPriority !== current.defaultPriority) data.defaultPriority = input.defaultPriority;
    if (input.sortOrder !== undefined && input.sortOrder !== current.sortOrder) data.sortOrder = input.sortOrder;
    if (Object.keys(data).length === 0) return current;
    const item = await tx.ticketCategory.update({ where: { id }, data, select: categorySelect });
    await audit(tx, actor, id, "category.updated");
    return item;
  });
}

// MARK: Activation
export async function updateCategoryStatus(actor: CategoryActor, id: string, input: UpdateCategoryStatusInput) {
  return transaction(actor, async (tx) => {
    const current = await tx.ticketCategory.findUnique({ where: { id }, select: categorySelect });
    if (!current) notFound();
    if (current.isActive === input.isActive) return current;
    const item = await tx.ticketCategory.update({ where: { id }, data: { isActive: input.isActive }, select: categorySelect });
    await audit(tx, actor, id, input.isActive ? "category.activated" : "category.deactivated");
    return item;
  });
}
