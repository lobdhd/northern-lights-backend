import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { AuthError, authenticate } from "../../auth/services/auth.service.js";
import { availablePsychologistsSchema, listPsychologistsSchema, psychologistParamsSchema, updateMyPsychologistSchema, updatePsychologistSchema, psychologistAvailabilitySchema } from "../schemas/psychologists.schema.js";
import * as service from "../services/psychologists.service.js";

function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof service.PsychologistsError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  next(error);
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await fn(req, res); } catch (error) { handleError(error, res, next); } };
}
function actor(res: Response): service.PsychologistActor {
  const value = res.locals.psychologistsActor as service.PsychologistActor | undefined;
  if (!value) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
  return value;
}
function requireRole(role?: "ADMIN" | "PSYCHOLOGIST"): RequestHandler {
  return async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
      if (!token) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
      const { user, sessionId } = await authenticate(token);
      if (role && user.role !== role) throw new service.PsychologistsError(403, "FORBIDDEN", "Недостаточно прав");
      res.locals.psychologistsActor = { userId: user.id, sessionId } satisfies service.PsychologistActor;
      next();
    } catch (error) { handleError(error, res, next); }
  };
}
export const requirePsychologistsAdmin = requireRole("ADMIN");
export const requirePsychologist = requireRole("PSYCHOLOGIST");
export const requireAuthenticated = requireRole();
export const available = handler(async (req, res) => {
  res.json({ success: true, data: await service.listAvailablePsychologists(actor(res), availablePsychologistsSchema.parse(req.query)) });
});
export const list = handler(async (req, res) => {
  res.json({ success: true, data: await service.listPsychologists(actor(res), listPsychologistsSchema.parse(req.query)) });
});
export const getById = handler(async (req, res) => {
  const { id } = psychologistParamsSchema.parse(req.params);
  res.json({ success: true, data: await service.getPsychologist(actor(res), id) });
});
export const getMe = handler(async (_req, res) => {
  res.json({ success: true, data: await service.getMyPsychologist(actor(res)) });
});
export const getMyWorkload = handler(async (_req, res) => {
  res.json({ success: true, data: await service.getMyWorkload(actor(res)) });
});
export const updateMe = handler(async (req, res) => {
  res.json({ success: true, data: await service.updateMyPsychologist(actor(res), updateMyPsychologistSchema.parse(req.body)) });
});
export const updateById = handler(async (req, res) => {
  const { id } = psychologistParamsSchema.parse(req.params);
  res.json({ success: true, data: await service.updatePsychologist(actor(res), id, updatePsychologistSchema.parse(req.body)) });
});
export const updateMyAvailability = handler(async (req, res) => {
  res.json({ success: true, data: await service.updateMyAvailability(actor(res), psychologistAvailabilitySchema.parse(req.body)) });
});
export const updateAvailabilityById = handler(async (req, res) => {
  const { id } = psychologistParamsSchema.parse(req.params);
  res.json({ success: true, data: await service.updatePsychologistAvailability(actor(res), id, psychologistAvailabilitySchema.parse(req.body)) });
});
