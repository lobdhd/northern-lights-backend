import type { Request, Response, NextFunction, RequestHandler, CookieOptions } from "express";
import { z } from "zod";
import * as schema from "../schemas/auth.schema.js";
import * as service from "../services/auth.service.js";

// MARK: Response Helpers
const cookieName = process.env.NODE_ENV === "production" ? "__Secure-nl_refresh" : "nl_refresh";
const cookieOptions: CookieOptions = { httpOnly: true, secure: process.env.NODE_ENV === "production", sameSite: "strict", path: "/api/v1/auth" };
type AuthContext = Awaited<ReturnType<typeof service.authenticate>>;
export function authContext(res: Response): AuthContext {
  const context = res.locals.auth as AuthContext | undefined;
  if (!context) throw new service.AuthError(401, "INVALID_SESSION", "Требуется авторизация");
  return context;
}
function ok(res: Response, data: unknown, status = 200) { res.status(status).json({ success: true, data }); }
function clearRefresh(res: Response) { res.clearCookie(cookieName, cookieOptions); }
function sessionResponse(res: Response, result: Awaited<ReturnType<typeof service.login>>) {
  const { refreshToken, ...data } = result;
  res.cookie(cookieName, refreshToken, { ...cookieOptions, maxAge: service.refreshSeconds * 1000 });
  ok(res, data);
}
function wrap(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch((error: unknown) => {
      if (error instanceof z.ZodError) {
        res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Проверьте входные данные", issues: error.issues.map((issue) => ({ path: issue.path, message: issue.message })) } });
      } else if (error instanceof service.AuthError) {
        res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
      } else next(error);
    });
  };
}

// MARK: Authentication Middleware
export const requireAuth = wrap(async (req, res, next) => {
  const match = req.get("authorization")?.match(/^Bearer ([^\s]+)$/i);
  if (!match?.[1]) throw new service.AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
  res.locals.auth = await service.authenticate(match[1]);
  next();
});

// MARK: Registration and Login
export const registrationOptions = wrap(async (_req, res) => { ok(res, await service.registrationOptions()); });
export const register = wrap(async (req, res) => { ok(res, await service.register(schema.registerSchema.parse(req.body)), 201); });
export const login = wrap(async (req, res) => { sessionResponse(res, await service.login(schema.loginSchema.parse(req.body), req.get("user-agent"))); });
export const me = wrap(async (_req, res) => { ok(res, authContext(res).user); });

// MARK: Refresh and Logout
export const refresh = wrap(async (req, res) => {
  const token = schema.refreshTokenSchema.safeParse(req.cookies?.[cookieName]);
  if (!token.success) { clearRefresh(res); throw new service.AuthError(401, "INVALID_SESSION", "Сессия недействительна"); }
  try { sessionResponse(res, await service.refresh(token.data)); }
  catch (error) { if (error instanceof service.AuthError && error.status === 401) clearRefresh(res); throw error; }
});
export const logout = wrap(async (req, res) => {
  const token = schema.refreshTokenSchema.safeParse(req.cookies?.[cookieName]);
  if (token.success) await service.logout(token.data);
  clearRefresh(res);
  ok(res, { loggedOut: true });
});
export const logoutAll = wrap(async (_req, res) => { await service.logoutAll(authContext(res).user.id); clearRefresh(res); ok(res, { loggedOut: true }); });
export const listSessions = wrap(async (_req, res) => { const context = authContext(res); ok(res, await service.listSessions(context.user.id, context.familyId)); });
export const revokeSession = wrap(async (req, res) => {
  const context = authContext(res);
  const result = await service.revokeSession(context.user.id, schema.sessionIdSchema.parse(req.params.id), context.familyId);
  if (result.current) clearRefresh(res);
  ok(res, { revoked: true });
});

// MARK: Password and MFA
export const resetPassword = wrap(async (req, res) => { const result = await service.resetPassword(schema.resetPasswordSchema.parse(req.body)); clearRefresh(res); ok(res, result); });
export const changePassword = wrap(async (req, res) => { const result = await service.changePassword(authContext(res).user.id, schema.changePasswordSchema.parse(req.body)); clearRefresh(res); ok(res, result); });
export const setupMfa = wrap(async (req, res) => { ok(res, await service.setupMfa(schema.mfaSetupSchema.parse(req.body))); });
export const confirmMfa = wrap(async (req, res) => { const result = await service.confirmMfa(schema.mfaConfirmSchema.parse(req.body)); clearRefresh(res); ok(res, result); });
