import { z } from "zod";

// MARK: Fields
const codeSchema = z.string().trim().min(1).max(50).regex(/^[\p{L}\p{N}][\p{L}\p{N} ._/-]*$/u, "Некорректный код группы").transform((value) => value.toUpperCase()).refine((value) => value.length <= 50, "Максимум 50 символов");
const yearSchema = z.number().int().min(1900).max(2100).nullable();
const pageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine((value) => value <= 100000, "Слишком большой номер страницы");
const limitSchema = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((value) => value <= 100, "Максимум 100 записей");
const groupFields = z.object({
  specialtyId: z.string().uuid(),
  code: codeSchema,
  admissionYear: yearSchema.optional(),
  graduationYear: yearSchema.optional(),
}).strict();
function validYears(data: { admissionYear?: number | null | undefined; graduationYear?: number | null | undefined }): boolean {
  return data.admissionYear == null || data.graduationYear == null || data.graduationYear >= data.admissionYear;
}

// MARK: Request Schemas
export const groupParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const createGroupSchema = groupFields.refine(validYears, { path: ["graduationYear"], message: "Год выпуска не может быть раньше года поступления" });
export const updateGroupSchema = groupFields.partial().refine((data) => Object.keys(data).length > 0, "Укажите хотя бы одно поле").refine(validYears, { path: ["graduationYear"], message: "Год выпуска не может быть раньше года поступления" });
export const updateGroupStatusSchema = z.object({ isActive: z.boolean() }).strict();
export const listGroupsSchema = z.object({
  search: z.string().trim().max(200).optional(),
  specialtyId: z.string().uuid().optional(),
  admissionYear: z.string().regex(/^\d{4}$/).transform(Number).refine((value) => value >= 1900 && value <= 2100).optional(),
  graduationYear: z.string().regex(/^\d{4}$/).transform(Number).refine((value) => value >= 1900 && value <= 2100).optional(),
  status: z.enum(["all", "active", "inactive"]).optional(),
  page: pageSchema.optional(),
  limit: limitSchema.optional(),
  sortBy: z.enum(["code", "admissionYear", "graduationYear", "createdAt", "updatedAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
}).strict().transform((query) => ({
  ...query,
  status: query.status ?? "all",
  page: query.page ?? 1,
  limit: query.limit ?? 20,
  sortBy: query.sortBy ?? "code",
  sortOrder: query.sortOrder ?? "asc",
}));

// MARK: Types
export type CreateGroupInput = z.infer<typeof createGroupSchema>;
export type UpdateGroupInput = z.infer<typeof updateGroupSchema>;
export type UpdateGroupStatusInput = z.infer<typeof updateGroupStatusSchema>;
export type ListGroupsInput = z.infer<typeof listGroupsSchema>;
