import { createConnection } from "node:net";
import { MessagesError, sendAttachmentMessage, downloadChatAttachment, type MessageCredential } from "../../messages/services/messages.service.js";
import type { AttachmentInput } from "../schemas/attachments.schema.js";

export const MAX_FILE_SIZE = 5 * 1024 * 1024;
const formats = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "application/pdf": ".pdf" } as const;
type AllowedMime = keyof typeof formats;
function detectMime(buffer: Buffer): AllowedMime {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (buffer.length >= 4 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "image/jpeg";
  if (buffer.length >= 16 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP" && ["VP8 ", "VP8L", "VP8X"].includes(buffer.toString("ascii", 12, 16))) return "image/webp";
  if (buffer.length >= 8 && /^%PDF-\d\.\d/.test(buffer.toString("ascii", 0, 8))) return "application/pdf";
  throw new MessagesError(415, "UNSUPPORTED_FILE", "Допустимы JPEG, PNG, WebP и PDF");
}
function safeName(original: string, mime: AllowedMime): string {
  // Browser multipart filenames are often UTF-8, while Busboy defaults to Latin-1.
  if ([...original].every(char => char.codePointAt(0)! <= 255)) {
    const decoded = Buffer.from(original, "latin1").toString("utf8");
    if (!decoded.includes("\uFFFD")) original = decoded;
  }
  const basename = original.split(/[\\/]/).pop() ?? "file";
  const stem = basename.replace(/\.[^.]*$/, "").normalize("NFC").replace(/[^\p{L}\p{N} ._()-]/gu, "_").trim().replace(/^\.+|\.+$/g, "").slice(0, 100).trim();
  return `${stem || "file"}${formats[mime]}`;
}
function unavailable(): MessagesError { return new MessagesError(503, "SCANNER_UNAVAILABLE", "Проверка файлов временно недоступна"); }
// ClamAV INSTREAM: scanner must be private/trusted. Never mark files CLEAN on error.
async function scan(data: Buffer): Promise<void> {
  const host = process.env.CLAMD_HOST?.trim() || "127.0.0.1";
  const port = Number(process.env.CLAMD_PORT || "3310");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw unavailable();
  await new Promise<void>((resolve, reject) => {
    const socket = createConnection({ host, port });
    let settled = false;
    let response = "";
    const timer = setTimeout(() => finish(unavailable()), 15000);
    timer.unref();
    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error); else resolve();
    }
    socket.on("error", () => finish(unavailable()));
    socket.on("close", () => finish(unavailable()));
    socket.on("connect", () => {
      const frame = Buffer.alloc(4);
      frame.writeUInt32BE(data.length);
      socket.write("zINSTREAM\0");
      socket.write(frame);
      socket.write(data);
      socket.write(Buffer.alloc(4));
    });
    socket.on("data", chunk => {
      response += chunk.toString("utf8");
      if (response.length > 2048) { finish(unavailable()); return; }
      const end = response.indexOf("\0");
      if (end === -1) return;
      const result = response.slice(0, end).trim();
      if (result === "stream: OK") finish();
      else if (result.startsWith("stream: ") && result.endsWith(" FOUND")) finish(new MessagesError(422, "UNSAFE_FILE", "Файл не прошёл проверку безопасности"));
      else finish(unavailable());
    });
  });
}
export async function uploadAttachment(credential: MessageCredential, ticketId: string, input: AttachmentInput, file: { buffer: Buffer; originalname: string }) {
  if (!file.buffer.length || file.buffer.length > MAX_FILE_SIZE) throw new MessagesError(413, "INVALID_FILE_SIZE", "Размер файла должен быть от 1 байта до 5 МиБ");
  const mimeType = detectMime(file.buffer);
  const fileName = safeName(file.originalname, mimeType);
  await scan(file.buffer);
  return sendAttachmentMessage(credential, ticketId, input, { fileName, mimeType, data: new Uint8Array(file.buffer) });
}
export const downloadAttachment = downloadChatAttachment;
