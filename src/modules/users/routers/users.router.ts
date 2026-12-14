import { Router } from "express";
import * as controller from "../controllers/users.controller.js";

const usersRouter = Router();
usersRouter.use(controller.requireUsersAdmin);
usersRouter.get("/", controller.list);
usersRouter.get("/:id", controller.getById);
usersRouter.post("/", controller.create);
usersRouter.patch("/:id/status", controller.updateStatus);
usersRouter.post("/:id/revoke-sessions", controller.revokeSessions);
usersRouter.post("/:id/password-reset", controller.issuePasswordReset);
usersRouter.patch("/:id", controller.update);

export { usersRouter };
export default usersRouter;
