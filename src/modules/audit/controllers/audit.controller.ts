import { handler } from "../../_shared/final-module-access.js";
import { auditParamsSchema, auditQuerySchema } from "../schemas/audit.schema.js";
import * as service from "../services/audit.service.js";

export const list = handler((req, actor) => service.listAudit(actor, auditQuerySchema.parse(req.query)));
export const getById = handler((req, actor) => service.getAudit(actor, auditParamsSchema.parse(req.params).id));
