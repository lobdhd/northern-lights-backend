import { handler } from "../../_shared/final-module-access.js";
import { adminAnalyticsSchema, personalAnalyticsSchema } from "../schemas/analytics.schema.js";
import * as service from "../services/analytics.service.js";

export const mine = handler((req, actor) => { personalAnalyticsSchema.parse(req.query); return service.getMine(actor); });
export const psychologist = handler((req, actor) => { personalAnalyticsSchema.parse(req.query); return service.getPsychologistAnalytics(actor); });
export const admin = handler((req, actor) => service.getAdminAnalytics(actor, adminAnalyticsSchema.parse(req.query)));
