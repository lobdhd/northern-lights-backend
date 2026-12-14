import { Router } from "express";
import type { RequestHandler } from "express";
import * as controller from "../controllers/anonymous.controller.js";

// MARK: Anonymous abuse protection (single process, temporary IP counters)
function rateLimit(max: number, windowMs: number): RequestHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  const maxBuckets = 20000;
  let nextSweep = 0;
  return (req, res, next) => {
    const now = Date.now();
    if (now >= nextSweep) {
      for (const [key, value] of buckets) if (value.resetAt <= now) buckets.delete(key);
      nextSweep = now + 60000;
    }
    const key = req.ip ?? req.socket.remoteAddress ?? "unknown";
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      if (!bucket && buckets.size >= maxBuckets) {
        res.set("Retry-After", "60");
        res.status(429).json({ success: false, error: { code: "RATE_LIMIT", message: "Слишком много запросов. Повторите позже" } });
        return;
      }
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    if (bucket.count >= max) {
      res.set("Retry-After", String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      res.status(429).json({ success: false, error: { code: "RATE_LIMIT", message: "Слишком много запросов. Повторите позже" } });
      return;
    }
    bucket.count++;
    next();
  };
}
const anonymousRouter = Router();
anonymousRouter.use((_req, res, next) => { res.set("Cache-Control", "no-store"); res.set("Referrer-Policy", "no-referrer"); next(); });
anonymousRouter.use(rateLimit(120, 60000));
anonymousRouter.get("/policy", controller.policy);
anonymousRouter.post("/tickets", rateLimit(10, 60 * 60000), controller.create);
anonymousRouter.post("/sessions", rateLimit(30, 15 * 60000), controller.recover);
anonymousRouter.delete("/sessions/current", controller.logout);
anonymousRouter.get("/tickets/:id/history", controller.history);
anonymousRouter.post("/tickets/:id/close", controller.close);
anonymousRouter.post("/tickets/:id/reopen", controller.reopen);
anonymousRouter.get("/tickets/:id", controller.getById);

export { anonymousRouter };
export default anonymousRouter;
