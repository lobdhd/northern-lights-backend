import { Router } from "express";
import * as controller from "../controllers/tickets.controller.js";

const ticketsRouter = Router();
ticketsRouter.use(controller.requireTicketAuth);
ticketsRouter.post("/", controller.create);
ticketsRouter.get("/mine", controller.mine);
ticketsRouter.get("/queue", controller.queue);
ticketsRouter.get("/assigned", controller.assigned);
ticketsRouter.get("/assignments/history", controller.assignments);
ticketsRouter.get("/admin", controller.adminList);
ticketsRouter.get("/admin/:id", controller.adminGet);
ticketsRouter.get("/:id/history", controller.statusHistory);
ticketsRouter.get("/:id/notes", controller.notes);
ticketsRouter.post("/:id/notes", controller.createNote);
ticketsRouter.post("/:id/claim", controller.claim);
ticketsRouter.post("/:id/release", controller.release);
ticketsRouter.post("/:id/resolve", controller.resolve);
ticketsRouter.post("/:id/close", controller.close);
ticketsRouter.post("/:id/reopen", controller.reopen);
ticketsRouter.patch("/:id/status", controller.updateStatus);
ticketsRouter.patch("/:id/priority", controller.updatePriority);
ticketsRouter.get("/:id", controller.getById);

export { ticketsRouter };
export default ticketsRouter;
