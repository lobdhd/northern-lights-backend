import type { Request, Response, RequestHandler, NextFunction } from "express";
import { ZodError } from "zod";
import { AuthError } from "../../auth/services/auth.service.js";
import { AnonymousError } from "../../anonymous/services/anonymous.service.js";
import { ticketParamsSchema, messageListSchema, sendMessageSchema, readMessagesSchema } from "../schemas/messages.schema.js";
import * as service from "../services/messages.service.js";

export function messageError(error: unknown) {
  if (error instanceof ZodError) return { status: 400, code: "VALIDATION_ERROR", message: "Некорректные входные данные" };
  if (error instanceof AuthError || error instanceof AnonymousError || error instanceof service.MessagesError) return { status: error.status, code: error.code, message: error.message };
  return { status: 500, code: "INTERNAL_ERROR", message: "Внутренняя ошибка сервера" };
}
function handler(fn: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, _next: NextFunction) => {
    try { await fn(req, res); } catch (error) { const { status, ...data } = messageError(error); res.status(status).json({ success: false, error: data }); }
  };
}
function credential(req: Request) { return service.credentialFromToken(req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1]); }
function id(req: Request) { return ticketParamsSchema.parse(req.params).ticketId; }
export const list = handler(async (req, res) => { res.json({ success: true, data: await service.listMessages(credential(req), id(req), messageListSchema.parse(req.query)) }); });
export const send = handler(async (req, res) => { const data = await service.sendMessage(credential(req), id(req), sendMessageSchema.parse(req.body)); res.status(data.duplicate ? 200 : 201).json({ success: true, data }); });
export const read = handler(async (req, res) => { res.json({ success: true, data: await service.markMessagesRead(credential(req), id(req), readMessagesSchema.parse(req.body)) }); });
