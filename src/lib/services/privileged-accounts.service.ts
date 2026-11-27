import crypto from "crypto";
import { z } from "zod";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";
import { EmailService } from "@/lib/email/service";
import { hashVerificationToken } from "@/lib/services/profile-settings.service";
import { normalizeRole } from "@/lib/auth/roles";

export const PRIVILEGED_ROLE_NAMES = ["ADMIN", "FOUNDER", "CO_FOUNDER"] as const;
export type PrivilegedRole = (typeof PRIVILEGED_ROLE_NAMES)[number];

export function isPrivilegedRole(role: string): role is PrivilegedRole {
  return (PRIVILEGED_ROLE_NAMES as readonly string[]).includes(normalizeRole(role) as PrivilegedRole);
}

export interface PrivilegedAccountSummary {
  id: string;
  name: string;
  email: string;
  status: string;
  inactiveAt: Date | null;
  primaryRole: PrivilegedRole;
  roles: string[];
  roleLabel: string;
  designation: string;
  department: string;
  phone: string | null;
  avatarUrl: string | null;
  mustChangePassword: boolean;
  createdAt: Date;
  updatedAt: Date;
  lastLogin: Date | null;
  lastPasswordChange: Date | null;
  pendingEmailChange: {
    newEmail: string;
    expiresAt: Date;
    requestedAt: Date;
  } | null;
}

function resolveRoleLabel(user: { id?: string; name: string; designation?: string | null; userRoles: Array<{ role: { name: string } }> }): {
  primaryRole: PrivilegedRole;
  roleLabel: string;
} {
  const roleNames = user.userRoles.map((ur) => normalizeRole(ur.role.name));

  if (roleNames.includes("FOUNDER")) {
    return {
      primaryRole: "FOUNDER",
      roleLabel: "Founder",
    };
  }

  if (roleNames.includes("CO_FOUNDER") || user.designation?.toLowerCase().includes("co-founder")) {
    return {
      primaryRole: "CO_FOUNDER",
      roleLabel: user.designation?.toLowerCase().includes("retired") ? "Former Co-Founder (Retired)" : "Co-Founder",
    };
  }

  return {
    primaryRole: "ADMIN",
    roleLabel: "Admin",
  };
}

export async function getPrivilegedAccounts(): Promise<PrivilegedAccountSummary[]> {
  const users = await db.user.findMany({
    where: {
      OR: [
        {
          userRoles: {
            some: {
              role: {
                name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER"] },
              },
            },
          },
        },
        {
          id: "cmtl18obd001jxfd5peo5g4rn",
        },
        {
          designation: { contains: "Co-Founder", mode: "insensitive" },
        },
      ],
    },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  const accounts: PrivilegedAccountSummary[] = [];

  for (const user of users) {
    const { primaryRole, roleLabel } = resolveRoleLabel(user);

    // Active pending email change
    let pendingEmailChange: {
      newEmail: string;
      expiresAt: Date;
      requestedAt: Date;
    } | null = null;

    try {
      const pending = await db.emailChangeRequest.findFirst({
        where: {
          userId: user.id,
          status: "PENDING",
          expiresAt: { gt: new Date() },
        },
        orderBy: { requestedAt: "desc" },
        select: {
          newEmail: true,
          expiresAt: true,
          requestedAt: true,
        },
      });

      if (pending) {
        pendingEmailChange = {
          newEmail: pending.newEmail,
          expiresAt: pending.expiresAt,
          requestedAt: pending.requestedAt,
        };
      }
    } catch {
      // Degrade gracefully if table query fails
    }

    // Last password change
    let lastPasswordChange: Date | null = null;
    try {
      const lastPwdLog = await db.auditLog.findFirst({
        where: {
          userId: user.id,
          action: {
            in: ["user.password_change_completed", "AUTH_PASSWORD_RESET_COMPLETED", "user.password_updated"],
          },
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      lastPasswordChange = lastPwdLog?.createdAt || user.updatedAt || null;
    } catch {
      lastPasswordChange = user.updatedAt || null;
    }

    // Last login
    let lastLogin: Date | null = null;
    try {
      const loginLog = await db.auditLog.findFirst({
        where: {
          userId: user.id,
          action: "user.login",
        },
        orderBy: { createdAt: "desc" },
        select: { createdAt: true },
      });
      lastLogin = loginLog?.createdAt || null;
    } catch {
      lastLogin = null;
    }

    accounts.push({
      id: user.id,
      name: user.name,
      email: user.email,
      status: user.status,
      inactiveAt: user.inactiveAt || null,
      primaryRole,
      roles: user.userRoles.map((ur) => ur.role.name),
      roleLabel,
      designation: user.designation || roleLabel,
      department: user.department || "Executive Leadership",
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      mustChangePassword: user.mustChangePassword,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      lastLogin,
      lastPasswordChange,
      pendingEmailChange,
    });
  }

  // Sort order: Active accounts first (Admin -> Founder -> Co-Founder -> Retired)
  const roleSortWeight: Record<PrivilegedRole, number> = {
    ADMIN: 1,
    FOUNDER: 2,
    CO_FOUNDER: 3,
  };

  return accounts.sort((a, b) => {
    // Active accounts come before inactive accounts
    if (a.status === "ACTIVE" && b.status !== "ACTIVE") return -1;
    if (a.status !== "ACTIVE" && b.status === "ACTIVE") return 1;

    const weightDiff = (roleSortWeight[a.primaryRole] || 99) - (roleSortWeight[b.primaryRole] || 99);
    if (weightDiff !== 0) return weightDiff;
    return a.name.localeCompare(b.name);
  });
}

export const adminUpdateAccountStatusSchema = z.object({
  targetUserId: z.string().min(1, "Target user ID is required"),
  status: z.enum(["ACTIVE", "INACTIVE"]),
  reason: z.string().min(3, "A valid confirmation reason is required"),
});

export async function adminUpdateAccountStatus({
  adminUserId,
  targetUserId,
  status,
  reason,
  metadata,
}: {
  adminUserId: string;
  targetUserId: string;
  status: "ACTIVE" | "INACTIVE";
  reason: string;
  metadata?: { ipAddress?: string | null; userAgent?: string | null };
}) {
  const targetUser = await db.user.findUnique({
    where: { id: targetUserId },
    include: {
      userRoles: { include: { role: true } },
    },
  });

  if (!targetUser) {
    throw new ApiError(404, "Target account not found");
  }

  const roleNames = targetUser.userRoles.map((ur) => normalizeRole(ur.role.name));
  const isPrivileged =
    roleNames.some((r) => isPrivilegedRole(r)) ||
    targetUser.designation?.toLowerCase().includes("co-founder") ||
    targetUser.id === "cmtl18obd001jxfd5peo5g4rn";

  if (!isPrivileged) {
    throw new ApiError(403, "Target user is not a privileged executive or administrator account");
  }

  // Safeguard: Prevent Admin self-deactivation
  if (status === "INACTIVE") {
    if (targetUserId === adminUserId) {
      throw new ApiError(400, "Safeguard: You cannot deactivate your own active Administrator account.");
    }
    if (roleNames.includes("ADMIN")) {
      const activeAdminCount = await db.user.count({
        where: {
          status: "ACTIVE",
          userRoles: { some: { role: { name: "ADMIN" } } },
        },
      });
      if (activeAdminCount <= 1) {
        throw new ApiError(400, "Safeguard: Cannot deactivate the platform's only active Administrator account.");
      }
    }
  }

  const now = new Date();
  const previousStatus = targetUser.status;

  await db.$transaction(async (tx) => {
    // 1. Update User status & inactiveAt
    await tx.user.update({
      where: { id: targetUserId },
      data: {
        status,
        inactiveAt: status === "INACTIVE" ? now : null,
      },
    });

    // 2. If deactivating, terminate all active user sessions immediately
    if (status === "INACTIVE") {
      await tx.session.deleteMany({
        where: { userId: targetUserId },
      });
    }

    // 3. Invalidate permission cache
    try {
      const { invalidateUserPermissionCache } = await import("@/lib/auth/permissions");
      invalidateUserPermissionCache(targetUserId);
    } catch {
      // Degrade gracefully if in-memory cache function not loaded
    }

    // 4. Record audit log entry
    const action =
      status === "ACTIVE"
        ? "admin.privileged_account_reactivated"
        : "admin.privileged_account_deactivated";

    await tx.auditLog.create({
      data: {
        userId: adminUserId,
        action,
        resource: `User:${targetUserId}`,
        details: {
          targetUserId,
          targetName: targetUser.name,
          targetEmail: targetUser.email,
          previousStatus,
          newStatus: status,
          reason,
          timestamp: now.toISOString(),
        },
        ipAddress: metadata?.ipAddress || "admin-console",
        userAgent: metadata?.userAgent || "admin-console",
      },
    });
  });

  return {
    success: true,
    message:
      status === "ACTIVE"
        ? `Account ${targetUser.email} has been successfully reactivated.`
        : `Account ${targetUser.email} has been successfully deactivated and all active sessions were terminated.`,
    userId: targetUserId,
    newStatus: status,
  };
}

export const adminInitiateEmailChangeSchema = z.object({
  targetUserId: z.string().min(1, "Target user ID is required"),
  newEmail: z
    .string()
    .trim()
    .toLowerCase()
    .email("Please provide a valid email address")
    .max(255, "Email address is too long"),
});

export async function adminInitiateEmailChange({
  adminUserId,
  targetUserId,
  newEmail,
  metadata,
}: {
  adminUserId: string;
  targetUserId: string;
  newEmail: string;
  metadata?: { ipAddress?: string | null; userAgent?: string | null };
}) {
  const normalizedNewEmail = newEmail.trim().toLowerCase();

  // 1. Fetch target user
  const targetUser = await db.user.findUnique({
    where: { id: targetUserId },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  if (!targetUser || targetUser.status !== "ACTIVE") {
    throw new ApiError(404, "Target active privileged account not found");
  }

  const roleNames = targetUser.userRoles.map((ur) => normalizeRole(ur.role.name));
  const isPrivileged =
    roleNames.some((r) => isPrivilegedRole(r)) ||
    targetUser.designation?.toLowerCase().includes("co-founder") ||
    targetUser.id === "cmtl18obd001jxfd5peo5g4rn";

  if (!isPrivileged) {
    throw new ApiError(403, "Target user is not a privileged administrator or executive account");
  }

  // 2. Check if new email is same as current email
  if (targetUser.email.toLowerCase() === normalizedNewEmail) {
    throw new ApiError(400, "The new email address cannot be the same as the user's current verified email address.");
  }

  // 3. Check if new email is already taken by another account
  const conflictUser = await db.user.findFirst({
    where: {
      email: {
        equals: normalizedNewEmail,
        mode: "insensitive",
      },
      NOT: {
        id: targetUserId,
      },
    },
  });

  if (conflictUser) {
    throw new ApiError(409, "This email address is already associated with another account in the organization.");
  }

  // 4. Generate 32-byte hex crypto token
  const rawToken = crypto.randomBytes(32).toString("hex");
  const tokenHash = hashVerificationToken(rawToken);
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 60 minutes expiry

  // 5. Save in database transaction
  await db.$transaction(async (tx) => {
    // Supersede any existing pending requests for target user
    await tx.emailChangeRequest.updateMany({
      where: {
        userId: targetUserId,
        status: "PENDING",
      },
      data: {
        status: "SUPERSEDED",
      },
    });

    // Create new pending email change
    await tx.emailChangeRequest.create({
      data: {
        userId: targetUserId,
        oldEmail: targetUser.email,
        newEmail: normalizedNewEmail,
        tokenHash,
        status: "PENDING",
        expiresAt,
        ipAddress: metadata?.ipAddress || "admin-console",
        userAgent: metadata?.userAgent || "admin-console",
      },
    });

    // Audit log
    await tx.auditLog.create({
      data: {
        userId: adminUserId,
        action: "admin.privileged_email_change_initiated",
        resource: `User:${targetUserId}`,
        details: {
          targetUserId,
          targetCurrentEmail: targetUser.email,
          targetNewEmail: normalizedNewEmail,
          expiresAt: expiresAt.toISOString(),
        },
        ipAddress: metadata?.ipAddress || "admin-console",
        userAgent: metadata?.userAgent || "admin-console",
      },
    });
  });

  // 6. Build verification link
  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in").replace(/\/$/, "");
  const verificationLink = `${appUrl}/verify-email-change?token=${rawToken}`;
  const { roleLabel } = resolveRoleLabel(targetUser);

  // 7. Dispatch verification email to target's NEW address
  try {
    await EmailService.send({
      to: normalizedNewEmail,
      templateKey: "EMAIL_CHANGE_VERIFICATION",
      variables: {
        name: targetUser.name,
        role: roleLabel,
        link: verificationLink,
        expiresIn: "60 minutes",
      },
      metadata: {
        userId: targetUser.id,
        action: "ADMIN_INITIATED_EMAIL_CHANGE_VERIFICATION",
      },
    });
  } catch (emailErr) {
    console.error("[PrivilegedAccountsService] Failed to dispatch verification email:", emailErr);
  }

  // 8. Dispatch security alert to target's CURRENT address
  try {
    await EmailService.send({
      to: targetUser.email,
      templateKey: "EMAIL_CHANGE_SECURITY_ALERT",
      variables: {
        name: targetUser.name,
        targetEmail: normalizedNewEmail,
        timestamp: new Date().toUTCString(),
      },
      metadata: {
        userId: targetUser.id,
        action: "ADMIN_INITIATED_EMAIL_CHANGE_SECURITY_ALERT",
      },
    });
  } catch (alertErr) {
    console.error("[PrivilegedAccountsService] Failed to dispatch security alert to old address:", alertErr);
  }

  return {
    success: true,
    message: `Verification link successfully dispatched to ${normalizedNewEmail}. An alert was also sent to ${targetUser.email}.`,
    pendingEmail: normalizedNewEmail,
    expiresAt,
  };
}

export const adminInitiatePasswordResetSchema = z.object({
  targetUserId: z.string().min(1, "Target user ID is required"),
});

export async function adminInitiatePasswordReset({
  adminUserId,
  targetUserId,
  metadata,
}: {
  adminUserId: string;
  targetUserId: string;
  metadata?: { ipAddress?: string | null; userAgent?: string | null };
}) {
  const targetUser = await db.user.findUnique({
    where: { id: targetUserId },
    include: {
      userRoles: {
        include: { role: true },
      },
    },
  });

  if (!targetUser || targetUser.status !== "ACTIVE") {
    throw new ApiError(404, "Target active privileged account not found");
  }

  const roleNames = targetUser.userRoles.map((ur) => normalizeRole(ur.role.name));
  const isPrivileged =
    roleNames.some((r) => isPrivilegedRole(r)) ||
    targetUser.designation?.toLowerCase().includes("co-founder") ||
    targetUser.id === "cmtl18obd001jxfd5peo5g4rn";

  if (!isPrivileged) {
    throw new ApiError(403, "Target user is not a privileged administrator or executive account");
  }

  // Generate 32-byte hex crypto token
  const rawToken = crypto.randomBytes(32).toString("hex");
  const hashedToken = crypto.createHash("sha256").update(rawToken).digest("hex");
  const expiresAtMs = Date.now() + 30 * 60 * 1000; // 30 minutes expiry
  const tokenPayload = `pwd_reset:${hashedToken}:${expiresAtMs}`;

  await db.$transaction(async (tx) => {
    // Set token on target user and enforce password change
    await tx.user.update({
      where: { id: targetUserId },
      data: {
        activationToken: tokenPayload,
        mustChangePassword: true,
      },
    });

    // Record audit event
    await tx.auditLog.create({
      data: {
        userId: adminUserId,
        action: "admin.privileged_password_reset_initiated",
        resource: `User:${targetUserId}`,
        details: {
          targetUserId,
          targetEmail: targetUser.email,
        },
        ipAddress: metadata?.ipAddress || "admin-console",
        userAgent: metadata?.userAgent || "admin-console",
      },
    });
  });

  const baseUrl = (process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in").replace(/\/$/, "");
  const resetLink = `${baseUrl}/reset-password?token=${rawToken}`;

  // Dispatch password reset email to target user's registered address
  try {
    const { sendTransactionalEmail } = await import("@/lib/email/service");
    await sendTransactionalEmail({
      to: targetUser.email,
      templateKey: "PASSWORD_RESET",
      eventKey: `privileged_pwd_reset:${targetUser.id}:${Date.now()}`,
      variables: {
        name: targetUser.name,
        resetLink,
      },
      metadata: {
        userId: targetUser.id,
        action: "ADMIN_INITIATED_PASSWORD_RESET",
      },
    });
  } catch (emailErr) {
    console.error("[PrivilegedAccountsService] Failed to dispatch password reset email:", emailErr);
  }

  return {
    success: true,
    message: `Password reset instructions have been dispatched securely to ${targetUser.email}. The account owner can now establish a new password directly.`,
  };
}

export async function getPrivilegedAccountAuditLogs(targetUserId: string) {
  const targetUser = await db.user.findUnique({
    where: { id: targetUserId },
    select: { id: true, email: true, name: true },
  });

  if (!targetUser) {
    throw new ApiError(404, "Target account not found");
  }

  const logs = await db.auditLog.findMany({
    where: {
      OR: [
        { userId: targetUserId },
        { resource: `User:${targetUserId}` },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  });

  return {
    user: targetUser,
    logs,
  };
}
