import { Router } from "express";
import { requireAccess } from "../../_shared/final-module-access.js";
import * as controller from "../controllers/analytics.controller.js";

const analyticsRouter = Router();
analyticsRouter.get("/me", requireAccess(), controller.mine);
analyticsRouter.get("/psychologist", requireAccess("PSYCHOLOGIST"), controller.psychologist);
analyticsRouter.get("/admin", requireAccess("ADMIN"), controller.admin);
export { analyticsRouter };
export default analyticsRouter;
