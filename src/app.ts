import "./register-paths";
import express, { Express, Request, Response, NextFunction } from "express";
import cors, { CorsOptions } from "cors";
import helmet from "helmet";
import compression from "compression";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";

import { v1Router } from "./routes/v1";
import { standardApiLimiter } from "./middleware/rateLimit";
import { errorHandler } from "./middleware/error";

dotenv.config();

export const app: Express = express();

// ─── 0. Reverse Proxy Configuration ─────────────────────────────────────────
// Essential for Render.com reverse proxy to report accurate client IP addresses
app.set("trust proxy", 1);

// Enable ETag support for conditional caching (304 Not Modified)
app.set("etag", "strong");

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

// Allowed origins configuration
const allowedOrigins = [
  "http://localhost:3000",
  process.env.FRONTEND_URL,
  ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(",") : []),
]
  .filter(Boolean)
  .map((origin) => (origin as string).trim());

const corsOptions: CorsOptions = {
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g. native mobile apps, curl, server-to-server)
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin) || allowedOrigins.includes("*")) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked request from origin: ${origin}`));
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
  ],
};

app.use(cors(corsOptions));

// Safe payload size cap to prevent memory exhaustion DoS spikes
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true, limit: "2mb" }));
app.use(cookieParser());

// ─── 3. Cache-Control for Public Read-Only Endpoints ────────────────────────
app.use((req: Request, res: Response, next: NextFunction) => {
  const p = req.path;
  if (
    p === "/api/v1/mobile/config" ||
    p === "/api/v1/public/services" ||
    p === "/api/v1/openapi.json"
  ) {
    // Cache for 5 minutes, allow stale-while-revalidate for 1 hour
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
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

// Root welcome probe
app.get("/", (_req: Request, res: Response) => {
  res.status(200).json({
    service: "Axivon Technologies API Backend",
    version: "1.0.0",
    status: "online",
  });
});

// ─── 7. Global Error Handler ─────────────────────────────────────────────────
app.use(errorHandler);

export default app;
