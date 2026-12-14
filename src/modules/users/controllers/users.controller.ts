import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { AuthError, authenticate } from "../../auth/services/auth.service.js";
import { createUserSchema, listUsersSchema, resetUserPasswordSchema, updateUserSchema, updateUserStatusSchema, userParamsSchema } from "../schemas/users.schema.js";
import * as usersService from "../services/users.service.js";

// MARK: HTTP helpers
function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof usersService.UsersError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  next(error);
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await fn(req, res); } catch (error) { handleError(error, res, next); } };
}
function actor(res: Response): usersService.AdminActor {
  const value = res.locals.usersActor as usersService.AdminActor | undefined;
  if (!value) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
  return value;
}

// MARK: Authorization
export const requireUsersAdmin: RequestHandler = async (req, res, next) => {
  try {
    res.set("Cache-Control", "no-store");
    const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (!token) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
    const { user, sessionId } = await authenticate(token);
    if (user.role !== "ADMIN") throw new usersService.UsersError(403, "FORBIDDEN", "Недостаточно прав");
    res.locals.usersActor = { userId: user.id, sessionId } satisfies usersService.AdminActor;
    next();
  } catch (error) { handleError(error, res, next); }
};

// MARK: Controller
export const list = handler(async (req, res) => {
  const data = await usersService.listUsers(actor(res), listUsersSchema.parse(req.query));
  res.json({ success: true, data });
});
export const getById = handler(async (req, res) => {
  const { id } = userParamsSchema.parse(req.params);
  res.json({ success: true, data: await usersService.getUser(actor(res), id) });
});
export const create = handler(async (req, res) => {
  const data = await usersService.createUser(actor(res), createUserSchema.parse(req.body));
  res.status(201).json({ success: true, data });
});
export const update = handler(async (req, res) => {
  const { id } = userParamsSchema.parse(req.params);
  res.json({ success: true, data: await usersService.updateUser(actor(res), id, updateUserSchema.parse(req.body)) });
});
export const updateStatus = handler(async (req, res) => {
  const { id } = userParamsSchema.parse(req.params);
  res.json({ success: true, data: await usersService.updateUserStatus(actor(res), id, updateUserStatusSchema.parse(req.body)) });
});
export const revokeSessions = handler(async (req, res) => {
  const { id } = userParamsSchema.parse(req.params);
  res.json({ success: true, data: await usersService.revokeUserSessions(actor(res), id) });
});
export const issuePasswordReset = handler(async (req, res) => {
  const { id } = userParamsSchema.parse(req.params);
  resetUserPasswordSchema.parse(req.body);
  res.status(201).json({ success: true, data: await usersService.issuePasswordReset(actor(res), id) });
});
