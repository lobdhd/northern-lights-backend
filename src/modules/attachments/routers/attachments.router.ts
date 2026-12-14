import { Router } from "express";
import * as controller from "../controllers/attachments.controller.js";

const attachmentsRouter = Router();
attachmentsRouter.use("/:ticketId/attachments", (_req, res, next) => { res.set("Cache-Control", "no-store"); res.set("Referrer-Policy", "no-referrer"); next(); });
attachmentsRouter.post("/:ticketId/attachments", controller.upload);
attachmentsRouter.get("/:ticketId/attachments/:attachmentId", controller.download);
export { attachmentsRouter };
export default attachmentsRouter;
