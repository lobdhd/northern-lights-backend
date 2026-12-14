import type { NextFunction, Request, Response, RequestHandler } from "express";
import { ZodError } from "zod";
import { AuthError, authenticate } from "../../auth/services/auth.service.js";
import { ticketParamsSchema, createTicketSchema, listTicketsSchema, listHistorySchema, updateTicketStatusSchema, updateTicketPrioritySchema, createTicketNoteSchema, emptyBodySchema, paginationSchema } from "../schemas/tickets.schema.js";
import * as service from "../services/tickets.service.js";

// MARK: HTTP and authentication
function handleError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof ZodError) {
    res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "Некорректные входные данные", details: error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })) } });
    return;
  }
  if (error instanceof AuthError || error instanceof service.TicketsError) {
    res.status(error.status).json({ success: false, error: { code: error.code, message: error.message } });
    return;
  }
  next(error);
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => { try { await fn(req, res); } catch (error) { handleError(error, res, next); } };
}
function actor(res: Response): service.TicketActor {
  const value: unknown = res.locals.ticketActor;
  if (typeof value !== "object" || value === null || !("userId" in value) || !("sessionId" in value) || typeof value.userId !== "string" || typeof value.sessionId !== "string") throw new service.TicketsError(401, "UNAUTHORIZED", "Требуется авторизация");
  return { userId: value.userId, sessionId: value.sessionId };
}
export const requireTicketAuth: RequestHandler = async (req, res, next) => {
  res.set("Cache-Control", "no-store");
  try {
    const token = req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
    if (!token) throw new AuthError(401, "UNAUTHORIZED", "Требуется авторизация");
    const { user, sessionId } = await authenticate(token);
    res.locals.ticketActor = { userId: user.id, sessionId };
    next();
  } catch (error) { handleError(error, res, next); }
};
function id(req: Request): string { return ticketParamsSchema.parse(req.params).id; }
function actionId(req: Request): string { emptyBodySchema.parse(req.body === undefined ? {} : req.body); return id(req); }
function ok(res: Response, data: unknown, status = 200): void { res.status(status).json({ success: true, data }); }

// MARK: Controllers
export const create = handler(async (req, res) => { ok(res, await service.createTicket(actor(res), createTicketSchema.parse(req.body)), 201); });
export const mine = handler(async (req, res) => { ok(res, await service.listOwn(actor(res), listTicketsSchema.parse(req.query))); });
export const queue = handler(async (req, res) => { ok(res, await service.listQueue(actor(res), listTicketsSchema.parse(req.query))); });
export const assigned = handler(async (req, res) => { ok(res, await service.listAssigned(actor(res), listTicketsSchema.parse(req.query))); });
export const assignments = handler(async (req, res) => { ok(res, await service.listAssignmentHistory(actor(res), listHistorySchema.parse(req.query))); });
export const adminList = handler(async (req, res) => { ok(res, await service.listAdmin(actor(res), listTicketsSchema.parse(req.query))); });
export const adminGet = handler(async (req, res) => { ok(res, await service.getAdmin(actor(res), id(req))); });
export const getById = handler(async (req, res) => { ok(res, await service.getTicket(actor(res), id(req))); });
export const statusHistory = handler(async (req, res) => { ok(res, await service.listStatusHistory(actor(res), id(req), paginationSchema.parse(req.query))); });
export const claim = handler(async (req, res) => { ok(res, await service.claimTicket(actor(res), actionId(req))); });
export const release = handler(async (req, res) => { ok(res, await service.releaseTicket(actor(res), actionId(req))); });
export const updateStatus = handler(async (req, res) => { ok(res, await service.updateTicketStatus(actor(res), id(req), updateTicketStatusSchema.parse(req.body))); });
export const resolve = handler(async (req, res) => { ok(res, await service.resolveTicket(actor(res), actionId(req))); });
export const close = handler(async (req, res) => { ok(res, await service.closeTicket(actor(res), actionId(req))); });
export const reopen = handler(async (req, res) => { ok(res, await service.reopenTicket(actor(res), actionId(req))); });
export const updatePriority = handler(async (req, res) => { ok(res, await service.updateTicketPriority(actor(res), id(req), updateTicketPrioritySchema.parse(req.body))); });
export const notes = handler(async (req, res) => { ok(res, await service.listNotes(actor(res), id(req), paginationSchema.parse(req.query))); });
export const createNote = handler(async (req, res) => { ok(res, await service.createNote(actor(res), id(req), createTicketNoteSchema.parse(req.body)), 201); });
