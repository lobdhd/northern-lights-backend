import { z } from "zod";

// MARK: Fields
export const usernameSchema = z.string().trim().min(3).max(80).regex(/^[a-zA-Z0-9._-]+$/).transform((value) => value.toLowerCase());
export const nameSchema = z.string().trim().min(1).max(100);
const nameFields = z.object({ firstName: nameSchema, lastName: nameSchema, middleName: nameSchema.nullable().optional() }).strict();
const pageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine((value) => value <= 100000);
const limitSchema = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((value) => value <= 100);

// MARK: Requests
export const userParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const createUserSchema = nameFields.extend({ username: usernameSchema }).strict();
export const updateUserSchema = nameFields.partial().refine((value) => Object.keys(value).length > 0, "Укажите хотя бы одно поле");
export const updateUserStatusSchema = z.object({ status: z.enum(["ACTIVE", "BLOCKED", "ARCHIVED"]) }).strict();
export const resetUserPasswordSchema = z.object({ identityVerified: z.literal(true) }).strict();
export const listUsersSchema = z.object({
  search: z.string().trim().max(200).optional(),
  role: z.enum(["STUDENT", "PSYCHOLOGIST", "ADMIN"]).optional(),
  status: z.enum(["ACTIVE", "BLOCKED", "ARCHIVED"]).optional(),
  groupId: z.string().uuid().optional(),
  page: pageSchema.optional(),
  limit: limitSchema.optional(),
  sortBy: z.enum(["username", "firstName", "lastName", "createdAt", "updatedAt", "lastLoginAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
}).strict().transform((query) => ({ ...query, page: query.page ?? 1, limit: query.limit ?? 20, sortBy: query.sortBy ?? "lastName", sortOrder: query.sortOrder ?? "asc" }));
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;
export type UpdateUserStatusInput = z.infer<typeof updateUserStatusSchema>;
export type ListUsersInput = z.infer<typeof listUsersSchema>;
