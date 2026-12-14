import { z } from "zod";

const uuid = z.string().uuid();
export const uploadParamsSchema = z.object({ ticketId: uuid }).strict();
export const downloadParamsSchema = z.object({ ticketId: uuid, attachmentId: uuid }).strict();
export const uploadBodySchema = z.object({ clientMessageId: uuid, body: z.string().trim().max(8000).optional().transform(value => value || null) }).strict();
export type AttachmentInput = z.infer<typeof uploadBodySchema>;
