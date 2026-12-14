import { Router } from "express";
import * as controller from "../controllers/students.controller.js";

const studentsRouter = Router();
studentsRouter.get("/me", controller.requireStudent, controller.getMe);
studentsRouter.get("/", controller.requireStudentsAdmin, controller.list);
studentsRouter.get("/:id", controller.requireStudentsAdmin, controller.getById);
studentsRouter.patch("/:id/group", controller.requireStudentsAdmin, controller.transfer);
studentsRouter.patch("/:id/verification", controller.requireStudentsAdmin, controller.verify);

export { studentsRouter };
export default studentsRouter;
