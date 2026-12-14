import "dotenv/config";
import express, { type ErrorRequestHandler } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";

// MARK: Routers
import  authRouter  from "./modules/auth/routers/auth.router.js";
import { specialtiesRouter } from "./modules/specialties/routers/specialties.router.js";
import { groupsRouter } from "./modules/groups/routers/groups.router.js";
import { usersRouter } from "./modules/users/routers/users.router.js";
import { studentsRouter } from "./modules/students/routers/students.router.js";
import { psychologistsRouter } from "./modules/psychologists/routers/psychologists.router.js";
import { categoriesRouter } from "./modules/categories/routers/categories.router.js";
import { ticketsRouter } from "./modules/tickets/routers/tickets.router.js";
import { anonymousRouter } from "./modules/anonymous/routers/anonymous.router.js";
import { messagesRouter } from "./modules/messages/routers/messages.router.js";
import { attachmentsRouter } from "./modules/attachments/routers/attachments.router.js";
import { appointmentsRouter } from "./modules/appointments/routers/appointments.router.js";
import { analyticsRouter } from "./modules/analytics/routers/analytics.router.js";
import { auditRouter } from "./modules/audit/routers/audit.router.js";

// MARK: App
const app = express();

export const allowedOrigins = new Set(
  (process.env.CORS_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
);

// MARK: Middlewares
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({
  origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)),
  credentials: true,
}));
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));
app.use(cookieParser());

// MARK: Health
app.get("/api/v1/health", (_req, res) => {
  res.status(200).json({
    success: true,
    status: "ok",
  });
});

// MARK: Routes
app.use("/api/v1/auth", authRouter);
app.use("/api/v1/specialties", specialtiesRouter);
app.use("/api/v1/groups", groupsRouter);
app.use("/api/v1/users", usersRouter);
app.use("/api/v1/students", studentsRouter);
app.use("/api/v1/psychologists", psychologistsRouter);
app.use("/api/v1/categories", categoriesRouter);
app.use("/api/v1/anonymous", anonymousRouter);
app.use("/api/v1/tickets", attachmentsRouter);
app.use("/api/v1/tickets", messagesRouter);
app.use("/api/v1/tickets", ticketsRouter);
app.use("/api/v1/appointments", appointmentsRouter);
app.use("/api/v1/analytics", analyticsRouter);
app.use("/api/v1/audit", auditRouter);

// MARK: Not Found
app.use((_req, res) => {
  res.status(404).json({
    success: false,
    error: {
      code: "NOT_FOUND",
      message: "Route not found",
    },
  });
});

// MARK: Error Handler
const errorHandler: ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  if (error?.type === "entity.parse.failed") {
    res.status(400).json({
      success: false,
      error: {
        code: "INVALID_BODY",
        message: "Invalid request body",
      },
    });
    return;
  }
  if (error?.type === "entity.too.large") {
    res.status(413).json({
      success: false,
      error: {
        code: "PAYLOAD_TOO_LARGE",
        message: "Request body is too large",
      },
    });
    return;
  }
  console.error("[HTTP] Unhandled request error");
  res.status(500).json({
    success: false,
    error: {
      code: "INTERNAL_SERVER_ERROR",
      message: "Internal server error",
    },
  });
};

app.use(errorHandler);

export default app;