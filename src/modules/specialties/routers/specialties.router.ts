import { Router } from "express";
import * as controller from "../controllers/specialties.controller.js";

const specialtiesRouter = Router();
specialtiesRouter.use(controller.requireSpecialtiesAdmin);
specialtiesRouter.get("/", controller.list);
specialtiesRouter.get("/:id", controller.getById);
specialtiesRouter.post("/", controller.create);
specialtiesRouter.patch("/:id/status", controller.updateStatus);
specialtiesRouter.patch("/:id", controller.update);

export { specialtiesRouter };
export default specialtiesRouter;
