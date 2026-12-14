import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { AuthError, authenticate } from "../../auth/services/auth.service.js";
import { categoryParamsSchema, createCategorySchema, listCategoriesSchema, updateCategorySchema, updateCategoryStatusSchema } from "../schemas/categories.schema.js";
import * as categoriesService from "../services/categories.service.js";

// MARK: HTTP Helpers
function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof categoriesService.CategoriesError) {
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
function actor(res: Response): categoriesService.CategoryActor {
  const value: unknown = res.locals.categoriesActor;
  if (typeof value !== "object" || value === null || !("userId" in value) || !("sessionId" in value) || typeof value.userId !== "string" || typeof value.sessionId !== "string") throw new categoriesService.CategoriesError(401, "UNAUTHORIZED", "Требуется авторизация");
  return { userId: value.userId, sessionId: value.sessionId };
}

// MARK: Auth Adapter
export const requireCategoriesAdmin: RequestHandler = async (req, res, next) => {
  try {
    const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (!token) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
    const { user, sessionId } = await authenticate(token);
    if (user.role !== "ADMIN") throw new categoriesService.CategoriesError(403, "FORBIDDEN", "Недостаточно прав");
    res.locals.categoriesActor = { userId: user.id, sessionId };
    next();
  } catch (error) { handleError(error, res, next); }
};

// MARK: Controller
export const available = handler(async (_req, res) => {
  const data = await categoriesService.listAvailableCategories();
  res.set("Cache-Control", "no-store").json({ success: true, data });
});
export const list = handler(async (req, res) => {
  const input = listCategoriesSchema.parse(req.query);
  const data = await categoriesService.listCategories(input, actor(res));
  res.json({ success: true, data });
});
export const getById = handler(async (req, res) => {
  const { id } = categoryParamsSchema.parse(req.params);
  const data = await categoriesService.getCategory(id, actor(res));
  res.json({ success: true, data });
});
export const create = handler(async (req, res) => {
  const input = createCategorySchema.parse(req.body);
  const data = await categoriesService.createCategory(actor(res), input);
  res.status(201).json({ success: true, data });
});
export const update = handler(async (req, res) => {
  const { id } = categoryParamsSchema.parse(req.params);
  const input = updateCategorySchema.parse(req.body);
  const data = await categoriesService.updateCategory(actor(res), id, input);
  res.json({ success: true, data });
});
export const updateStatus = handler(async (req, res) => {
  const { id } = categoryParamsSchema.parse(req.params);
  const input = updateCategoryStatusSchema.parse(req.body);
  const data = await categoriesService.updateCategoryStatus(actor(res), id, input);
  res.json({ success: true, data });
});
