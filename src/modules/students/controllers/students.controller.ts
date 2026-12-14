import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { AuthError, authenticate } from "../../auth/services/auth.service.js";
import { listStudentsSchema, studentParamsSchema, transferStudentSchema, verifyStudentSchema } from "../schemas/students.schema.js";
import * as studentsService from "../services/students.service.js";

function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof studentsService.StudentsError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  next(error);
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await fn(req, res); } catch (error) { handleError(error, res, next); } };
}
function actor(res: Response): studentsService.StudentActor {
  const value = res.locals.studentsActor as studentsService.StudentActor | undefined;
  if (!value) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
  return value;
}
function requireRole(role: "ADMIN" | "STUDENT"): RequestHandler {
  return async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
      if (!token) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
      const { user, sessionId } = await authenticate(token);
      if (user.role !== role) throw new studentsService.StudentsError(403, "FORBIDDEN", "Недостаточно прав");
      res.locals.studentsActor = { userId: user.id, sessionId } satisfies studentsService.StudentActor;
      next();
    } catch (error) { handleError(error, res, next); }
  };
}
export const requireStudentsAdmin = requireRole("ADMIN");
export const requireStudent = requireRole("STUDENT");
export const list = handler(async (req, res) => {
  res.json({ success: true, data: await studentsService.listStudents(actor(res), listStudentsSchema.parse(req.query)) });
});
export const getById = handler(async (req, res) => {
  const { id } = studentParamsSchema.parse(req.params);
  res.json({ success: true, data: await studentsService.getStudent(actor(res), id) });
});
export const getMe = handler(async (_req, res) => {
  res.json({ success: true, data: await studentsService.getMyStudentProfile(actor(res)) });
});
export const transfer = handler(async (req, res) => {
  const { id } = studentParamsSchema.parse(req.params);
  res.json({ success: true, data: await studentsService.transferStudent(actor(res), id, transferStudentSchema.parse(req.body)) });
});
export const verify = handler(async (req, res) => {
  const { id } = studentParamsSchema.parse(req.params);
  res.json({ success: true, data: await studentsService.verifyStudent(actor(res), id, verifyStudentSchema.parse(req.body)) });
});
