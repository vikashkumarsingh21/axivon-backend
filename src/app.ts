import express, { Express, Request, Response, NextFunction } from "express";
import cors, { CorsOptions, CorsOptionsDelegate } from "cors";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";

import { v1Router } from "./routes/v1";
import { standardApiLimiter } from "./middleware/rateLimit";
import { errorHandler } from "./middleware/error";
import { requestLoggerMiddleware } from "./lib/observability";
import { db } from "./lib/db";

dotenv.config();

export const app: Express = express();

// ─── 0. Reverse Proxy Configuration ─────────────────────────────────────────
// Essential for Render.com reverse proxy to report accurate client IP addresses
app.set("trust proxy", 1);

// Enable ETag support for conditional caching (304 Not Modified)
app.set("etag", "strong");

// Structured request ID & latency logging
app.use(requestLoggerMiddleware);

// ─── 1. HTTP Compression (Gzip / Deflate) ───────────────────────────────────
// Shrinks JSON responses by 60–80% for low-latency 4G/5G mobile connections
app.use(
  compression({
    threshold: 1024, // Only compress responses > 1KB
    filter: (req: Request, res: Response) => {
      if (req.headers["x-no-compression"]) {
        return false;
      }
      return compression.filter(req, res);
    },
  })
);

// ─── 2. Security & Core Middleware ──────────────────────────────────────────
app.use(
  helmet({
    contentSecurityPolicy: false, // API backend serves JSON
    crossOriginEmbedderPolicy: false,
  })
);

// Allowed origins configuration (strictly restricted in production vs local dev)
function getAllowedOrigins(isLocalRequest = false): string[] {
  const isProd = process.env.NODE_ENV === "production" && !isLocalRequest;
  const baseOrigins = isProd
    ? ["https://axivontech.in", "https://www.axivontech.in"]
    : [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "https://axivontech.in",
        "https://www.axivontech.in",
      ];

  const envOrigins = [
    process.env.FRONTEND_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : []),
    ...(process.env.CORS_ORIGINS ? process.env.CORS_ORIGINS.split(",") : []),
  ]
    .filter(Boolean)
    .map((origin) => (origin as string).trim().replace(/\/+$/, ""))
    .filter((origin) => {
      if (!origin || origin === "*") return false;
      if (isProd) {
        return origin.startsWith("https://") && !origin.includes("localhost");
      }
      return true;
    });

  return Array.from(new Set([...baseOrigins, ...envOrigins]));
}

const corsOptionsDelegate: CorsOptionsDelegate<Request> = (req, callback) => {
  const reqHost = (req.get("host") || "").split(":")[0].toLowerCase();
  const isLocalRequest = reqHost === "localhost" || reqHost === "127.0.0.1";
  const allowedOrigins = getAllowedOrigins(isLocalRequest);

  const corsOptions: CorsOptions = {
    origin: (origin, originCallback) => {
      // Allow requests with no origin (e.g. native mobile apps, curl, server-to-server)
      if (!origin) return originCallback(null, true);
      const normalizedOrigin = origin.trim().replace(/\/+$/, "");
      if (allowedOrigins.includes(normalizedOrigin)) {
        return originCallback(null, true);
      }
      return originCallback(Object.assign(new Error("Request origin is not allowed."), {
        statusCode: 403,
        code: "CORS_ORIGIN_DENIED",
      }));
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "Accept",
      "Origin",
      "x-csrf-token",
      ...(process.env.NODE_ENV === "test" ? ["x-user-id", "x-user-role", "x-test-mode"] : []),
      "x-axivon-app",
      "x-axivon-app-version",
      "x-client-type",
      "x-installation-id",
      "x-vault-category",
      "x-file-name",
      "x-entity-id",
      "x-cron-secret",
    ],
    exposedHeaders: [
      "Content-Length",
      "X-RateLimit-Limit",
      "X-RateLimit-Remaining",
      "X-RateLimit-Reset",
      "RateLimit-Limit",
      "RateLimit-Remaining",
      "RateLimit-Reset",
      "Retry-After",
    ],
    optionsSuccessStatus: 204,
  };

  callback(null, corsOptions);
};

app.use(cors(corsOptionsDelegate));
app.options("*", cors(corsOptionsDelegate));

// Safe payload size cap to prevent memory exhaustion DoS spikes (preserve rawBody for webhook HMAC verification)
app.use(
  express.json({
    limit: "2mb",
    verify: (req: Request, _res: Response, buf: Buffer) => {
      if (buf && buf.length > 0) {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      }
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(cookieParser());

// ─── 3. Security & Cache-Control Headers ────────────────────────────────────
app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader("X-Content-Type-Options", "nosniff");

  const p = req.path;
  if (
    (req.method === "GET" || req.method === "HEAD") &&
    (p === "/api/v1/mobile/config" || p === "/api/v1/openapi.json")
  ) {
    res.setHeader("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=600");
  } else if (req.method === "GET" && p === "/api/v1/app/version") {
    res.setHeader("Cache-Control", "public, max-age=60, s-maxage=120, stale-while-revalidate=300");
  } else if (p.startsWith("/api/v1/")) {
    // Publicly reachable routes may return private data through links or lookup parameters.
    res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate, proxy-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
  }
  next();
});

// ─── 4. Rate Limiting Pipeline ──────────────────────────────────────────────
// Apply standard limiter across all /api/v1/* routes
app.use("/api/v1", standardApiLimiter);

// ─── 5. API Routes ──────────────────────────────────────────────────────────
app.use("/api/v1", v1Router);

// ─── 6. Health & System Probes ──────────────────────────────────────────────
app.get("/health", (_req: Request, res: Response) => {
  res.status(200).json({
    status: "ok",
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    service: "axivon-backend",
  });
});

app.get("/health/ready", async (_req: Request, res: Response) => {
  try {
    await db.user.findFirst({ select: { id: true } });
    res.status(200).json({
      status: "ready",
      db: "ok",
      timestamp: new Date().toISOString(),
      service: "axivon-backend",
    });
  } catch {
    res.status(503).json({
      status: "degraded",
      db: "unavailable",
      timestamp: new Date().toISOString(),
      service: "axivon-backend",
    });
  }
});

// Root welcome probe
app.get("/", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "Axivon Technologies API Backend",
    version: "1.0.0",
    status: "online",
  });
});

// ─── 7. Structured 404 & Global Error Handler ──────────────────────────────
app.use((req: Request, res: Response) => {
  res.status(404).json({
    ok: false,
    success: false,
    code: "NOT_FOUND",
    message: `Route not found: ${req.method} ${req.path}`,
    error: `Route not found: ${req.method} ${req.path}`,
  });
});

app.use(errorHandler);

export default app;
