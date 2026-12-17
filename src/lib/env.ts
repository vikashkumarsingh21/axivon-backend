import { z } from "zod";
import dotenv from "dotenv";

dotenv.config();

const envSchema = z.object({
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  DIRECT_URL: z.string().optional(),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.string().default("5000"),
  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be at least 32 characters long"),
  FRONTEND_URL: z.string().default("https://axivontech.in"),
  COOKIE_DOMAIN: z.string().optional(),
  CRON_SECRET: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
});

const parsedEnv = envSchema.safeParse(process.env);

if (!parsedEnv.success) {
  console.warn("⚠️ Warning: Some environment variables may be missing:", parsedEnv.error.format());
}

export const env = parsedEnv.success
  ? parsedEnv.data
  : {
      DATABASE_URL: process.env.DATABASE_URL || "",
      DIRECT_URL: process.env.DIRECT_URL,
      NODE_ENV: (process.env.NODE_ENV as any) || "development",
      PORT: process.env.PORT || "5000",
      SESSION_SECRET:
        process.env.SESSION_SECRET ||
        (process.env.NODE_ENV === "production"
          ? ""
          : "development_session_secret_at_least_32_chars_long_placeholder"),
      FRONTEND_URL: process.env.FRONTEND_URL || "https://axivontech.in",
      COOKIE_DOMAIN: process.env.COOKIE_DOMAIN,
      CRON_SECRET: process.env.CRON_SECRET,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    };
