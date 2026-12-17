import "./register-paths";
import { createServer } from "http";
import { PrismaClient } from "@prisma/client";
import app from "./app";
import { registerPrismaClientFactory } from "./lib/db";
import { prisma } from "./prisma";
import { logStructured, sendErrorAlert } from "./lib/observability";

registerPrismaClientFactory(() => {
  const client = new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });
  return {
    client,
    close: () => client.$disconnect(),
  };
});

const PORT = parseInt(process.env.PORT || "5000", 10);

const server = createServer(app);

server.listen(PORT, () => {
  console.log(`🚀 Axivon Backend Server running on port ${PORT} [NODE_ENV=${process.env.NODE_ENV || "development"}]`);
  console.log(`🔗 Health probe available at http://localhost:${PORT}/health`);
});

// ─── Graceful Shutdown ────────────────────────────────────────────────────────
const handleShutdown = async (signal: string) => {
  console.log(`\n🛑 Received ${signal}. Initiating graceful shutdown...`);

  server.close(async (err) => {
    if (err) {
      console.error("Error closing HTTP server:", err);
      process.exit(1);
    }

    try {
      console.log("🔌 Disconnecting Prisma Client...");
      await prisma.$disconnect();
      console.log("✅ Prisma disconnected cleanly.");
      process.exit(0);
    } catch (prismaErr) {
      console.error("Error disconnecting Prisma during shutdown:", prismaErr);
      process.exit(1);
    }
  });

  // Force close after 10 seconds if hanging
  setTimeout(() => {
    console.error("⚠️ Forcefully terminating server after timeout");
    process.exit(1);
  }, 10000).unref();
};

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));

process.on("unhandledRejection", (reason: unknown) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  logStructured("error", "node.unhandled_rejection", { message });
  void sendErrorAlert({
    title: "Node Unhandled Rejection",
    errorName: reason instanceof Error ? reason.name : "UnhandledRejection",
    message,
  });
});

process.on("uncaughtException", (err: Error) => {
  logStructured("error", "node.uncaught_exception", {
    errorName: err.name,
    message: err.message,
  });
  void sendErrorAlert({
    title: "Node Uncaught Exception",
    errorName: err.name,
    message: err.message,
  });
});
