import { Router, type RequestHandler } from "express";
import { rateLimit } from "express-rate-limit";
import * as controller from "../controllers/auth.controller.js";

// MARK: Rate Limits
const rejection = { success: false, error: { code: "RATE_LIMITED", message: "Слишком много запросов. Попробуйте позже" } };
const sensitiveLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false, message: rejection });
const registrationLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: 10, standardHeaders: "draft-7", legacyHeaders: false, message: rejection });
const refreshLimit = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false, message: rejection });
const allowedOrigins = new Set((process.env.CORS_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173").split(",").map((v) => v.trim()).filter(Boolean));

// MARK: Origin and Cache Protection
const protect: RequestHandler = (req, res, next) => {
  res.set("Cache-Control", "no-store");
  if (["POST", "PATCH", "DELETE"].includes(req.method)) {
    const origin = req.get("origin");
    if ((origin && !allowedOrigins.has(origin)) || req.get("sec-fetch-site") === "cross-site") {
      res.status(403).json({ success: false, error: { code: "ORIGIN_DENIED", message: "Недопустимый источник запроса" } });
      return;
    }
  }
  next();
};
const router = Router();
router.use(protect);

// MARK: Public Routes
router.get("/registration-options", controller.registrationOptions);
router.post("/register", registrationLimit, controller.register);
router.post("/login", sensitiveLimit, controller.login);
router.post("/refresh", refreshLimit, controller.refresh);
router.post("/logout", refreshLimit, controller.logout);
router.post("/reset-password", sensitiveLimit, controller.resetPassword);
router.post("/mfa/setup", sensitiveLimit, controller.setupMfa);
router.post("/mfa/confirm", sensitiveLimit, controller.confirmMfa);

// MARK: Protected Routes
router.get("/me", controller.requireAuth, controller.me);
router.get("/sessions", controller.requireAuth, controller.listSessions);
router.delete("/sessions/:id", controller.requireAuth, controller.revokeSession);
router.post("/logout-all", controller.requireAuth, controller.logoutAll);
router.patch("/change-password", sensitiveLimit, controller.requireAuth, controller.changePassword);
export default router;
