import type { Request, Response, RequestHandler, NextFunction } from "express";
import { ZodError } from "zod";
import { anonymousCreateSchema, anonymousRecoverSchema, anonymousParamsSchema, anonymousHistorySchema, anonymousEmptySchema } from "../schemas/anonymous.schema.js";
import * as service from "../services/anonymous.service.js";

// MARK: HTTP helpers
function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join(".") })) } });
    return;
  }
  if (error instanceof service.AnonymousError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  // Never forward DB errors containing query arguments or guest content to generic loggers.
  next(new Error("Anonymous module internal error"));
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await fn(req, res); } catch (error) { handleError(error, res, next); } };
}
function token(req: Request): string {
  const value = req.get("authorization")?.match(/^Bearer (nla_[A-Za-z0-9_-]{43})$/i)?.[1];
  if (!value) throw new service.AnonymousError(401, "INVALID_ANONYMOUS_SESSION", "Требуется анонимная сессия");
  return value;
}
function id(req: Request): string { return anonymousParamsSchema.parse(req.params).id; }
function actionId(req: Request): string { anonymousEmptySchema.parse(req.body === undefined ? {} : req.body); return id(req); }
function ok(res: Response, data: unknown, status = 200): void { res.status(status).json({ success: true, data }); }

// MARK: Controllers
export const policy = handler(async (_req, res) => { ok(res, service.anonymousPolicy()); });
export const create = handler(async (req, res) => { ok(res, await service.createAnonymousTicket(anonymousCreateSchema.parse(req.body)), 201); });
export const recover = handler(async (req, res) => { ok(res, await service.recoverAnonymousSession(anonymousRecoverSchema.parse(req.body)), 201); });
export const logout = handler(async (req, res) => { anonymousEmptySchema.parse(req.body === undefined ? {} : req.body); ok(res, await service.logoutAnonymous(token(req))); });
export const getById = handler(async (req, res) => { ok(res, await service.getAnonymousTicket(token(req), id(req))); });
export const history = handler(async (req, res) => { ok(res, await service.listAnonymousHistory(token(req), id(req), anonymousHistorySchema.parse(req.query))); });
export const close = handler(async (req, res) => { ok(res, await service.closeAnonymousTicket(token(req), actionId(req))); });
export const reopen = handler(async (req, res) => { ok(res, await service.reopenAnonymousTicket(token(req), actionId(req))); });
