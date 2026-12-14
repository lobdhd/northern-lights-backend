import { z } from "zod";

// MARK: Fields
const codeSchema = z.string().trim().min(1).max(50).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Некорректный код специальности").transform((value) => value.toUpperCase());
const nameSchema = z.string().trim().min(2).max(200);
const descriptionSchema = z.string().trim().max(5000).transform((value) => value || null).nullable();
const pageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine((value) => value <= 100000, "Слишком большой номер страницы");
const limitSchema = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((value) => value <= 100, "Максимум 100 записей");

// MARK: Request Schemas
export const specialtyParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const createSpecialtySchema = z.object({
  code: codeSchema,
  name: nameSchema,
  description: descriptionSchema.optional(),
}).strict();
export const updateSpecialtySchema = createSpecialtySchema.partial().refine((data) => Object.keys(data).length > 0, "Укажите хотя бы одно поле");
export const updateSpecialtyStatusSchema = z.object({ isActive: z.boolean() }).strict();
export const listSpecialtiesSchema = z.object({
  search: z.string().trim().max(200).optional(),
  status: z.enum(["all", "active", "inactive"]).optional(),
  page: pageSchema.optional(),
  limit: limitSchema.optional(),
  sortBy: z.enum(["name", "code", "createdAt", "updatedAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
}).strict().transform((query) => ({
  search: query.search,
  status: query.status ?? "all",
  page: query.page ?? 1,
  limit: query.limit ?? 20,
  sortBy: query.sortBy ?? "name",
  sortOrder: query.sortOrder ?? "asc",
}));

// MARK: Types
export type CreateSpecialtyInput = z.infer<typeof createSpecialtySchema>;
export type UpdateSpecialtyInput = z.infer<typeof updateSpecialtySchema>;
export type UpdateSpecialtyStatusInput = z.infer<typeof updateSpecialtyStatusSchema>;
export type ListSpecialtiesInput = z.infer<typeof listSpecialtiesSchema>;
