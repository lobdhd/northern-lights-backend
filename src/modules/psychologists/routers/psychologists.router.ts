import { Router } from "express";
import * as controller from "../controllers/psychologists.controller.js";

const psychologistsRouter = Router();
psychologistsRouter.get("/available", controller.requireAuthenticated, controller.available);
psychologistsRouter.get("/me", controller.requirePsychologist, controller.getMe);
psychologistsRouter.get("/me/workload", controller.requirePsychologist, controller.getMyWorkload);
psychologistsRouter.patch("/me", controller.requirePsychologist, controller.updateMe);
psychologistsRouter.patch("/me/availability", controller.requirePsychologist, controller.updateMyAvailability);
psychologistsRouter.get("/", controller.requirePsychologistsAdmin, controller.list);
psychologistsRouter.get("/:id", controller.requirePsychologistsAdmin, controller.getById);
psychologistsRouter.patch("/:id", controller.requirePsychologistsAdmin, controller.updateById);
psychologistsRouter.patch("/:id/availability", controller.requirePsychologistsAdmin, controller.updateAvailabilityById);

export { psychologistsRouter };
export default psychologistsRouter;
