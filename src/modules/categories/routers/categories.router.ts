import { Router } from "express";
import * as controller from "../controllers/categories.controller.js";

const categoriesRouter = Router();
categoriesRouter.get("/available", controller.available);
categoriesRouter.use(controller.requireCategoriesAdmin);
categoriesRouter.get("/", controller.list);
categoriesRouter.get("/:id", controller.getById);
categoriesRouter.post("/", controller.create);
categoriesRouter.patch("/:id/status", controller.updateStatus);
categoriesRouter.patch("/:id", controller.update);

export { categoriesRouter };
export default categoriesRouter;
