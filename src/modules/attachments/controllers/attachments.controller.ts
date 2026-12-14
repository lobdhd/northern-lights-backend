import type { Request, Response, RequestHandler } from "express";
import multer from "multer";
import { messageError } from "../../messages/controllers/messages.controller.js";
import { credentialFromToken, getChatAccess, MessagesError } from "../../messages/services/messages.service.js";
import { downloadParamsSchema, uploadBodySchema, uploadParamsSchema } from "../schemas/attachments.schema.js";
import { downloadAttachment, MAX_FILE_SIZE, uploadAttachment } from "../services/attachments.service.js";

const parseUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_FILE_SIZE, files: 1, fields: 2, parts: 4, fieldSize: 32768, fieldNameSize: 80, headerPairs: 50 } }).single("file");
let activeUploads = 0;
const maxUploads = 4;
function credential(req: Request) { return credentialFromToken(req.get("authorization")?.match(/^Bearer\s+([^\s]+)$/i)?.[1]); }
function report(res: Response, error: unknown) {
  if (error instanceof multer.MulterError) {
    const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    res.status(status).json({ success: false, error: { code: error.code, message: "Некорректный размер или формат загрузки" } });
    return;
  }
  const { status, ...data } = messageError(error);
  res.status(status).json({ success: false, error: data });
}
export const upload: RequestHandler = async (req, res) => {
  let acquired = false;
  try {
    const auth = credential(req);
    const { ticketId } = uploadParamsSchema.parse(req.params);
    await getChatAccess(auth, ticketId);
    if (!req.is("multipart/form-data")) throw new MessagesError(415, "MULTIPART_REQUIRED", "Используйте multipart/form-data");
    if (activeUploads >= maxUploads) throw new MessagesError(429, "UPLOAD_BUSY", "Повторите загрузку позже");
    activeUploads++; acquired = true;
    await new Promise<void>((resolve, reject) => {
      parseUpload(req, res, error => error ? reject(error instanceof multer.MulterError ? error : new MessagesError(400, "INVALID_MULTIPART", "Некорректная загрузка")) : resolve());
    });
    const input = uploadBodySchema.parse(req.body);
    if (!req.file) throw new MessagesError(400, "FILE_REQUIRED", "Выберите файл");
    const result = await uploadAttachment(auth, ticketId, input, req.file);
    res.status(result.duplicate ? 200 : 201).json({ success: true, data: result });
  } catch (error) { if (!res.headersSent && !res.destroyed) report(res, error); }
  finally { if (acquired) activeUploads--; }
};
export const download: RequestHandler = async (req, res) => {
  try {
    const { ticketId, attachmentId } = downloadParamsSchema.parse(req.params);
    const file = await downloadAttachment(credential(req), ticketId, attachmentId);
    res.attachment(file.fileName);
    res.set("Content-Type", file.mimeType);
    res.set("X-Content-Type-Options", "nosniff");
    res.set("Content-Security-Policy", "sandbox; default-src 'none'");
    res.send(Buffer.from(file.data));
  } catch (error) { if (!res.headersSent && !res.destroyed) report(res, error); }
};
