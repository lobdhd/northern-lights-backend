import { Router } from "express";
import { requireAccess } from "../../_shared/final-module-access.js";
import * as controller from "../controllers/audit.controller.js";

const auditRouter = Router();
auditRouter.get("/", requireAccess("ADMIN"), controller.list);
auditRouter.get("/:id", requireAccess("ADMIN"), controller.getById);
export { auditRouter };
export default auditRouter;
