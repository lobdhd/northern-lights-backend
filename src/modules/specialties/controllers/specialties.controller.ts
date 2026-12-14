import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { AuthError, authenticate } from "../../auth/services/auth.service.js";
import { createSpecialtySchema, listSpecialtiesSchema, specialtyParamsSchema, updateSpecialtySchema, updateSpecialtyStatusSchema } from "../schemas/specialties.schema.js";
import * as specialtiesService from "../services/specialties.service.js";

// MARK: HTTP Helpers
function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof specialtiesService.SpecialtiesError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  next(error);
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => {
    try { await fn(req, res); }
    catch (error) { handleError(error, res, next); }
  };
}
function actorId(res: Response): string {
  const id: unknown = res.locals.specialtiesActorId;
  if (typeof id !== "string") throw new specialtiesService.SpecialtiesError(401, "UNAUTHORIZED", "Требуется авторизация");
  return id;
}

// MARK: Auth Adapter
// Uses the existing Auth service because the shared middleware contract was not provided.
export const requireSpecialtiesAdmin: RequestHandler = async (req, res, next) => {
  try {
    const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (!token) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
    const { user } = await authenticate(token);
    if (user.role !== "ADMIN") throw new specialtiesService.SpecialtiesError(403, "FORBIDDEN", "Недостаточно прав");
    res.locals.specialtiesActorId = user.id;
    next();
  } catch (error) { handleError(error, res, next); }
};

// MARK: Controller
export const list = handler(async (req, res) => {
  const input = listSpecialtiesSchema.parse(req.query);
  const data = await specialtiesService.listSpecialties(input, actorId(res));
  res.json({ success: true, data });
});
export const getById = handler(async (req, res) => {
  const { id } = specialtyParamsSchema.parse(req.params);
  const data = await specialtiesService.getSpecialty(id, actorId(res));
  res.json({ success: true, data });
});
export const create = handler(async (req, res) => {
  const input = createSpecialtySchema.parse(req.body);
  const data = await specialtiesService.createSpecialty(actorId(res), input);
  res.status(201).json({ success: true, data });
});
export const update = handler(async (req, res) => {
  const { id } = specialtyParamsSchema.parse(req.params);
  const input = updateSpecialtySchema.parse(req.body);
  const data = await specialtiesService.updateSpecialty(actorId(res), id, input);
  res.json({ success: true, data });
});
export const updateStatus = handler(async (req, res) => {
  const { id } = specialtyParamsSchema.parse(req.params);
  const input = updateSpecialtyStatusSchema.parse(req.body);
  const data = await specialtiesService.updateSpecialtyStatus(actorId(res), id, input);
  res.json({ success: true, data });
});
