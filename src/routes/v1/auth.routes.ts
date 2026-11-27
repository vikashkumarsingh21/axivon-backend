import { Router, Request, Response } from "express";
import { z } from "zod";
import crypto from "crypto";
import { db } from "../../lib/db";
import { verifyPassword, hashPassword, validatePasswordStrength } from "../../lib/auth/password";
import { signSession, verifySession, extractSessionToken, getAuthenticatedSession } from "../../lib/auth/session";
import { ROLE_HIERARCHY, normalizeRole, resolveRoleDashboardUrl } from "../../lib/auth/roles";
import { ApiError, handleApiError } from "../../lib/api-error";
import { isRateLimited, RATE_LIMIT_PRESETS } from "../../lib/rate-limit";
import { strictAuthLimiter } from "../../middleware/rateLimit";
import { verifyFormProtection } from "../../lib/captcha/verify-request";
import { sendTransactionalEmail } from "../../lib/email/service";
import {
  verifyEmailChange,
  hashVerificationToken,
  verifyEmailChangeSchema,
} from "../../lib/services/profile-settings.service";

export const authRouter = Router();

// Helper for session cookie options
function getSessionCookieOptions(req: Request, maxAgeMs: number = 30 * 24 * 60 * 60 * 1000) {
  const isProd = process.env.NODE_ENV === "production";
  const isHttps = req.secure || req.headers["x-forwarded-proto"] === "https";
  const cookieDomain = isProd ? process.env.COOKIE_DOMAIN : undefined;

  return {
    httpOnly: true,
    secure: isProd ? true : isHttps,
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeMs,
    domain: cookieDomain,
  };
}

function clearSessionCookie(res: Response) {
  const isProd = process.env.NODE_ENV === "production";
  const cookieDomain = isProd ? process.env.COOKIE_DOMAIN : undefined;
  res.clearCookie("axivon_session", {
    path: "/",
    domain: cookieDomain,
  });
}

// ─── 1. POST /api/v1/auth/login ─────────────────────────────────────────────
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1, "Password is required"),
});

authRouter.post("/login", strictAuthLimiter, async (req: Request, res: Response) => {
  try {
    const rawIp = req.headers["x-forwarded-for"] || req.ip || "unknown-ip";
    const ip = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "unknown-ip";

    const isTestBypass =
      process.env.NODE_ENV !== "production" &&
      (process.env.TEST_MODE === "true" || req.headers["x-test-mode"] === "true");

    const rateLimitKey = `auth_login:${ip}`;
    const rateCheck = !isTestBypass
      ? isRateLimited(rateLimitKey, RATE_LIMIT_PRESETS.AUTH_LOGIN)
      : { limited: false, resetMs: 0 };

    if (rateCheck.limited) {
      const retryAfterSec = Math.ceil(rateCheck.resetMs / 1000);
      res.setHeader("Retry-After", String(retryAfterSec));
      res.status(429).json({
        success: false,
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Too many login attempts. Please try again later.",
        },
        message: "Too many login attempts. Please try again later.",
        retryAfter: retryAfterSec,
      });
      return;
    }

    const body = req.body || {};

    const protectionResult = await verifyFormProtection(req, body, {
      action: "auth_login",
      requirePolicyAcknowledgement: false,
      requireCaptcha: false,
    });

    if (!protectionResult.success) {
      res.status(protectionResult.statusCode || 400).json(protectionResult.errorPayload);
      return;
    }

    const { email, password } = loginSchema.parse(body);

    const user = await db.user.findUnique({
      where: { email: email.toLowerCase().trim() },
      include: {
        userRoles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!user) {
      throw new ApiError(401, "Invalid email or password");
    }

    const isPasswordValid = await verifyPassword(password, user.passwordHash);
    if (!isPasswordValid) {
      throw new ApiError(401, "Invalid email or password");
    }

    if (user.status === "SUSPENDED" || user.status === "INACTIVE") {
      throw new ApiError(
        403,
        `Account is ${user.status}. Your account is suspended or inactive. Please contact AXIVON administration (admin@axivontech.in).`
      );
    }

    if (user.status === "PENDING_ACTIVATION") {
      throw new ApiError(
        403,
        "Account is PENDING_ACTIVATION. Your account is pending activation. Please complete your account activation using the activation link sent to your email or contact support."
      );
    }

    if (user.status !== "ACTIVE") {
      throw new ApiError(403, `Account status is ${user.status}. Please contact support.`);
    }

    const mustChangePassword = !!user.mustChangePassword;

    const userRoleNames = user.userRoles.map((ur) => normalizeRole(ur.role.name));
    const role = ROLE_HIERARCHY.find((r) => userRoleNames.includes(r)) || userRoleNames[0] || "EMPLOYEE";

    const sessionDays = 30;
    const sessionDurationMs = sessionDays * 24 * 60 * 60 * 1000;
    const sessionId = crypto.randomUUID();

    const sessionToken = await signSession(
      {
        userId: user.id,
        role,
        sessionId,
        mustChangePassword,
      },
      `${sessionDays}d`
    );

    await db.session.create({
      data: {
        userId: user.id,
        token: sessionToken,
        expiresAt: new Date(Date.now() + sessionDurationMs),
      },
    });

    await db.auditLog.create({
      data: {
        userId: user.id,
        action: "user.login",
        resource: "Auth",
        ipAddress: ip,
        userAgent: String(req.headers["user-agent"] || ""),
        details: {
          mustChangePassword,
          role,
        },
      },
    });

    // Set HttpOnly Cookie
    res.cookie("axivon_session", sessionToken, getSessionCookieOptions(req, sessionDurationMs));

    // Mobile detection: header X-Client-Type: mobile, body clientType: mobile, or X-Axivon-App
    const isMobileClient =
      req.headers["x-client-type"] === "mobile" ||
      body.clientType === "mobile" ||
      req.headers["x-axivon-app"] === "1";

    let rawRefreshToken: string | undefined;

    if (isMobileClient) {
      rawRefreshToken = `art_${crypto.randomBytes(32).toString("hex")}`;
      const tokenHash = crypto.createHash("sha256").update(rawRefreshToken).digest("hex");
      const refreshDays = 60;
      const refreshTokenExpiryDate = new Date(Date.now() + refreshDays * 24 * 60 * 60 * 1000);
      const deviceInfo = typeof body.deviceInfo === "string"
        ? body.deviceInfo.slice(0, 255)
        : String(req.headers["user-agent"] || "Android Kotlin Client").slice(0, 255);

      await db.refreshToken.create({
        data: {
          userId: user.id,
          tokenHash,
          deviceInfo,
          expiresAt: refreshTokenExpiryDate,
        },
      });
    }

    // Return response with token for Bearer/Mobile clients
    res.status(200).json({
      success: true,
      ok: true,
      token: sessionToken,
      accessToken: sessionToken,
      ...(isMobileClient && rawRefreshToken
        ? {
            refreshToken: rawRefreshToken,
            expiresIn: Math.floor(sessionDurationMs / 1000),
            tokenType: "Bearer",
          }
        : {}),
      mustChangePassword,
      redirectUrl: mustChangePassword ? "/auth/change-password" : undefined,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role,
        status: user.status,
        mustChangePassword,
      },
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 2. POST & GET /api/v1/auth/logout ──────────────────────────────────────
const handleLogout = async (req: Request, res: Response) => {
  try {
    const token = extractSessionToken(req);

    if (token) {
      const payload = await verifySession(token);
      if (payload) {
        await db.session.deleteMany({
          where: { token },
        });

        await db.auditLog.create({
          data: {
            userId: payload.userId,
            action: "employee.logout",
            resource: "Auth",
            ipAddress: String(req.headers["x-forwarded-for"] || req.ip || "unknown"),
            userAgent: String(req.headers["user-agent"] || ""),
          },
        });
      }
    }

    const userAgent = String(req.headers["user-agent"] || "");
    const referer = String(req.headers["referer"] || "");
    const isAppClient =
      req.headers["x-axivon-app"] === "1" ||
      userAgent.includes("AxivonApp") ||
      referer.includes("/app");

    const targetLoginUrl = isAppClient ? "/app/login?logged_out=1" : "/login?logged_out=1";
    const acceptsHtml = req.headers["accept"]?.includes("text/html");
    const isFormSubmit = req.headers["content-type"]?.includes("application/x-www-form-urlencoded");

    clearSessionCookie(res);

    if (acceptsHtml || isFormSubmit) {
      res.redirect(303, targetLoginUrl);
    } else {
      res.status(200).json({ message: "Logged out successfully", redirectTo: targetLoginUrl });
    }
  } catch (error) {
    clearSessionCookie(res);
    res.status(200).json({ message: "Logged out", redirectTo: "/login?logged_out=1" });
  }
};

authRouter.post("/logout", handleLogout);
authRouter.get("/logout", handleLogout);

// ─── 2b. POST /api/v1/auth/refresh (Mobile OkHttp Authenticator) ────────────
const refreshSchema = z.object({
  refreshToken: z.string().min(1, "Refresh token is required"),
  deviceInfo: z.string().optional(),
});

authRouter.post("/refresh", strictAuthLimiter, async (req: Request, res: Response) => {
  try {
    const { refreshToken: rawToken, deviceInfo } = refreshSchema.parse(req.body || {});
    const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");

    const storedToken = await db.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            userRoles: {
              include: {
                role: true,
              },
            },
          },
        },
      },
    });

    if (!storedToken || storedToken.revokedAt || storedToken.expiresAt < new Date()) {
      throw new ApiError(401, "Invalid or expired refresh token", undefined, "INVALID_REFRESH_TOKEN");
    }

    const user = storedToken.user;
    if (user.status !== "ACTIVE") {
      throw new ApiError(403, "Account is inactive or suspended", undefined, "ACCOUNT_INACTIVE");
    }

    // Rotate refresh token (revoke previous, issue fresh)
    await db.refreshToken.update({
      where: { id: storedToken.id },
      data: { revokedAt: new Date() },
    });

    const newRawRefreshToken = `art_${crypto.randomBytes(32).toString("hex")}`;
    const newTokenHash = crypto.createHash("sha256").update(newRawRefreshToken).digest("hex");
    const refreshDays = 60;
    const newExpiresAt = new Date(Date.now() + refreshDays * 24 * 60 * 60 * 1000);

    await db.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash: newTokenHash,
        deviceInfo: deviceInfo || storedToken.deviceInfo,
        expiresAt: newExpiresAt,
      },
    });

    const userRoleNames = user.userRoles.map((ur) => normalizeRole(ur.role.name));
    const role = ROLE_HIERARCHY.find((r) => userRoleNames.includes(r)) || userRoleNames[0] || "EMPLOYEE";
    const sessionDays = 30;
    const sessionDurationMs = sessionDays * 24 * 60 * 60 * 1000;
    const sessionId = crypto.randomUUID();

    const sessionToken = await signSession(
      {
        userId: user.id,
        role,
        sessionId,
        mustChangePassword: user.mustChangePassword,
      },
      `${sessionDays}d`
    );

    await db.session.create({
      data: {
        userId: user.id,
        token: sessionToken,
        expiresAt: new Date(Date.now() + sessionDurationMs),
      },
    });

    res.status(200).json({
      success: true,
      ok: true,
      token: sessionToken,
      accessToken: sessionToken,
      refreshToken: newRawRefreshToken,
      expiresIn: Math.floor(sessionDurationMs / 1000),
      tokenType: "Bearer",
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role,
        status: user.status,
      },
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 2c. POST /api/v1/auth/logout-device (Mobile Logout & Device Revoke) ─────
authRouter.post("/logout-device", async (req: Request, res: Response) => {
  try {
    const { refreshToken: rawToken, deviceToken } = req.body || {};
    let resolvedUserId: string | undefined;

    // 1. Revoke refresh token if provided
    if (rawToken && typeof rawToken === "string") {
      const tokenHash = crypto.createHash("sha256").update(rawToken).digest("hex");
      const found = await db.refreshToken.findUnique({
        where: { tokenHash },
        select: { id: true, userId: true },
      });
      if (found) {
        resolvedUserId = found.userId;
        await db.refreshToken.update({
          where: { id: found.id },
          data: { revokedAt: new Date() },
        });
      }
    }

    // 2. Deactivate FCM device token if provided
    if (deviceToken && typeof deviceToken === "string") {
      await db.deviceToken.updateMany({
        where: { token: deviceToken },
        data: { isActive: false },
      });
    }

    // 3. Fallback to auth token session revocation if authenticated
    const token = extractSessionToken(req);
    if (token) {
      const payload = await verifySession(token);
      if (payload) {
        resolvedUserId = resolvedUserId || payload.userId;
        await db.session.deleteMany({
          where: { token },
        });
      }
    }

    clearSessionCookie(res);

    if (resolvedUserId) {
      await db.auditLog.create({
        data: {
          userId: resolvedUserId,
          action: "mobile.device.logout",
          resource: "Auth",
          details: { deviceTokenProvided: !!deviceToken, refreshTokenProvided: !!rawToken },
        },
      });
    }

    res.status(200).json({
      success: true,
      ok: true,
      message: "Device logged out and credentials revoked successfully.",
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 3. GET /api/v1/auth/session ────────────────────────────────────────────
authRouter.get("/session", async (req: Request, res: Response) => {
  try {
    const token = extractSessionToken(req);

    if (!token) {
      res.status(401).json({ authenticated: false });
      return;
    }

    const payload = await verifySession(token);
    if (!payload || !payload.userId) {
      clearSessionCookie(res);
      res.status(401).json({ authenticated: false, error: "Session expired or invalid" });
      return;
    }

    const user = await db.user.findUnique({
      where: { id: payload.userId },
      include: {
        userRoles: {
          include: {
            role: true,
          },
        },
      },
    });

    if (!user) {
      clearSessionCookie(res);
      res.status(401).json({ authenticated: false, error: "User not found" });
      return;
    }

    if (user.status !== "ACTIVE") {
      clearSessionCookie(res);
      res.status(403).json({
        authenticated: false,
        error: "Account inactive or suspended",
        accountStatus: user.status,
      });
      return;
    }

    const userRoleNames = user.userRoles.map((ur) => normalizeRole(ur.role.name));
    const role =
      ROLE_HIERARCHY.find((r) => userRoleNames.includes(r)) ||
      userRoleNames[0] ||
      normalizeRole(payload.role) ||
      "EMPLOYEE";

    const mustChangePassword = !!user.mustChangePassword;
    const dashboardUrl = mustChangePassword
      ? "/auth/change-password"
      : resolveRoleDashboardUrl(role);

    // Rolling session check (renew if < 7 days remaining)
    const exp = (payload as any).exp || 0;
    const nowSec = Math.floor(Date.now() / 1000);
    const sevenDaysSec = 7 * 24 * 60 * 60;

    let activeToken = token;
    if (exp - nowSec < sevenDaysSec) {
      const sessionDays = 30;
      activeToken = await signSession(
        {
          userId: user.id,
          role,
          sessionId: payload.sessionId || crypto.randomUUID(),
          mustChangePassword,
        },
        `${sessionDays}d`
      );
      res.cookie("axivon_session", activeToken, getSessionCookieOptions(req, sessionDays * 24 * 60 * 60 * 1000));
    }

    res.status(200).json({
      authenticated: true,
      token: activeToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role,
        status: user.status,
        mustChangePassword,
      },
      dashboardUrl,
      mustChangePassword,
    });
  } catch (error: any) {
    res.status(500).json({
      authenticated: false,
      error: error?.message || "Failed to restore session",
    });
  }
});

// ─── 4. POST /api/v1/auth/change-password ───────────────────────────────────
const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, "Current password is required"),
  newPassword: z.string().min(10, "New password must be at least 10 characters"),
  confirmPassword: z.string().min(1, "Password confirmation is required"),
});

authRouter.post("/change-password", async (req: Request, res: Response) => {
  try {
    const session = await getAuthenticatedSession(req);
    const userId = session.userId;

    const { currentPassword, newPassword, confirmPassword } = changePasswordSchema.parse(req.body);

    if (newPassword !== confirmPassword) {
      throw new ApiError(400, "New password and confirmation do not match.");
    }

    if (currentPassword === newPassword) {
      throw new ApiError(400, "New password cannot be the same as your temporary password.");
    }

    const validation = validatePasswordStrength(newPassword);
    if (!validation.isValid) {
      throw new ApiError(400, `New password does not meet security rules: ${validation.errors.join(" ")}`);
    }

    const user = await db.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new ApiError(404, "User not found");
    }

    const isCurrentValid = await verifyPassword(currentPassword, user.passwordHash);
    if (!isCurrentValid) {
      throw new ApiError(401, "Current password is incorrect.");
    }

    const newHashed = await hashPassword(newPassword);

    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: newHashed,
          mustChangePassword: false,
          updatedAt: new Date(),
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "user.password_change_completed",
          resource: `User:${user.id}`,
          ipAddress: String(req.headers["x-forwarded-for"] || req.ip || "unknown"),
          userAgent: String(req.headers["user-agent"] || ""),
        },
      });
    });

    // Background security email
    setImmediate(async () => {
      try {
        await sendTransactionalEmail({
          to: user.email,
          templateKey: "PASSWORD_CHANGED",
          eventKey: `password_changed:${user.id}:${Date.now()}`,
          variables: {
            name: user.name,
          },
          metadata: {
            userId: user.id,
            type: "SECURITY_PASSWORD_CHANGED",
          },
        });
      } catch (emailErr) {
        console.warn("[PasswordChange] Failed to dispatch security alert email:", emailErr);
      }
    });

    const sessionDurationMs = 30 * 24 * 60 * 60 * 1000;
    const newSessionToken = await signSession({
      userId: user.id,
      role: session.role,
      sessionId: crypto.randomUUID(),
      mustChangePassword: false,
    });

    res.cookie("axivon_session", newSessionToken, getSessionCookieOptions(req, sessionDurationMs));

    res.status(200).json({
      success: true,
      token: newSessionToken,
      message: "Password updated successfully.",
      redirectUrl: resolveRoleDashboardUrl(session.role),
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 5. POST /api/v1/auth/forgot-password ───────────────────────────────────
authRouter.post("/forgot-password", strictAuthLimiter, async (req: Request, res: Response) => {
  try {
    const rawIp = req.headers["x-forwarded-for"] || req.ip || "127.0.0.1";
    const ip = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "127.0.0.1";

    const rateCheck = isRateLimited(`forgot_password:${ip}`, { windowMs: 15 * 60 * 1000, maxRequests: 5 });
    if (rateCheck.limited) {
      throw new ApiError(429, "Too many password reset requests. Please try again in 15 minutes.");
    }

    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const userAgent = String(req.headers["user-agent"] || "");
    const isApp = Boolean(body.isApp || req.headers["x-axivon-app"] === "1" || userAgent.includes("AxivonApp"));

    if (!email || !email.includes("@")) {
      throw new ApiError(400, "Please provide a valid registered email address.");
    }

    const user = await db.user.findUnique({
      where: { email },
      select: { id: true, name: true, email: true, status: true },
    });

    if (user && user.status === "ACTIVE") {
      const rawToken = crypto.randomBytes(32).toString("hex");
      const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");
      const expiresAtMs = Date.now() + 30 * 60 * 1000;
      const tokenPayload = `pwd_reset:${hashedToken}:${expiresAtMs}`;

      await db.user.update({
        where: { id: user.id },
        data: {
          activationToken: tokenPayload,
          mustChangePassword: true,
        },
      });

      const baseUrl = process.env.FRONTEND_URL || "https://axivontech.in";
      const resetPath = isApp ? "/app/reset-password" : "/reset-password";
      const resetLink = `${baseUrl}${resetPath}?token=${rawToken}`;

      setImmediate(async () => {
        try {
          await sendTransactionalEmail({
            to: user.email,
            templateKey: "PASSWORD_RESET",
            eventKey: `pwd_reset:${user.id}:${Math.floor(Date.now() / (10 * 60 * 1000))}`,
            variables: {
              name: user.name,
              resetLink,
            },
            metadata: {
              userId: user.id,
              type: "PASSWORD_RESET_REQUEST",
              ip,
              isApp,
            },
          });
        } catch (emailErr) {
          console.error("[ForgotPassword] Email dispatch error:", emailErr);
        }
      });

      await db.auditLog
        .create({
          data: {
            userId: user.id,
            action: "AUTH_PASSWORD_RESET_REQUESTED",
            resource: `User:${user.id}`,
            ipAddress: ip,
            userAgent,
            details: { isApp, expiresAt: new Date(expiresAtMs).toISOString() },
          },
        })
        .catch(() => {});
    }

    res.status(200).json({
      success: true,
      message:
        "If an active account exists with this email address, you will receive instructions to reset your password shortly.",
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 6. POST /api/v1/auth/reset-password ────────────────────────────────────
authRouter.post("/reset-password", async (req: Request, res: Response) => {
  try {
    const rawIp = req.headers["x-forwarded-for"] || req.ip || "127.0.0.1";
    const ip = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "127.0.0.1";

    const rateCheck = isRateLimited(`reset_password_post:${ip}`, { windowMs: 15 * 60 * 1000, maxRequests: 10 });
    if (rateCheck.limited) {
      throw new ApiError(429, "Too many password reset attempts. Please try again later.");
    }

    const body = req.body || {};
    const rawToken = typeof body.token === "string" ? body.token.trim() : "";
    const newPassword = typeof body.newPassword === "string" ? body.newPassword : "";
    const confirmPassword = typeof body.confirmPassword === "string" ? body.confirmPassword : "";

    if (!rawToken || rawToken.length < 32) {
      throw new ApiError(400, "A valid password reset token is required.");
    }

    if (!newPassword || !confirmPassword) {
      throw new ApiError(400, "Please provide and confirm your new password.");
    }

    if (newPassword !== confirmPassword) {
      throw new ApiError(400, "New password and confirmation password do not match.");
    }

    const passwordCheck = validatePasswordStrength(newPassword);
    if (!passwordCheck.isValid) {
      throw new ApiError(400, passwordCheck.errors[0] || "Password does not meet security requirements.");
    }

    const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

    const user = await db.user.findFirst({
      where: {
        activationToken: {
          contains: hashedToken,
        },
      },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        activationToken: true,
      },
    });

    if (!user || !user.activationToken || !user.activationToken.startsWith("pwd_reset:")) {
      throw new ApiError(400, "This password reset link is invalid or has already been used.");
    }

    const parts = user.activationToken.split(":");
    if (parts.length < 3) {
      throw new ApiError(400, "This password reset token is corrupted.");
    }

    const expiresAtMs = parseInt(parts[2], 10);
    if (isNaN(expiresAtMs) || Date.now() > expiresAtMs) {
      throw new ApiError(400, "This password reset link has expired. Please request a new one.");
    }

    if (user.status !== "ACTIVE") {
      throw new ApiError(403, "This account is inactive or disabled. Password reset is not permitted.");
    }

    const newPasswordHash = await hashPassword(newPassword);

    await db.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash: newPasswordHash,
          activationToken: null,
          mustChangePassword: false,
          updatedAt: new Date(),
        },
      });

      await tx.session.deleteMany({
        where: { userId: user.id },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "AUTH_PASSWORD_RESET_COMPLETED",
          resource: `User:${user.id}`,
          ipAddress: ip,
          userAgent: String(req.headers["user-agent"] || ""),
          details: { method: "TOKEN_SELF_SERVICE" },
        },
      });
    });

    setImmediate(async () => {
      try {
        await sendTransactionalEmail({
          to: user.email,
          templateKey: "PASSWORD_CHANGED",
          eventKey: `password_reset_confirmation:${user.id}:${Date.now()}`,
          variables: {
            name: user.name,
            timestamp: new Date().toUTCString(),
          },
          metadata: {
            userId: user.id,
            type: "SECURITY_PASSWORD_RESET_CONFIRMATION",
          },
        });
      } catch (emailErr) {
        console.error("[ResetPassword] Confirmation email error:", emailErr);
      }
    });

    res.status(200).json({
      success: true,
      message: "Password reset successful. You may now log in with your new password.",
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 7. GET /api/v1/auth/reset-password/validate ────────────────────────────
authRouter.get("/reset-password/validate", async (req: Request, res: Response) => {
  try {
    const rawIp = req.headers["x-forwarded-for"] || req.ip || "127.0.0.1";
    const ip = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "127.0.0.1";

    const rateCheck = isRateLimited(`reset_token_validate:${ip}`, { windowMs: 15 * 60 * 1000, maxRequests: 30 });
    if (rateCheck.limited) {
      throw new ApiError(429, "Too many validation attempts. Please try again later.");
    }

    const rawToken = String(req.query.token || "").trim();

    if (!rawToken || rawToken.length < 32) {
      res.status(200).json({
        valid: false,
        reason: "INVALID_FORMAT",
        message: "Invalid password reset token format.",
      });
      return;
    }

    const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");

    const user = await db.user.findFirst({
      where: {
        activationToken: {
          contains: hashedToken,
        },
      },
      select: {
        id: true,
        email: true,
        name: true,
        status: true,
        activationToken: true,
      },
    });

    if (!user || !user.activationToken || !user.activationToken.startsWith("pwd_reset:")) {
      res.status(200).json({
        valid: false,
        reason: "INVALID_OR_CONSUMED",
        message: "This password reset link is invalid or has already been used.",
      });
      return;
    }

    const parts = user.activationToken.split(":");
    if (parts.length < 3) {
      res.status(200).json({
        valid: false,
        reason: "CORRUPT_TOKEN",
        message: "This password reset token is corrupted.",
      });
      return;
    }

    const expiresAtMs = parseInt(parts[2], 10);
    if (isNaN(expiresAtMs) || Date.now() > expiresAtMs) {
      res.status(200).json({
        valid: false,
        reason: "EXPIRED",
        message: "This password reset link has expired. Please request a new one.",
      });
      return;
    }

    if (user.status !== "ACTIVE") {
      res.status(200).json({
        valid: false,
        reason: "ACCOUNT_INACTIVE",
        message: "This account is inactive or disabled. Please contact an administrator.",
      });
      return;
    }

    const [localPart, domain] = user.email.split("@");
    const maskedLocal =
      localPart.length <= 2
        ? `${localPart}*`
        : `${localPart[0]}${"*".repeat(Math.max(1, localPart.length - 2))}${localPart[localPart.length - 1]}`;
    const maskedEmail = `${maskedLocal}@${domain}`;

    res.status(200).json({
      valid: true,
      maskedEmail,
      name: user.name,
    });
  } catch (error) {
    handleApiError(res, error);
  }
});

// ─── 8. POST & GET /api/v1/auth/email-change/verify ─────────────────────────
authRouter.post("/email-change/verify", async (req: Request, res: Response) => {
  try {
    const { token } = verifyEmailChangeSchema.parse(req.body);

    const rawIp = req.headers["x-forwarded-for"] || req.ip || "unknown-ip";
    const ipAddress = typeof rawIp === "string" ? rawIp.split(",")[0].trim() : "unknown-ip";
    const userAgent = String(req.headers["user-agent"] || "unknown");

    const result = await verifyEmailChange(token, {
      ipAddress,
      userAgent,
    });

    res.status(200).json(result);
  } catch (error) {
    handleApiError(res, error);
  }
});

authRouter.get("/email-change/verify", async (req: Request, res: Response) => {
  try {
    const token = req.query.token;
    if (!token || typeof token !== "string") {
      throw new ApiError(400, "Verification token parameter is required.");
    }

    const tokenHash = hashVerificationToken(token.trim());

    const request = await db.emailChangeRequest.findUnique({
      where: { tokenHash },
      select: {
        status: true,
        newEmail: true,
        expiresAt: true,
        user: {
          select: {
            name: true,
          },
        },
      },
    });

    if (!request || request.status !== "PENDING") {
      res.status(200).json({
        valid: false,
        error: "This verification link is invalid or has already been used.",
      });
      return;
    }

    if (new Date() > request.expiresAt) {
      res.status(200).json({
        valid: false,
        error: "This verification link has expired. Please submit a new request.",
      });
      return;
    }

    res.status(200).json({
      valid: true,
      newEmail: request.newEmail,
      userName: request.user.name,
      expiresAt: request.expiresAt,
    });
  } catch (error) {
    handleApiError(res, error);
  }
});
