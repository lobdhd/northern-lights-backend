import { z } from "zod";

// MARK: Fields
const codeSchema = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Некорректный код категории").transform((value) => value.toUpperCase());
const prioritySchema = z.enum(["LOW", "NORMAL", "HIGH", "CRITICAL"]);
const descriptionSchema = z.string().trim().max(5000).transform((value) => value || null).nullable();
const pageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine((value) => value <= 100000, "Слишком большой номер страницы");
const limitSchema = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((value) => value <= 100, "Максимум 100 записей");

// MARK: Request Schemas
export const categoryParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const createCategorySchema = z.object({
  code: codeSchema,
  name: z.string().trim().min(2).max(150),
  description: descriptionSchema.optional(),
  defaultPriority: prioritySchema.optional(),
  sortOrder: z.number().int().min(0).max(2147483647).optional(),
}).strict();
export const updateCategorySchema = createCategorySchema.partial().refine((data) => Object.keys(data).length > 0, "Укажите хотя бы одно поле");
export const updateCategoryStatusSchema = z.object({ isActive: z.boolean() }).strict();
export const listCategoriesSchema = z.object({
  search: z.string().trim().max(150).optional(),
  status: z.enum(["all", "active", "inactive"]).optional(),
  defaultPriority: prioritySchema.optional(),
  page: pageSchema.optional(),
  limit: limitSchema.optional(),
  sortBy: z.enum(["sortOrder", "name", "code", "createdAt", "updatedAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
}).strict().transform((query) => ({
  search: query.search,
  status: query.status ?? "all",
  defaultPriority: query.defaultPriority,
  page: query.page ?? 1,
  limit: query.limit ?? 20,
  sortBy: query.sortBy ?? "sortOrder",
  sortOrder: query.sortOrder ?? "asc",
}));

// MARK: Types
export type CreateCategoryInput = z.infer<typeof createCategorySchema>;
export type UpdateCategoryInput = z.infer<typeof updateCategorySchema>;
export type UpdateCategoryStatusInput = z.infer<typeof updateCategoryStatusSchema>;
export type ListCategoriesInput = z.infer<typeof listCategoriesSchema>;
