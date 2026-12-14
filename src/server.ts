import "dotenv/config";
import { createServer } from "node:http";
import app from "./app.js";

// MARK: Configuration
const PORT = Number(process.env.PORT ?? "4001");
const HOST = process.env.HOST ?? "127.0.0.1";
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535");
}

// MARK: HTTP Server
const server = createServer(app);
server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(`[Server] ${error.code ?? "STARTUP_ERROR"}`);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`[Northern Lights] Server listening on http://${HOST}:${PORT}`);
});

// MARK: Graceful Shutdown
let isShuttingDown = false;
function shutdown(signal: NodeJS.Signals): void {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`[Server] Received ${signal}. Shutting down...`);
  const timeout = setTimeout(() => {
    console.error("[Server] Shutdown timed out");
    process.exit(1);
  }, 10_000);
  timeout.unref();
  server.close((error) => {
    clearTimeout(timeout);
    if (error) {
      console.error("[Server] Shutdown failed");
      process.exit(1);
    }
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
