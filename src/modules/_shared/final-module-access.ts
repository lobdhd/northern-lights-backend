import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { prisma } from "../../prisma/Client.js";
import type { Prisma } from "../../generated/prisma/client.js";
import { AuthError, authenticate } from "../auth/services/auth.service.js";

export type Tx = Prisma.TransactionClient;
export type Role = "STUDENT" | "PSYCHOLOGIST" | "ADMIN";
export type Actor = { userId: string; sessionId: string };
export type Principal = Actor & { role: Role };
export class ModuleError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) { super(message); }
}
export function fail(status: number, code: string, message: string): never { throw new ModuleError(status, code, message); }
export function forbidden(): never { return fail(403, "FORBIDDEN", "Недостаточно прав"); }
export function hasCode(error: unknown, code: string): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === code; }
function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof ModuleError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  next(error);
}
export function requireAccess(...roles: Role[]): RequestHandler {
  return async (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
      if (!token) fail(401, "UNAUTHORIZED", "Требуется авторизация");
      const { user, sessionId } = await authenticate(token);
      if (roles.length && !roles.includes(user.role)) forbidden();
      res.locals.finalModuleActor = { userId: user.id, sessionId } satisfies Actor;
      next();
    } catch (error) { handleError(error, res, next); }
  };
}
export function handler(fn: (req: Request, actor: Actor) => Promise<unknown>, status = 200): RequestHandler {
  return async (req, res, next) => {
    try {
      const actor = res.locals.finalModuleActor as Actor | undefined;
      if (!actor) fail(401, "UNAUTHORIZED", "Требуется авторизация");
      res.status(status).json({ success: true, data: await fn(req, actor) });
    } catch (error) { handleError(error, res, next); }
  };
}
export async function transaction<T>(actor: Actor, roles: readonly Role[], fn: (tx: Tx, principal: Principal) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await prisma.$transaction(async (tx: Tx) => {
        const session = await tx.userSession.findFirst({ where: { id: actor.sessionId, userId: actor.userId, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() } }, select: { user: { select: { role: true, status: true, mfaCredential: { select: { enabledAt: true } } } } } });
        if (!session || session.user.status !== "ACTIVE" || (session.user.role !== "STUDENT" && !session.user.mfaCredential?.enabledAt)) fail(401, "INVALID_SESSION", "Сессия недействительна");
        if (roles.length && !roles.includes(session.user.role)) forbidden();
        return fn(tx, { ...actor, role: session.user.role });
      }, { isolationLevel: "Serializable", timeout: 15000 });
    } catch (error) {
      if (hasCode(error, "P2034") && attempt < 2) continue;
      if (hasCode(error, "P2034") || hasCode(error, "P2002")) fail(409, "WRITE_CONFLICT", "Конфликт изменений. Обновите данные и повторите запрос");
      if (hasCode(error, "P2025")) fail(404, "NOT_FOUND", "Запись не найдена");
      throw error;
    }
  }
}
export async function logAction(tx: Tx, principal: Principal, action: string, targetType: string, targetId: string): Promise<void> {
  await tx.auditLog.create({ data: { actorUserId: principal.userId, action, targetType, targetId, outcome: "SUCCESS" } });
}
export function pagination(page: number, limit: number, total: number) { return { page, limit, total, totalPages: Math.ceil(total / limit) }; }
