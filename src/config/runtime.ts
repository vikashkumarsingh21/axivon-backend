export const AUTH_CONFIG = {
  BCRYPT_SALT_ROUNDS: 10,
  SESSION_DAYS: 30,
  SESSION_COOKIE_NAME: "axivon_session",
  PROD_COOKIE_DOMAIN: ".axivontech.in",
} as const;

export const RATE_LIMIT_CONFIG = {
  MAX_STORE_KEYS: 5000,
  CLEANUP_INTERVAL_MS: 600_000,
  STANDARD_WINDOW_MS: 15 * 60 * 1000,
  STANDARD_MAX_REQUESTS: 300,
  STRICT_AUTH_MAX_REQUESTS: 15,
} as const;

export const DB_CONFIG = {
  WAIT_UNTIL_TIMEOUT_MS: 24000,
} as const;

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export const CORS_CONFIG = {
  PROD_ORIGINS: ["https://axivontech.in", "https://www.axivontech.in"],
  LOCAL_ORIGINS: [
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "https://axivontech.in",
    "https://www.axivontech.in",
  ],
} as const;
