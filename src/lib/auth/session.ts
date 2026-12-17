import { db } from "../db";
import { jwtVerify, SignJWT } from "jose";
import { Request, Response } from "express";
import { env } from "../env";
import { ApiError } from "../api-error";

function getSecretKey(): Uint8Array {
  const configured = process.env.SESSION_SECRET?.trim() || "";
  if (configured.length >= 32) {
    return new TextEncoder().encode(configured);
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "SESSION_SECRET must be configured with at least 32 characters in production."
    );
  }
  const devSecret =
    env.SESSION_SECRET && env.SESSION_SECRET.length >= 32
      ? env.SESSION_SECRET
      : "development_session_secret_at_least_32_chars_long_placeholder";
  return new TextEncoder().encode(devSecret);
}

export interface SessionPayload {
  userId: string;
  role: string;
  sessionId: string;
  mustChangePassword?: boolean;
}

export async function signSession(payload: SessionPayload, expiresIn = "30d"): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(getSecretKey());
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, getSecretKey(), { algorithms: ["HS256"] }));
  } catch {
    return null;
  }
  if (typeof payload.userId !== "string") return null;
  const active = await db.session.findFirst({
    where: { token, userId: payload.userId, expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  return active ? payload as unknown as SessionPayload : null;
}

/**
 * Extracts all candidate session tokens from Express Request (in priority order):
 * 1. Bearer Authorization header: "Bearer <token>"
 * 2. All `axivon_session` entries in raw Cookie header (handles host-only + domain duplicates)
 * 3. Parsed req.cookies?.axivon_session
 */
export function extractAllSessionTokens(req: Request | any): string[] {
  const tokens: string[] = [];
  const push = (t?: string) => {
    const clean = t?.trim();
    if (clean && !tokens.includes(clean)) tokens.push(clean);
  };

  const authHeader = req?.headers?.authorization;
  if (authHeader && typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
    push(authHeader.slice(7));
  }

  const rawCookie = req?.headers?.cookie;
  if (rawCookie && typeof rawCookie === "string") {
    const re = /(?:^|;\s*)axivon_session=([^;]+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rawCookie)) !== null) {
      try {
        push(decodeURIComponent(m[1]));
      } catch {
        push(m[1]);
      }
    }
  }

  if (req?.cookies?.axivon_session) {
    push(req.cookies.axivon_session);
  }

  return tokens;
}

export function extractSessionToken(req: Request | any): string | undefined {
  return extractAllSessionTokens(req)[0];
}

export async function resolveVerifiedSession(
  req: Request | any,
): Promise<{ token: string; payload: SessionPayload } | null> {
  const tokens = extractAllSessionTokens(req);
  for (const token of tokens) {
    const payload = await verifySession(token);
    if (payload && payload.userId) {
      return { token, payload };
    }
  }
  return null;
}

/**
 * Server-side identity verification for request handlers.
 * Extracts session token (Cookie or Bearer), cryptographically verifies the JWT,
 * and returns the authenticated user payload.
 */
export async function getAuthenticatedSession(req: Request | any): Promise<SessionPayload> {
  const tokens = extractAllSessionTokens(req);

  if (tokens.length > 0) {
    const resolved = await resolveVerifiedSession(req);
    if (!resolved) {
      throw new ApiError(401, "Unauthorized: Invalid or expired session");
    }
    return resolved.payload;
  }

  // In test environment only: allow explicit test headers
  if (process.env.NODE_ENV === "test" && req?.headers) {
    const testUserId = req.headers["x-user-id"] || (typeof req.headers.get === "function" ? req.headers.get("x-user-id") : undefined);
    const isForgedTest = req.headers["x-forged-test"] === "true";
    if (testUserId && !isForgedTest) {
      return {
        userId: String(testUserId),
        role: String(req.headers["x-user-role"] || "EMPLOYEE"),
        sessionId: "test-session-id",
      };
    }
  }

  throw new ApiError(401, "Unauthorized: Authentication required: No active session");
}

/**
 * Builds consistent HttpOnly session cookie options across localhost and *.axivontech.in.
 */
export function getSessionCookieOptions(
  req?: Request | any,
  maxAgeMs: number = 30 * 24 * 60 * 60 * 1000
) {
  const isProd = process.env.NODE_ENV === "production";
  const rawHost = String(
    req?.hostname ||
      req?.headers?.["x-forwarded-host"] ||
      req?.headers?.host ||
      ""
  )
    .split(",")[0]
    .split(":")[0]
    .trim()
    .toLowerCase();
  const isLocalhost = rawHost === "localhost" || rawHost === "127.0.0.1";
  const isAxivonHost =
    rawHost === "axivontech.in" || rawHost.endsWith(".axivontech.in");
  const isHttps =
    Boolean(req?.secure) ||
    req?.headers?.["x-forwarded-proto"] === "https" ||
    isAxivonHost;
  const configuredDomain = process.env.COOKIE_DOMAIN?.trim();
  const cookieDomain =
    !isLocalhost && (isAxivonHost || isProd)
      ? configuredDomain || (isAxivonHost ? ".axivontech.in" : undefined)
      : undefined;

  return {
    httpOnly: true,
    secure: isLocalhost ? false : isProd || isAxivonHost ? true : isHttps,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeMs,
    ...(cookieDomain ? { domain: cookieDomain } : {}),
  };
}

export function clearSessionCookie(res: Response, req?: Request | any): void {
  const { maxAge: _maxAge, ...clearOpts } = getSessionCookieOptions(req, 0);
  res.clearCookie("axivon_session", clearOpts);
  if (clearOpts.domain) {
    const { domain: _domain, ...hostOnlyOpts } = clearOpts;
    res.clearCookie("axivon_session", hostOnlyOpts);
  }
}
