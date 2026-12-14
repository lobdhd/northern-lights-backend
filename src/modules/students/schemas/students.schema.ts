import { z } from "zod";

const uuidSchema = z.string().uuid();
const pageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine((value) => value <= 100000);
const limitSchema = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((value) => value <= 100);
export const studentParamsSchema = z.object({ id: uuidSchema }).strict();
export const transferStudentSchema = z.object({ groupId: uuidSchema }).strict();
export const verifyStudentSchema = z.object({ verified: z.boolean() }).strict();
export const listStudentsSchema = z.object({
  search: z.string().trim().max(200).optional(),
  groupId: uuidSchema.optional(),
  specialtyId: uuidSchema.optional(),
  status: z.enum(["ACTIVE", "BLOCKED", "ARCHIVED"]).optional(),
  verified: z.enum(["true", "false"]).transform((value) => value === "true").optional(),
  page: pageSchema.optional(),
  limit: limitSchema.optional(),
  sortBy: z.enum(["lastName", "firstName", "username", "createdAt", "updatedAt", "membershipVerifiedAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
}).strict().transform((query) => ({ ...query, page: query.page ?? 1, limit: query.limit ?? 20, sortBy: query.sortBy ?? "lastName", sortOrder: query.sortOrder ?? "asc" }));
export type ListStudentsInput = z.infer<typeof listStudentsSchema>;
export type TransferStudentInput = z.infer<typeof transferStudentSchema>;
export type VerifyStudentInput = z.infer<typeof verifyStudentSchema>;
