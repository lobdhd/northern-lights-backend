import { z } from "zod";

const pageSchema = z.string().regex(/^[1-9]\d{0,5}$/).transform(Number).refine((value) => value <= 100000);
const limitSchema = z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).refine((value) => value <= 100);
const booleanQuery = z.enum(["true", "false"]).transform((value) => value === "true");
const paginationFields = { search: z.string().trim().max(200).optional(), page: pageSchema.optional(), limit: limitSchema.optional() };
export const psychologistParamsSchema = z.object({ id: z.string().uuid() }).strict();
export const availablePsychologistsSchema = z.object(paginationFields).strict().transform((query) => ({ ...query, page: query.page ?? 1, limit: query.limit ?? 20 }));
export const listPsychologistsSchema = z.object({
  ...paginationFields,
  status: z.enum(["ACTIVE", "BLOCKED", "ARCHIVED"]).optional(),
  isAcceptingTickets: booleanQuery.optional(),
  isAcceptingAppointments: booleanQuery.optional(),
  sortBy: z.enum(["lastName", "firstName", "createdAt", "updatedAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
}).strict().transform((query) => ({ ...query, page: query.page ?? 1, limit: query.limit ?? 20, sortBy: query.sortBy ?? "lastName", sortOrder: query.sortOrder ?? "asc" }));
const bioSchema = z.string().trim().min(1).max(4000).nullable();
export const updateMyPsychologistSchema = z.object({ bio: bioSchema }).strict();
export const updatePsychologistSchema = z.object({
  jobTitle: z.string().trim().min(1).max(150).nullable().optional(),
  office: z.string().trim().min(1).max(100).nullable().optional(),
  bio: bioSchema.optional(),
}).strict().refine((input) => input.jobTitle !== undefined || input.office !== undefined || input.bio !== undefined, { message: "Передайте хотя бы одно поле" });
export const psychologistAvailabilitySchema = z.object({
  isAcceptingTickets: z.boolean().optional(),
  isAcceptingAppointments: z.boolean().optional(),
}).strict().refine((input) => input.isAcceptingTickets !== undefined || input.isAcceptingAppointments !== undefined, { message: "Передайте хотя бы один параметр доступности" });
export type AvailablePsychologistsInput = z.infer<typeof availablePsychologistsSchema>;
export type ListPsychologistsInput = z.infer<typeof listPsychologistsSchema>;
export type UpdateMyPsychologistInput = z.infer<typeof updateMyPsychologistSchema>;
export type UpdatePsychologistInput = z.infer<typeof updatePsychologistSchema>;
export type PsychologistAvailabilityInput = z.infer<typeof psychologistAvailabilitySchema>;
