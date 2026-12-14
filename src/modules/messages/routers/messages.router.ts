import { Router } from "express";
import * as controller from "../controllers/messages.controller.js";
const messagesRouter = Router();
messagesRouter.use((_req, res, next) => { res.set("Cache-Control", "no-store"); res.set("Referrer-Policy", "no-referrer"); next(); });
messagesRouter.get("/:ticketId/messages", controller.list);
messagesRouter.post("/:ticketId/messages", controller.send);
messagesRouter.post("/:ticketId/messages/read", controller.read);
export { messagesRouter };
export default messagesRouter;
