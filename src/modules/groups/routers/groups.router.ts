import { Router } from "express";
import * as controller from "../controllers/groups.controller.js";

const groupsRouter = Router();
groupsRouter.use(controller.requireGroupsAdmin);
groupsRouter.get("/", controller.list);
groupsRouter.get("/:id", controller.getById);
groupsRouter.post("/", controller.create);
groupsRouter.patch("/:id/status", controller.updateStatus);
groupsRouter.patch("/:id", controller.update);

export { groupsRouter };
export default groupsRouter;
