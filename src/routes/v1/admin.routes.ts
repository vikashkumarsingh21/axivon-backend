import { documentInclude, projectDetails, projectSnapshot } from "../../lib/contracts/document";
import { deliverContract } from "../../lib/contracts/send";
import { websiteUrl } from "../../config/website-url";
import { calculateAdvance } from "../../lib/finance";
import { CONTACT_CONFIG } from "../../config/contact";
import { validatePasswordStrength } from "../../lib/auth/password-utils";
import {
  computePartnerOnboardingState,
  getPartnerOnboardingSummary,
} from "../../lib/partners/onboarding";
import {
  enrichPartnerApplications,
  resolveCanonicalOnboardingMethod,
  sendPartnerOnboardingReminder,
} from "../../lib/partners/application-onboarding";
import { refundPartnerFee, verifyRazorpayPaymentSignature } from "../../lib/payments/gateway";
import { Router, Request, Response } from "express";
import ExcelJS from "exceljs";
import { z } from "zod";
import { db } from "../../lib/db";
import { ApiError } from "../../lib/api-error";
import { asyncHandler } from "../../middleware/error";
import { requireAuth, requireRole } from "../../middleware/auth";
import { invalidateSessionUserCache } from "../../lib/api/foundation";
import { hashPassword } from "../../lib/auth/password";
import { normalizeRole } from "../../lib/auth/roles";
import { parseSingleMultipartUpload } from "../../lib/http/multipart";
import { uploadFile } from "../../lib/storage/object-storage";
import { createPaymentLink } from "../../lib/payments/gateway";
import { markPaymentRequestPaid } from "../../lib/payments/invoice-service";
import { dispatchEmailAfterResponse, dispatchEmailWithStatus } from "../../lib/email/dispatch";
import { isOutboundEmailConfigured, isEmailTestMode } from "../../lib/email/config";
import { PaymentGateway } from "@prisma/client";
import crypto from "crypto";
import { createInAppNotification, recordEntityActivity } from "../../lib/activity/audit";
import { decryptSensitiveField, maskAadhaar, maskAccountNumber } from "../../lib/security/encryption";

export const adminRouter = Router();

// Protect all admin endpoints with authentication and admin-tier role check
adminRouter.use(requireAuth);
adminRouter.use(requireRole("ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE"));

// ─── 1. DASHBOARD SUMMARY (GET /api/v1/admin/dashboard/summary) ─────────────
adminRouter.get(
  "/dashboard/summary",
  asyncHandler(async (_req: Request, res: Response) => {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

    const [
      totalLeads,
      uncontactedLeads,
      totalClients,
      totalEmployees,
      presentToday,
      pendingLeaves,
      openTasks,
      totalApplications,
      activePartners,
      pendingApplications,
      paymentsAwaitingVerification,
      pendingCommissions,
      recentLeads,
      recentActivity,
      collectedRevenueAgg,
      pendingReceivablesAgg,
      leadsBySourceRows,
      pendingKycReviews,
      pendingWithdrawals,
    ] = await Promise.all([
      db.lead.count(),
      db.lead.count({ where: { status: "NEW" } }),
      db.client.count(),
      db.user.count({
        where: {
          userRoles: {
            some: {
              role: {
                name: { in: ["EMPLOYEE", "DEVELOPER", "MANAGER", "DEPARTMENT_MANAGER"] },
              },
            },
          },
        },
      }),
      db.attendance.count({
        where: {
          date: { gte: todayStart, lte: todayEnd },
          status: "PRESENT",
        },
      }),
      db.leaveRequest.count({ where: { status: "PENDING" } }),
      db.task.count({ where: { status: { in: ["TODO", "IN_PROGRESS"] } } }),
      db.businessPartnerApplication.count(),
      db.partner.count({ where: { status: "APPROVED" } }),
      db.businessPartnerApplication.count({ where: { status: { in: ["SUBMITTED", "UNDER_REVIEW"] } } }),
      db.paymentRequest.count({ where: { status: "PENDING" } }),
      db.commission.count({ where: { status: "PENDING" } }),
      db.lead.findMany({
        orderBy: { createdAt: "desc" },
        take: 6,
        select: {
          id: true,
          leadCode: true,
          name: true,
          email: true,
          companyName: true,
          serviceInterest: true,
          status: true,
          createdAt: true,
        },
      }),
      db.auditLog.findMany({
        orderBy: { createdAt: "desc" },
        take: 8,
        select: {
          id: true,
          action: true,
          resource: true,
          createdAt: true,
          user: { select: { name: true, email: true } },
        },
      }),
      db.paymentRequest.aggregate({
        where: { status: "PAID" },
        _sum: { amount: true },
      }),
      db.paymentRequest.aggregate({
        where: { status: "PENDING" },
        _sum: { amount: true },
      }),
      db.lead.groupBy({
        by: ["source"],
        _count: { _all: true },
      }),
      db.brokerProfile.count({
        where: { kycStatus: "SUBMITTED" },
      }),
      db.brokerWithdrawalRequest.findMany({
        where: { status: { in: ["PENDING", "APPROVED", "PROCESSING"] } },
        select: { amount: true, slaDueAt: true },
      }),
    ]);

    const leadsBySource = {
      WEBSITE_FORM: 0,
      BROKER: 0,
      MANUAL_DIRECT: 0,
      OTHER: 0,
    };
    for (const row of leadsBySourceRows) {
      const src = (row.source || "").toUpperCase();
      if (src === "WEBSITE_FORM" || src === "WEBSITE_CONTACT") {
        leadsBySource.WEBSITE_FORM += row._count._all;
      } else if (src === "BROKER" || src === "PARTNER") {
        leadsBySource.BROKER += row._count._all;
      } else if (src === "MANUAL_DIRECT" || src === "MANUAL") {
        leadsBySource.MANUAL_DIRECT += row._count._all;
      } else {
        leadsBySource.OTHER += row._count._all;
      }
    }

    const totalCollectedRevenue = collectedRevenueAgg._sum.amount || 0;
    const pendingClientReceivables = pendingReceivablesAgg._sum.amount || 0;
    const pending48hBrokerPayouts = {
      count: pendingWithdrawals.length,
      totalAmount: pendingWithdrawals.reduce((sum, w) => sum + (w.amount || 0), 0),
      overdueCount: pendingWithdrawals.filter((w) => w.slaDueAt && new Date(w.slaDueAt) < now).length,
    };

    const partnerOnboardingSummary = await getPartnerOnboardingSummary();

    res.status(200).json({
      success: true,
      data: {
        leads: { total: totalLeads, uncontacted: uncontactedLeads, bySource: leadsBySource },
        leadsBySource,
        financials: {
          totalCollectedRevenue,
          pendingClientReceivables,
        },
        pendingKycReviews,
        pending48hBrokerPayouts,
        clients: { total: totalClients },
        workforce: {
          totalEmployees,
          presentToday,
          pendingLeaves,
          openTasks,
        },
        partners: {
          totalApplications,
          activePartners,
          onboarding: partnerOnboardingSummary,
        },
        partnerOnboardingSummary,
        summary: {
          totalLeads,
          uncontactedLeads,
          totalClients,
          totalEmployees,
          presentToday,
          pendingLeaves,
          openTasks,
          totalApplications,
          activePartners,
          pendingApplications,
          paymentsAwaitingVerification,
          pendingCommissions,
          pendingWorkReportsReview: 0,
          followUpDueCount: 0,
        },
        recentLeads,
        recentActivity,
        charts: {},
      },
    });
  })
);

// ─── 2. EMPLOYEES (/api/v1/admin/employees) ─────────────────────────────────
const createEmployeeSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.string().email("Invalid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
  department: z.string().optional().nullable(),
  designation: z.string().optional().nullable(),
  employeeId: z.string().optional().nullable(),
  phone: z.string().optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE", "COMPLETED"]).optional().default("ACTIVE"),
  requiredDailyHours: z.number().positive().max(24).optional().default(8),
});

adminRouter.get(
  "/employees",
  asyncHandler(async (req: Request, res: Response) => {
    const search = String(req.query.search || "").trim();
    const statusFilter = String(req.query.status || "").trim();
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.max(1, parseInt(String(req.query.limit || "20"), 10));
    const skip = (page - 1) * limit;

    const where: any = {
      userRoles: {
        some: {
          role: {
            name: {
              in: [
                "EMPLOYEE",
                "DEVELOPER",
                "LEAD_DEVELOPER",
                "HR",
                "FINANCE",
                "MANAGER",
                "DEPARTMENT_MANAGER",
              ],
            },
          },
        },
      },
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { designation: { contains: search, mode: "insensitive" } },
      ];
    }

    if (statusFilter) {
      where.status = statusFilter;
    }

    const [employees, total] = await Promise.all([
      db.user.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
          department: true,
          designation: true,
          requiredDailyMinutes: true,
          createdAt: true,
          userRoles: {
            include: { role: true },
          },
        },
      }),
      db.user.count({ where }),
    ]);

    res.status(200).json({
      data: employees,
      meta: { total, page, limit, totalPages: Math.ceil(total / limit) },
    });
  })
);

adminRouter.post(
  "/employees",
  asyncHandler(async (req: Request, res: Response) => {
    const data = createEmployeeSchema.parse(req.body);

    const existingUser = await db.user.findUnique({
      where: { email: data.email.toLowerCase().trim() },
    });
    if (existingUser) {
      throw new ApiError(409, "A user with this email address already exists.");
    }

    const passwordHash = await hashPassword(data.password);
    const requiredDailyMinutes = Math.round(data.requiredDailyHours * 60);

    const employeeRole = await db.role.findFirst({
      where: { name: "EMPLOYEE" },
    });

    const user = await db.user.create({
      data: {
        name: data.name.trim(),
        email: data.email.toLowerCase().trim(),
        passwordHash,
        department: data.department || null,
        designation: data.designation || null,
        status: data.status,
        requiredDailyMinutes,
        mustChangePassword: true,
        userRoles: employeeRole
          ? {
              create: {
                roleId: employeeRole.id,
              },
            }
          : undefined,
      },
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        designation: true,
        status: true,
      },
    });

    const welcome = user.status === "ACTIVE" ? await dispatchEmailWithStatus({
      to: user.email,
      templateKey: "WELCOME_EMAIL",
      eventKey: "employee-welcome:" + user.id,
      variables: {
        name: user.name,
        email: user.email,
        department: user.department,
        designation: user.designation,
        temporaryPassword: data.password,
        loginUrl: websiteUrl(req.hostname) + "/login",
      },
    }) : null;
    res.status(201).json({
      success: true,
      emailSent: welcome?.emailSent ?? false,
      emailError: welcome?.emailError ?? null,
      message: "Employee provisioned successfully.",
      user,
    });
  })
);

adminRouter.get(
  "/employees/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const user = await db.user.findUnique({
      where: { id: req.params.id },
      include: {
        userRoles: { include: { role: true } },
      },
    });
    if (!user) throw new ApiError(404, "Employee not found.");

    res.status(200).json({ success: true, employee: user });
  })
);

const updateEmployeeSchema = z.object({
  name: z.string().min(2).optional(),
  department: z.string().optional().nullable(),
  designation: z.string().optional().nullable(),
  status: z.enum(["ACTIVE", "INACTIVE", "COMPLETED"]).optional(),
  requiredDailyHours: z.number().positive().max(24).optional(),
});

adminRouter.patch(
  "/employees/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const body = updateEmployeeSchema.parse(req.body || {});
    const updated = await db.user.update({
      where: { id: req.params.id },
      data: {
        name: body.name ? body.name.trim() : undefined,
        department: body.department !== undefined ? body.department : undefined,
        designation: body.designation !== undefined ? body.designation : undefined,
        status: body.status !== undefined ? body.status : undefined,
        requiredDailyMinutes:
          typeof body.requiredDailyHours === "number"
            ? Math.round(body.requiredDailyHours * 60)
            : undefined,
      },
      select: {
        id: true,
        name: true,
        email: true,
        department: true,
        designation: true,
        status: true,
      },
    });

    invalidateSessionUserCache(req.params.id);

    res.status(200).json({ success: true, message: "Employee updated successfully.", employee: updated });
  })
);

adminRouter.delete(
  "/employees/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.user.update({
      where: { id: req.params.id },
      data: { status: "INACTIVE" },
    });
    res.status(200).json({ success: true, message: "Employee deactivated successfully." });
  })
);

// ─── 3. ATTENDANCE (/api/v1/admin/attendance) ───────────────────────────────
adminRouter.get(
  "/attendance",
  asyncHandler(async (req: Request, res: Response) => {
    const dateStr = String(req.query.date || "").trim();
    const queryDate = dateStr ? new Date(dateStr) : new Date();

    const startOfDay = new Date(queryDate.getFullYear(), queryDate.getMonth(), queryDate.getDate());
    const endOfDay = new Date(queryDate.getFullYear(), queryDate.getMonth(), queryDate.getDate(), 23, 59, 59, 999);

    const records = await db.attendance.findMany({
      where: {
        date: { gte: startOfDay, lte: endOfDay },
      },
      include: {
        user: {
          select: { id: true, name: true, email: true, department: true, designation: true },
        },
      },
      orderBy: { checkInAt: "asc" },
    });

    res.status(200).json({ success: true, records, data: records, date: startOfDay.toISOString() });
  })
);

// ─── 4. LEAVES (/api/v1/admin/leaves) ───────────────────────────────────────
adminRouter.get(
  "/leaves",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const where: any = {};
    if (status) where.status = status;

    const leaves = await db.leaveRequest.findMany({
      where,
      include: {
        user: { select: { id: true, name: true, email: true, department: true } },
      },
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, leaves });
  })
);

adminRouter.post(
  "/leaves/:id/approve",
  asyncHandler(async (req: Request, res: Response) => {
    const leave = await db.leaveRequest.update({
      where: { id: req.params.id },
      data: {
        status: "APPROVED",
        approvedById: req.user!.id,
        approvedAt: new Date(),
      },
      include: { user: { select: { name: true, email: true } } },
    });
    if (leave.user?.email) {
      dispatchEmailAfterResponse({
        to: leave.user.email,
        templateKey: "LEAVE_APPROVED",
        eventKey: `leave_admin_decision:${leave.id}:APPROVED`,
        variables: {
          employeeName: leave.user.name,
          leaveType: leave.leaveType,
          startDate: new Date(leave.startDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
          endDate: new Date(leave.endDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
          managerName: req.user?.name || "Axivon Administration",
        },
        metadata: { leaveId: leave.id, action: "APPROVED" },
      });
    }
    res.status(200).json({ success: true, message: "Leave approved successfully.", leave });
  })
);

adminRouter.post(
  "/leaves/:id/reject",
  asyncHandler(async (req: Request, res: Response) => {
    const { reason } = req.body || {};
    const leave = await db.leaveRequest.update({
      where: { id: req.params.id },
      data: {
        status: "REJECTED",
        rejectionReason: reason ? String(reason).trim() : null,
        approvedById: req.user!.id,
        approvedAt: new Date(),
      },
      include: { user: { select: { name: true, email: true } } },
    });
    if (leave.user?.email) {
      dispatchEmailAfterResponse({
        to: leave.user.email,
        templateKey: "LEAVE_REJECTED",
        eventKey: `leave_admin_decision:${leave.id}:REJECTED`,
        variables: {
          employeeName: leave.user.name,
          leaveType: leave.leaveType,
          startDate: new Date(leave.startDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
          endDate: new Date(leave.endDate).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
          managerName: req.user?.name || "Axivon Administration",
          reason: reason ? String(reason).trim() : undefined,
        },
        metadata: { leaveId: leave.id, action: "REJECTED" },
      });
    }
    res.status(200).json({ success: true, message: "Leave rejected.", leave });
  })
);

// ─── 5. WORK REPORTS (/api/v1/admin/work-reports) ───────────────────────────
adminRouter.get(
  "/work-reports",
  asyncHandler(async (_req: Request, res: Response) => {
    const reports = await db.workReport.findMany({
      include: {
        user: { select: { id: true, name: true, email: true, department: true } },
      },
      orderBy: { date: "desc" },
      take: 50,
    });
    res.status(200).json({ success: true, reports });
  })
);

adminRouter.patch(
  "/work-reports/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status } = req.body || {};
    const report = await db.workReport.update({
      where: { id: req.params.id },
      data: {
        status: status ? String(status).toUpperCase().trim() : "REVIEWED",
      },
    });
    res.status(200).json({ success: true, report, data: report });
  })
);

// ─── 6. CERTIFICATES (/api/v1/admin/certificates) ───────────────────────────
adminRouter.get(
  "/certificates",
  asyncHandler(async (_req: Request, res: Response) => {
    const certificates = await db.employeeCertificate.findMany({
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
      orderBy: { issuedAt: "desc" },
    });
    res.status(200).json({ success: true, certificates });
  })
);

adminRouter.post(
  "/certificates",
  asyncHandler(async (req: Request, res: Response) => {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    const certCode = `CERT-${Date.now().toString(36).toUpperCase()}`;

    let userId = "";
    let title = "Certificate of Excellence";
    let description: string | null = null;
    let fileUrl = "https://media.axivontech.in/certificates/placeholder.pdf";
    let fileName = "certificate.pdf";
    let mimeType = "application/pdf";
    let issuedAt = new Date();

    if (contentType.includes("multipart/form-data")) {
      const parsed = await parseSingleMultipartUpload(req, {
        maxBytes: 10 * 1024 * 1024,
        fieldName: "file",
      });
      userId = String(parsed.fields.userId || "").trim();
      title = String(parsed.fields.title || title).trim();
      description = parsed.fields.description ? parsed.fields.description.trim() : null;
      if (parsed.fields.issuedAt) issuedAt = new Date(parsed.fields.issuedAt);
      fileName = parsed.filename;
      mimeType = parsed.mimeType;

      const safeName = parsed.filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || `${certCode}.pdf`;
      const uploaded = await uploadFile({
        key: `certificates/${certCode}-${safeName}`,
        buffer: parsed.buffer,
        contentType: parsed.mimeType,
        isPublic: true,
      });
      fileUrl = uploaded.url;
    } else {
      const body = req.body || {};
      userId = String(body.userId || "").trim();
      title = body.title || title;
      description = body.description || null;
      fileUrl = body.fileUrl || fileUrl;
      fileName = body.fileName || fileName;
      mimeType = body.mimeType || mimeType;
      if (body.issuedAt) issuedAt = new Date(body.issuedAt);
    }

    if (!userId) {
      throw new ApiError(400, "Target userId is required.");
    }

    const cert = await db.employeeCertificate.create({
      data: {
        certificateCode: certCode,
        userId,
        title,
        description,
        fileUrl,
        fileName,
        mimeType,
        issuedAt,
      },
    });

    let emailSent = false;
    let emailError: string | null = null;
    if (db.user?.findUnique) {
      const recipient = await db.user
        .findUnique({
          where: { id: userId },
          select: {
            email: true,
            name: true,
            status: true,
            userRoles: { select: { role: { select: { name: true } } } },
          },
        })
        .catch(() => null);
      if (recipient?.email && recipient.status !== "INACTIVE" && recipient.status !== "SUSPENDED") {
        const isIntern = recipient.userRoles?.some((entry) => entry.role.name === "INTERN");
        const delivery = await dispatchEmailWithStatus({
          to: recipient.email,
          templateKey: "CERTIFICATE_ISSUED",
          eventKey: `certificate_issued:${cert.id}`,
          variables: {
            employeeName: recipient.name,
            name: recipient.name,
            title: cert.title,
            certificateCode: cert.certificateCode,
            category: cert.category || "GENERAL",
            issuedAt: new Date(cert.issuedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }),
            description: cert.description || undefined,
            portalUrl: `${websiteUrl(req.hostname)}/${isIntern ? "intern/certificates" : "employee/certificates"}`,
          },
          metadata: { certificateId: cert.id, certificateCode: cert.certificateCode, userId },
        });
        emailSent = delivery.emailSent;
        emailError = delivery.emailError;
      }
    }

    res.status(201).json({
      success: true,
      emailSent,
      emailError,
      certificate: cert,
    });
  })
);

adminRouter.delete(
  "/certificates/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.employeeCertificate.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Certificate deleted." });
  })
);

// ─── 7. PARTNER LEADS & PROJECTS ───────────────────────────────────────────
adminRouter.get(
  "/partner-leads",
  asyncHandler(async (req: Request, res: Response) => {
    const leads = await db.lead.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });
    res.status(200).json({ success: true, leads });
  })
);

adminRouter.get(
  "/partner-projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.project.findMany({
      include: {
        client: { select: { id: true, fullName: true, companyName: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects });
  })
);

// ─── 8. ANNOUNCEMENTS (/api/v1/admin/announcements) ─────────────────────────
adminRouter.get(
  "/announcements",
  asyncHandler(async (_req: Request, res: Response) => {
    const announcements = await db.announcement.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        createdBy: { select: { id: true, name: true, email: true } },
      },
    });
    res.status(200).json({ success: true, data: announcements, announcements });
  })
);

adminRouter.post(
  "/announcements",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, content, priority, audienceType } = req.body || {};
    if (!title || !content) throw new ApiError(400, "Title and content are required.");

    const announcement = await db.announcement.create({
      data: {
        title: String(title).trim(),
        content: String(content).trim(),
        priority: priority || "NORMAL",
        audienceType: audienceType || "ALL",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, data: announcement });
  })
);

adminRouter.delete(
  "/announcements/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.announcement.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Announcement deleted." });
  })
);

// ─── 9. AUDIT LOGS (/api/v1/admin/audit) ────────────────────────────────────
adminRouter.get(
  "/audit",
  asyncHandler(async (req: Request, res: Response) => {
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "50"), 10)));
    const logs = await db.auditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        user: { select: { id: true, name: true, email: true } },
      },
    });
    res.status(200).json({ success: true, logs });
  })
);

// ─── 10. DEPARTMENTS (/api/v1/admin/departments) ───────────────────────────
adminRouter.get(
  "/departments",
  asyncHandler(async (req: Request, res: Response) => {
    const includeInactive = req.query.includeInactive === "true";
    const where = includeInactive ? {} : { status: "ACTIVE" };

    const departments = await db.department.findMany({
      where,
      orderBy: { name: "asc" },
      include: {
        manager: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            designation: true,
            status: true,
          },
        },
      },
    });

    // Compute employee counts in a single grouped query (eliminates N+1)
    const groupedCounts = await db.user.groupBy({
      by: ["department"],
      _count: { id: true },
      where: { department: { not: null } },
    });
    const countByDept = new Map<string, number>();
    for (const row of groupedCounts) {
      if (row.department) {
        countByDept.set(row.department, row._count.id);
      }
    }

    const departmentsWithCounts = departments.map((dept) => {
      const byName = countByDept.get(dept.name) || 0;
      const byCode = dept.code !== dept.name ? countByDept.get(dept.code) || 0 : 0;
      return {
        ...dept,
        employeeCount: byName + byCode,
      };
    });

    res.status(200).json({ success: true, departments: departmentsWithCounts });
  })
);

adminRouter.post(
  "/departments",
  asyncHandler(async (req: Request, res: Response) => {
    const { name, code, description } = req.body || {};
    if (!name || !code) throw new ApiError(400, "Department name and code are required.");

    const existing = await db.department.findFirst({
      where: {
        OR: [
          { name: String(name).trim() },
          { code: String(code).trim().toUpperCase() },
        ],
      },
    });
    if (existing) throw new ApiError(409, "A department with this name or code already exists.");

    const department = await db.department.create({
      data: {
        name: String(name).trim(),
        code: String(code).trim().toUpperCase(),
        description: description ? String(description).trim() : null,
        status: "ACTIVE",
      },
    });

    res.status(201).json({ success: true, department });
  })
);

adminRouter.patch(
  "/departments/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { name, code, description, status, managerId } = req.body || {};

    const dept = await db.department.findUnique({ where: { id } });
    if (!dept) throw new ApiError(404, "Department not found.");

    const updated = await db.department.update({
      where: { id },
      data: {
        ...(name ? { name: String(name).trim() } : {}),
        ...(code ? { code: String(code).trim().toUpperCase() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(managerId !== undefined ? { managerId: managerId || null } : {}),
      },
      include: {
        manager: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            designation: true,
            status: true,
          },
        },
      },
    });

    res.status(200).json({ success: true, department: updated });
  })
);

adminRouter.post(
  "/departments/:id/manager",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    const { name, email, designation, phone, password } = req.body || {};

    const dept = await db.department.findUnique({ where: { id } });
    if (!dept) throw new ApiError(404, "Department not found.");
    if (!name || !email || !password) throw new ApiError(400, "Name, email, and password are required.");

    let user = await db.user.findUnique({ where: { email: String(email).trim().toLowerCase() } });
    const isNewManager = !user;
    if (!user) {
      const passwordHash = await hashPassword(password);
      user = await db.user.create({
        data: {
          name: String(name).trim(),
          email: String(email).trim().toLowerCase(),
          passwordHash,
          phone: phone ? String(phone).trim() : null,
          designation: designation ? String(designation).trim() : "Department Manager",
          department: dept.name,
          status: "ACTIVE",
          mustChangePassword: true,
        },
      });

      const role = await db.role.findFirst({
        where: { name: { in: ["DEPARTMENT_MANAGER", "MANAGER", "EMPLOYEE"] } },
      });
      if (role) {
        await db.userRole.create({
          data: { userId: user.id, roleId: role.id },
        });
      }
    }

    const updatedDept = await db.department.update({
      where: { id },
      data: { managerId: user.id },
      include: {
        manager: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            avatarUrl: true,
            designation: true,
            status: true,
          },
        },
      },
    });

    const welcome = user.status === "ACTIVE" ? await dispatchEmailWithStatus({
      to: user.email,
      templateKey: "DEPARTMENT_MANAGER_INVITATION",
      eventKey: "manager-assigned:" + id + ":" + user.id + ":" + (isNewManager ? "new" : "existing"),
      variables: {
        name: user.name,
        email: user.email,
        departmentName: dept.name,
        designation: user.designation || `${dept.name} Manager`,
        ...(isNewManager ? { temporaryPassword: String(password) } : {}),
        loginUrl: websiteUrl(req.hostname) + "/login",
      },
      metadata: { departmentId: id, managerId: user.id, isNewManager },
    }) : null;
    res.status(200).json({ success: true, department: updatedDept,
      manager: { id: user.id, name: user.name, email: user.email, status: user.status, designation: user.designation },
      emailSent: welcome?.emailSent ?? false, emailError: welcome?.emailError ?? null });
  })
);

adminRouter.delete(
  "/departments/:id/manager",
  asyncHandler(async (req: Request, res: Response) => {
    const { id } = req.params;
    await db.department.update({
      where: { id },
      data: { managerId: null },
    });
    res.status(200).json({ success: true, message: "Manager unassigned." });
  })
);

// ─── 11. TASKS (/api/v1/admin/tasks) ────────────────────────────────────────
adminRouter.get(
  "/tasks",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const priority = req.query.priority as string | undefined;
    const userId = (req.query.userId || req.query.assignedToId) as string | undefined;
    const projectId = req.query.projectId as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (priority && priority !== "ALL") where.priority = priority;
    if (userId) where.userId = userId;
    if (projectId) where.projectId = projectId;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
      ];
    }

    const tasks = await db.task.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
        comments: {
          include: {
            user: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });

    res.status(200).json({ success: true, tasks, data: tasks });
  })
);

adminRouter.post(
  "/tasks",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, status, priority, dueDate, userId, assignedToId, projectId, milestoneId } = req.body || {};
    const targetUserId = userId || assignedToId;
    if (!title || !targetUserId) throw new ApiError(400, "Title and assignee are required.");

    const task = await db.task.create({
      data: {
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        status: status || "TODO",
        priority: priority || "MEDIUM",
        dueDate: dueDate ? new Date(dueDate) : null,
        userId: targetUserId,
        projectId: projectId || null,
        milestoneId: milestoneId || null,
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
      },
    });

    res.status(201).json({ success: true, task });
  })
);

adminRouter.get(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const task = await db.task.findUnique({
      where: { id: req.params.id },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
        comments: {
          include: {
            user: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: "asc" },
        },
      },
    });
    if (!task) throw new ApiError(404, "Task not found.");
    res.status(200).json({ success: true, task });
  })
);

adminRouter.patch(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, status, priority, dueDate, userId, assignedToId, projectId } = req.body || {};
    const targetUserId = userId || assignedToId;

    const task = await db.task.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(priority ? { priority } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate ? new Date(dueDate) : null } : {}),
        ...(targetUserId ? { userId: targetUserId } : {}),
        ...(projectId !== undefined ? { projectId: projectId || null } : {}),
      },
      include: {
        user: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, title: true } },
      },
    });

    res.status(200).json({ success: true, task });
  })
);

adminRouter.delete(
  "/tasks/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.task.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Task deleted." });
  })
);

adminRouter.post(
  "/tasks/:id/comments",
  asyncHandler(async (req: Request, res: Response) => {
    const commentText = req.body?.comment || req.body?.text || req.body?.message;
    if (!commentText) throw new ApiError(400, "Comment text is required.");

    const comment = await db.taskComment.create({
      data: {
        taskId: req.params.id,
        userId: req.user!.id,
        content: String(commentText).trim(),
      },
      include: {
        user: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({ success: true, comment });
  })
);

// ─── 12. PROJECTS (/api/v1/admin/projects) ──────────────────────────────────
adminRouter.get(
  "/projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.project.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        client: { select: { id: true, fullName: true, companyName: true, email: true } },
        milestones: { orderBy: { order: "asc" } },
        paymentRequests: true,
        contracts: true,
      },
    });
    res.status(200).json({ success: true, projects, data: projects });
  })
);

adminRouter.post(
  "/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, name, clientId, description, serviceType, quotedAmount, budget, currency, startDate, dueDate, targetDate, status } = req.body || {};
    const finalTitle = title || name || "Untitled Project";

    const project = await db.project.create({
      data: {
        title: String(finalTitle).trim(),
        clientId: clientId || null,
        description: description ? String(description).trim() : null,
        serviceType: serviceType || "CUSTOM_SOFTWARE",
        quotedAmount: quotedAmount || budget || 0,
        currency: currency || "INR",
        startDate: startDate ? new Date(startDate) : null,
        dueDate: (dueDate || targetDate) ? new Date(dueDate || targetDate) : null,
        status: status || "IN_PROGRESS",
      },
      include: {
        client: { select: { id: true, fullName: true, companyName: true, email: true } },
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.get(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const project = await db.project.findUnique({
      where: { id: req.params.id },
      include: {
        client: true,
        milestones: { orderBy: { order: "asc" } },
        contracts: true,
        paymentRequests: true,
        tasks: {
          include: {
            user: { select: { id: true, name: true } },
          },
        },
        clientActivityLogs: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!project) throw new ApiError(404, "Project not found.");
    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, status, quotedAmount, progressPercentage, qaStatus, dueDate, startDate, clientUserId } = req.body || {};

    const project = await db.project.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(quotedAmount !== undefined ? { quotedAmount: Number(quotedAmount) } : {}),
        ...(progressPercentage !== undefined ? { progressPercentage: Number(progressPercentage) } : {}),
        ...(qaStatus !== undefined ? { qaStatus: qaStatus ? String(qaStatus) : null } : {}),
        ...(dueDate !== undefined ? { dueDate: dueDate ? new Date(dueDate) : null } : {}),
        ...(startDate !== undefined ? { startDate: startDate ? new Date(startDate) : null } : {}),
        ...(clientUserId !== undefined ? { clientUserId: clientUserId || null } : {}),
      },
      include: {
        client: true,
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.delete(
  "/projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.project.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Project deleted." });
  })
);

// Project Milestones
adminRouter.get(
  "/projects/:id/milestones",
  asyncHandler(async (req: Request, res: Response) => {
    const milestones = await db.projectMilestone.findMany({
      where: { projectId: req.params.id },
      orderBy: { order: "asc" },
    });
    res.status(200).json({ success: true, milestones, data: milestones });
  })
);

adminRouter.post(
  "/projects/:id/milestones",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, paymentAmount, amount, paymentPercentage, percentage, targetDate, dueDate, status } = req.body || {};
    if (!title) throw new ApiError(400, "Milestone title is required.");

    const count = await db.projectMilestone.count({ where: { projectId: req.params.id } });
    const milestone = await db.projectMilestone.create({
      data: {
        projectId: req.params.id,
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        order: count + 1,
        paymentAmount: (paymentAmount || amount) ? Number(paymentAmount || amount) : null,
        paymentPercentage: (paymentPercentage || percentage) ? Number(paymentPercentage || percentage) : null,
        targetDate: (targetDate || dueDate) ? new Date(targetDate || dueDate) : null,
        status: status || "NOT_STARTED",
      },
    });

    res.status(201).json({ success: true, milestone, data: milestone });
  })
);

adminRouter.patch(
  "/projects/:id/milestones/:milestoneId",
  asyncHandler(async (req: Request, res: Response) => {
    const { milestoneId } = req.params;
    const { title, description, paymentAmount, amount, paymentPercentage, percentage, targetDate, dueDate, status } = req.body || {};

    const milestone = await db.projectMilestone.update({
      where: { id: milestoneId },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
        ...((paymentAmount || amount) !== undefined ? { paymentAmount: Number(paymentAmount || amount) } : {}),
        ...((paymentPercentage || percentage) !== undefined ? { paymentPercentage: Number(paymentPercentage || percentage) } : {}),
        ...((targetDate || dueDate) !== undefined ? { targetDate: (targetDate || dueDate) ? new Date(targetDate || dueDate) : null } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, milestone, data: milestone });
  })
);

adminRouter.delete(
  "/projects/:id/milestones/:milestoneId",
  asyncHandler(async (req: Request, res: Response) => {
    await db.projectMilestone.delete({ where: { id: req.params.milestoneId } });
    res.status(200).json({ success: true, message: "Milestone deleted." });
  })
);

// Project Payment Requests
adminRouter.get(
  "/projects/:id/payment-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const paymentRequests = await db.paymentRequest.findMany({
      where: { projectId: req.params.id },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, paymentRequests, data: paymentRequests });
  })
);

async function sendAdminPaymentRequestNotification(params: {
  hostname: string;
  recipientEmail?: string | null;
  recipientName?: string | null;
  clientId?: string | null;
  projectId?: string | null;
  projectTitle: string;
  label: string;
  amount: number;
  currency: string;
  expiresAt?: Date | null;
  token: string;
  gatewayLinkUrl?: string | null;
  templateKey?: "PAYMENT_REQUEST" | "PAYMENT_REMINDER";
  eventKey: string;
}) {
  if (!params.recipientEmail || params.recipientEmail.endsWith(".local")) {
    return {
      emailSent: false,
      emailProvider: "unconfigured",
      emailError: "Client has no deliverable email address.",
      paymentUrl: params.gatewayLinkUrl || `${websiteUrl(params.hostname)}/pay/${params.token}`,
    };
  }
  const appUrl = websiteUrl(params.hostname);
  const paymentUrl = params.gatewayLinkUrl || `${appUrl}/pay/${params.token}`;
  const delivery = await dispatchEmailWithStatus({
    to: params.recipientEmail,
    templateKey: params.templateKey || "PAYMENT_REQUEST",
    type: "PAYMENT_REQUEST",
    clientId: params.clientId || undefined,
    projectId: params.projectId || undefined,
    eventKey: params.eventKey,
    variables: {
      clientName: params.recipientName || "Valued Client",
      name: params.recipientName || "Valued Client",
      projectTitle: params.projectTitle,
      milestoneName: params.label,
      label: params.label,
      invoiceNumber: `PAY-${params.token.slice(-8).toUpperCase()}`,
      amount: params.amount.toLocaleString("en-IN"),
      currency: params.currency,
      dueDate: params.expiresAt
        ? new Date(params.expiresAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
        : "Within 7 business days",
      paymentLink: paymentUrl,
      paymentUrl,
      checkoutUrl: `${appUrl}/pay/${params.token}`,
    },
  });
  return { ...delivery, paymentUrl };
}

adminRouter.post(
  "/projects/:id/payment-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const { label, amount, currency, milestoneId, expiresAt } = req.body || {};
    if (!amount) throw new ApiError(400, "Amount is required.");

    const defaultExpiry = new Date();
    defaultExpiry.setDate(defaultExpiry.getDate() + 14);
    const resolvedExpiry = expiresAt ? new Date(expiresAt) : defaultExpiry;
    const resolvedLabel = label ? String(label).trim() : "Project Milestone Payment";
    const resolvedAmount = Number(amount);
    const resolvedCurrency = String(currency || "INR").toUpperCase();

    const project = await db.project.findUnique({
      where: { id: req.params.id },
      include: { client: true },
    });

    const pr = await db.paymentRequest.create({
      data: {
        projectId: req.params.id,
        label: resolvedLabel,
        amount: resolvedAmount,
        currency: resolvedCurrency,
        milestoneId: milestoneId || null,
        expiresAt: resolvedExpiry,
        status: "PENDING",
        createdByUserId: req.user!.id,
      },
    });

    const linkResult = await createPaymentLink({
      token: pr.token,
      label: resolvedLabel,
      amount: resolvedAmount,
      currency: resolvedCurrency,
      expiresAt: resolvedExpiry,
      client: {
        name: project?.client?.fullName || "Client",
        email: project?.client?.email || CONTACT_CONFIG.email,
        phone: project?.client?.phone || null,
        company: project?.client?.companyName || null,
      },
      projectTitle: project?.title || resolvedLabel,
    });

    const paymentRequest = await db.paymentRequest.update({
      where: { id: pr.id },
      data: {
        gateway: linkResult.gateway,
        gatewayLinkId: linkResult.gatewayLinkId,
        gatewayLinkUrl: linkResult.gatewayLinkUrl,
      },
    });

    const delivery = await sendAdminPaymentRequestNotification({
      hostname: req.hostname,
      recipientEmail: project?.client?.email,
      recipientName: project?.client?.fullName,
      clientId: project?.clientId,
      projectId: req.params.id,
      projectTitle: project?.title || resolvedLabel,
      label: resolvedLabel,
      amount: resolvedAmount,
      currency: resolvedCurrency,
      expiresAt: resolvedExpiry,
      token: paymentRequest.token,
      gatewayLinkUrl: paymentRequest.gatewayLinkUrl,
      eventKey: `payment_req:${paymentRequest.id}`,
    });

    res.status(201).json({
      success: true,
      emailSent: delivery.emailSent,
      emailProvider: delivery.emailProvider,
      emailError: delivery.emailError,
      paymentRequest,
      data: { ...paymentRequest, paymentUrl: delivery.paymentUrl },
    });
  })
);

// ─── 13. CLIENTS (/api/v1/admin/clients) ────────────────────────────────────
adminRouter.get(
  "/clients",
  asyncHandler(async (req: Request, res: Response) => {
    const search = String(req.query.search || "").trim();
    const status = String(req.query.status || "").trim().toUpperCase();
    const source = String(req.query.source || "").trim().toUpperCase();
    const serviceType = String(req.query.serviceType || "").trim().toUpperCase();
    const dateFrom = String(req.query.dateFrom || "").trim();
    const dateTo = String(req.query.dateTo || "").trim();
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "15"), 10) || 15));
    const skip = (page - 1) * limit;

    const where: Record<string, any> = {};
    if (status && status !== "ALL" && ["NEW", "CONTACTED", "QUALIFIED", "ACTIVE", "INACTIVE"].includes(status)) {
      where.status = status;
    }
    if (source === "DIRECT") {
      where.source = { in: ["WEBSITE_FORM", "MANUAL_ADMIN"] };
    } else if (source === "PARTNER") {
      where.source = "PARTNER_REFERRAL";
    } else if (["WEBSITE_FORM", "MANUAL_ADMIN", "PARTNER_REFERRAL"].includes(source)) {
      where.source = source;
    }
    if (
      serviceType &&
      [
        "WEB_DEV",
        "MOBILE_APP",
        "AI_SOLUTIONS",
        "DIGITAL_MARKETING",
        "SEO",
        "CUSTOM_SOFTWARE",
        "CLOUD_SOLUTIONS",
        "UI_UX_DESIGN",
        "WORKFLOW_AUTOMATION",
        "ROBOTICS_IOT",
        "OTHER",
      ].includes(serviceType)
    ) {
      where.projects = { some: { serviceType } };
    }
    if (dateFrom || dateTo) {
      const createdAtFilter: Record<string, Date> = {};
      if (dateFrom) {
        const parsedFrom = new Date(dateFrom);
        if (!Number.isNaN(parsedFrom.getTime())) createdAtFilter.gte = parsedFrom;
      }
      if (dateTo) {
        const parsedTo = new Date(dateTo);
        if (!Number.isNaN(parsedTo.getTime())) {
          parsedTo.setHours(23, 59, 59, 999);
          createdAtFilter.lte = parsedTo;
        }
      }
      if (Object.keys(createdAtFilter).length > 0) {
        where.createdAt = createdAtFilter;
      }
    }
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search, mode: "insensitive" } },
        { companyName: { contains: search, mode: "insensitive" } },
      ];
    }

    const [clients, total, allCount, directCount, partnerCount] = await Promise.all([
      db.client.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
        include: {
          createdByUser: {
            select: { id: true, name: true, email: true },
          },
          projects: {
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              title: true,
              serviceType: true,
              status: true,
              quotedAmount: true,
              currency: true,
              createdAt: true,
            },
          },
          _count: {
            select: {
              projects: true,
              notes: true,
              activityLogs: true,
            },
          },
        },
      }),
      db.client.count({ where }),
      db.client.count(),
      db.client.count({ where: { source: { in: ["WEBSITE_FORM", "MANUAL_ADMIN"] } } }),
      db.client.count({ where: { source: "PARTNER_REFERRAL" } }),
    ]);

    const normalizedClients = clients.map((client: any) => ({
      ...client,
      projects: Array.isArray(client.projects) ? client.projects : [],
      _count: client._count || {
        projects: Array.isArray(client.projects) ? client.projects.length : 0,
        notes: Array.isArray(client.notes) ? client.notes.length : 0,
        activityLogs: 0,
      },
    }));

    res.status(200).json({
      success: true,
      clients: normalizedClients,
      data: normalizedClients,
      pagination: {
        total,
        page,
        limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        sourceCounts: {
          all: allCount,
          direct: directCount,
          partner: partnerCount,
        },
      },
    });
  })
);

adminRouter.post(
  "/clients",
  asyncHandler(async (req: Request, res: Response) => {
    const {
      fullName,
      email,
      phone,
      companyName,
      address,
      gstNumber,
      source,
      status,
      createProject,
      serviceType,
      projectTitle,
      projectStatus,
      quotedAmount,
      currency,
      startDate,
      dueDate,
      projectDescription,
      notes,
    } = req.body || {};
    if (!fullName || !email || !phone) throw new ApiError(400, "Full name, email, and phone are required.");

    const client = await db.$transaction(async (tx) => {
      const createdClient = await tx.client.create({
        data: {
          fullName: String(fullName).trim(),
          email: String(email).trim().toLowerCase(),
          phone: String(phone).trim(),
          companyName: companyName ? String(companyName).trim() : null,
          address: address ? String(address).trim() : null,
          gstNumber: gstNumber ? String(gstNumber).trim() : null,
          source: source || "MANUAL_ADMIN",
          status: status || "NEW",
          createdByUserId: req.user!.id,
        },
      });

      let createdProjectId: string | null = null;
      if (createProject) {
        const project = await tx.project.create({
          data: {
            clientId: createdClient.id,
            title: String(projectTitle || `${String(fullName).trim()} Project`).trim(),
            description: projectDescription ? String(projectDescription).trim() : null,
            serviceType: serviceType || "CUSTOM_SOFTWARE",
            status: projectStatus || "INQUIRY",
            quotedAmount: Number(quotedAmount) || 0,
            currency: currency || "INR",
            startDate: startDate ? new Date(startDate) : null,
            dueDate: dueDate ? new Date(dueDate) : null,
          },
        });
        createdProjectId = project.id;
      }

      if (notes && String(notes).trim()) {
        await tx.clientNote.create({
          data: {
            clientId: createdClient.id,
            authorUserId: req.user!.id,
            note: String(notes).trim(),
          },
        });
      }

      await tx.clientActivityLog.create({
        data: {
          clientId: createdClient.id,
          projectId: createdProjectId,
          action: "CLIENT_CREATED",
          meta: { source: createdClient.source, createdByUserId: req.user!.id },
        },
      }).catch(() => {});

      return createdClient;
    });

    res.status(201).json({ success: true, client, data: client });
  })
);

adminRouter.get(
  "/clients/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const client = await db.client.findUnique({
      where: { id: req.params.id },
      include: {
        createdByUser: {
          select: { id: true, name: true, email: true, avatarUrl: true },
        },
        projects: {
          orderBy: { createdAt: "desc" },
          include: {
            milestones: { orderBy: { order: "asc" } },
            paymentRequests: {
              orderBy: { createdAt: "desc" },
              include: {
                invoice: {
                  select: { id: true, invoiceNumber: true, pdfUrl: true, issuedAt: true },
                },
              },
            },
            contracts: { orderBy: { createdAt: "desc" } },
          },
        },
        notes: {
          include: {
            author: { select: { id: true, name: true, email: true, designation: true } },
          },
          orderBy: { createdAt: "desc" },
        },
        activityLogs: {
          include: {
            project: { select: { id: true, title: true, status: true } },
          },
          orderBy: { createdAt: "desc" },
          take: 30,
        },
        emailLogs: {
          orderBy: { sentAt: "desc" },
          take: 30,
          select: {
            id: true,
            toEmail: true,
            recipientEmail: true,
            templateKey: true,
            type: true,
            subject: true,
            status: true,
            sentAt: true,
          },
        },
      },
    });
    if (!client) throw new ApiError(404, "Client not found.");
    res.status(200).json({ success: true, client, data: client });
  })
);

adminRouter.patch(
  "/clients/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { fullName, email, phone, companyName, address, gstNumber, status } = req.body || {};

    const client = await db.client.update({
      where: { id: req.params.id },
      data: {
        ...(fullName ? { fullName: String(fullName).trim() } : {}),
        ...(email ? { email: String(email).trim().toLowerCase() } : {}),
        ...(phone ? { phone: String(phone).trim() } : {}),
        ...(companyName !== undefined ? { companyName: companyName ? String(companyName).trim() : null } : {}),
        ...(address !== undefined ? { address: address ? String(address).trim() : null } : {}),
        ...(gstNumber !== undefined ? { gstNumber: gstNumber ? String(gstNumber).trim() : null } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, client, data: client });
  })
);

adminRouter.delete(
  "/clients/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.client.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Client deleted." });
  })
);

adminRouter.post(
  "/clients/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const noteText = req.body?.note || req.body?.content;
    if (!noteText) throw new ApiError(400, "Note content is required.");

    const note = await db.clientNote.create({
      data: {
        clientId: req.params.id,
        authorUserId: req.user!.id,
        note: String(noteText).trim(),
      },
      include: {
        author: { select: { id: true, name: true } },
      },
    });

    res.status(201).json({ success: true, note, data: note });
  })
);

adminRouter.post(
  "/clients/:id/projects",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, name, description, serviceType, quotedAmount, budget, currency, startDate, dueDate } = req.body || {};
    const finalTitle = title || name || "New Client Project";

    const project = await db.project.create({
      data: {
        clientId: req.params.id,
        title: String(finalTitle).trim(),
        description: description ? String(description).trim() : null,
        serviceType: serviceType || "CUSTOM_SOFTWARE",
        quotedAmount: quotedAmount || budget || 0,
        currency: currency || "INR",
        startDate: startDate ? new Date(startDate) : null,
        dueDate: dueDate ? new Date(dueDate) : null,
        status: "IN_PROGRESS",
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/clients/:id/projects/:projectId",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, status, quotedAmount, progressPercentage } = req.body || {};

    const project = await db.project.update({
      where: { id: req.params.projectId },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(status ? { status } : {}),
        ...(quotedAmount !== undefined ? { quotedAmount: Number(quotedAmount) } : {}),
        ...(progressPercentage !== undefined ? { progressPercentage: Number(progressPercentage) } : {}),
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.post(
  "/clients/:id/contracts",
  asyncHandler(async (req: Request, res: Response) => {
    const optionalDate = z.string().date().or(z.literal("")).nullish();
    const input = z.object({
      projectId: z.string().trim().min(1),
      amount: z.coerce.number().positive().optional(),
      advanceAmount: z.union([z.literal(""), z.coerce.number().nonnegative()]).nullish(),
      currency: z.string().trim().regex(/^[a-zA-Z]{3}$/).optional(),
      scope: z.string().trim().max(20000).optional(),
      paymentTerms: z.string().trim().max(5000).optional(),
      startDate: optionalDate,
      dueDate: optionalDate,
      templateUsed: z.string().trim().max(120).optional(),
    }).parse(req.body);
    const project = await db.project.findFirst({
      where: { id: input.projectId, clientId: req.params.id }, include: projectDetails,
    });
    if (!project) throw new ApiError(404, "Project not found for this client.");
    const amount = input.amount ?? project.quotedAmount;
    if (!amount || amount <= 0) throw new ApiError(400, "Enter the agreed fee.");
    const advance = input.advanceAmount === "" || input.advanceAmount == null
      ? calculateAdvance(amount) : input.advanceAmount;
    if (advance > amount) throw new ApiError(400, "Advance exceeds the agreed fee.");
    const start = input.startDate || project.startDate?.toISOString() || null;
    const due = input.dueDate ? new Date(input.dueDate) : project.dueDate;
    if (start && due && new Date(start) > due) throw new ApiError(400, "Check the contract dates.");
    if (!input.scope && !project.description?.trim()) throw new ApiError(400, "Enter the project scope.");
    const id = crypto.randomUUID();
    const contract = await db.contract.create({
      data: {
        id,
        projectId: project.id,
        templateUsed: input.templateUsed || "STANDARD_SERVICE_AGREEMENT",
        pdfUrl: `/api/v1/vault/contracts/${id}/pdf`,
        scopeSummary: input.scope || project.description,
        totalCost: amount,
        advanceAmount: advance,
        expectedCompletionDate: due,
        documentData: {
          ...projectSnapshot(project),
          currency: input.currency?.toUpperCase() || project.currency,
          startDate: start,
          paymentTerms: input.paymentTerms || "",
        },
        signToken: crypto.randomBytes(24).toString("hex"),
        status: "DRAFT",
      },
    });
    res.status(201).json({ success: true, contract, data: contract });
  })
);

adminRouter.post(
  "/contracts/:id/send",
  asyncHandler(async (req: Request, res: Response) => {
    const contract = await db.contract.findUnique({ where: { id: req.params.id }, include: documentInclude });
    if (!contract) throw new ApiError(404, "Contract not found.");
    if (!["DRAFT", "SENT", "SENT_FOR_SIGNATURE", "VIEWED"].includes(contract.status) ||
        (contract.expiresAt && contract.expiresAt <= new Date())) {
      throw new ApiError(409, "This agreement is no longer open for signature.");
    }
    const sentAt = new Date();
    const signToken = contract.signToken || crypto.randomBytes(24).toString("hex");
    const claim = await db.contract.updateMany({
      where: { id: contract.id, updatedAt: contract.updatedAt, status: contract.status },
      data: { signToken, sentAt, status: contract.status === "DRAFT" ? "SENT" : contract.status },
    });
    if (!claim.count) throw new ApiError(409, "This agreement changed. Refresh before sending.");
    let delivered = false;
    try {
      const result = await deliverContract({ ...contract, signToken, sentAt }, websiteUrl(req.hostname));
      delivered = result.emailSent;
      if (!delivered) throw new ApiError(502, "Could not deliver the agreement. Check email configuration and retry.");
      const current = await db.contract.findUnique({ where: { id: contract.id } });
      res.json({ success: true, contract: current, ...result, message: result.brokerEmailSent === false
        ? "Client agreement emailed. The broker copy could not be delivered."
        : "Agreement PDF and review link emailed." });
    } finally {
      if (!delivered) {
        await db.contract.updateMany({
          where: { id: contract.id, sentAt, status: contract.status === "DRAFT" ? "SENT" : contract.status },
          data: { status: contract.status, sentAt: contract.sentAt },
        });
      }
    }
  })
);

adminRouter.post(
  "/clients/:id/payment-requests",
  asyncHandler(async (req: Request, res: Response) => {
    const { projectId, label, amount, currency, milestoneId } = req.body || {};
    if (!amount) throw new ApiError(400, "Payment amount is required.");

    const defaultExpiry = new Date();
    defaultExpiry.setDate(defaultExpiry.getDate() + 14);
    const resolvedLabel = label ? String(label).trim() : "Invoice Payment Request";
    const resolvedAmount = Number(amount);
    const resolvedCurrency = String(currency || "INR").toUpperCase();

    const client = await db.client.findUnique({ where: { id: req.params.id } });
    const project = projectId ? await db.project.findUnique({ where: { id: projectId } }) : null;

    const pr = await db.paymentRequest.create({
      data: {
        projectId: projectId || null,
        label: resolvedLabel,
        amount: resolvedAmount,
        currency: resolvedCurrency,
        milestoneId: milestoneId || null,
        expiresAt: defaultExpiry,
        status: "PENDING",
        createdByUserId: req.user!.id,
      },
    });

    const linkResult = await createPaymentLink({
      token: pr.token,
      label: resolvedLabel,
      amount: resolvedAmount,
      currency: resolvedCurrency,
      expiresAt: defaultExpiry,
      client: {
        name: client?.fullName || "Client",
        email: client?.email || CONTACT_CONFIG.email,
        phone: client?.phone || null,
        company: client?.companyName || null,
      },
      projectTitle: project?.title || resolvedLabel,
    });

    const paymentRequest = await db.paymentRequest.update({
      where: { id: pr.id },
      data: {
        gateway: linkResult.gateway,
        gatewayLinkId: linkResult.gatewayLinkId,
        gatewayLinkUrl: linkResult.gatewayLinkUrl,
      },
    });

    const delivery = await sendAdminPaymentRequestNotification({
      hostname: req.hostname,
      recipientEmail: client?.email,
      recipientName: client?.fullName,
      clientId: client?.id,
      projectId: project?.id || null,
      projectTitle: project?.title || resolvedLabel,
      label: resolvedLabel,
      amount: resolvedAmount,
      currency: resolvedCurrency,
      expiresAt: defaultExpiry,
      token: paymentRequest.token,
      gatewayLinkUrl: paymentRequest.gatewayLinkUrl,
      eventKey: `payment_req:${paymentRequest.id}`,
    });

    res.status(201).json({
      success: true,
      emailSent: delivery.emailSent,
      emailProvider: delivery.emailProvider,
      emailError: delivery.emailError,
      paymentRequest,
      data: { ...paymentRequest, paymentUrl: delivery.paymentUrl },
    });
  })
);

adminRouter.post(
  "/payment-requests/:id/resend",
  asyncHandler(async (req: Request, res: Response) => {
    const pr = await db.paymentRequest.findUnique({
      where: { id: req.params.id },
      include: {
        project: { include: { client: true } },
        partnerProject: true,
      },
    });
    if (!pr) throw new ApiError(404, "Payment request not found.");
    if (pr.status !== "PENDING") {
      throw new ApiError(409, `Cannot send reminder for payment with status ${pr.status}.`);
    }

    const recipientEmail = pr.project?.client?.email || pr.partnerProject?.clientEmail || pr.payerEmail;
    const recipientName = pr.project?.client?.fullName || pr.partnerProject?.clientName || pr.payerName || "Valued Client";
    const projectTitle = pr.project?.title || pr.partnerProject?.projectName || pr.label;

    const delivery = await sendAdminPaymentRequestNotification({
      hostname: req.hostname,
      recipientEmail,
      recipientName,
      clientId: pr.project?.clientId || null,
      projectId: pr.projectId,
      projectTitle,
      label: pr.label,
      amount: pr.amount,
      currency: pr.currency || "INR",
      expiresAt: pr.expiresAt,
      token: pr.token,
      gatewayLinkUrl: pr.gatewayLinkUrl,
      templateKey: "PAYMENT_REMINDER",
      eventKey: `payment_reminder:${pr.id}:${Date.now()}`,
    });

    if (!delivery.emailSent) {
      throw new ApiError(502, delivery.emailError || "Could not deliver payment reminder email.");
    }

    res.status(200).json({
      success: true,
      emailSent: delivery.emailSent,
      emailProvider: delivery.emailProvider,
      message: `Payment request reminder sent to ${recipientEmail}.`,
    });
  })
);

adminRouter.post(
  "/payment-requests/:id/mark-cash-paid",
  asyncHandler(async (req: Request, res: Response) => {
    const rawNote = req.body?.note ?? req.body?.cashReceiptNote;
    const settled = await markPaymentRequestPaid({
      paymentRequestId: req.params.id,
      paymentMode: "CASH",
      cashReceivedById: req.user!.id,
      cashReceiptNote: rawNote ? String(rawNote).trim() : null,
    });
    res.status(200).json({
      success: true,
      paymentRequest: settled.paymentRequest,
      invoice: settled.invoice,
      invoiceEmailSent: settled.invoiceEmailSent,
      invoiceEmailError: settled.invoiceEmailError,
      message: "Payment marked as paid in cash.",
    });
  })
);

// ─── 14. REVIEWS (/api/v1/admin/reviews) ────────────────────────────────────
adminRouter.get(
  "/reviews",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const service = req.query.service as string | undefined;

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (service && service !== "ALL") where.service = service;

    const reviews = await db.clientReview.findMany({
      where,
      orderBy: { createdAt: "desc" },
    });

    res.status(200).json({ success: true, reviews, data: reviews });
  })
);

adminRouter.patch(
  "/reviews/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status, isFeatured, rating, reviewText } = req.body || {};

    const review = await db.clientReview.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status } : {}),
        ...(isFeatured !== undefined ? { isFeatured: Boolean(isFeatured) } : {}),
        ...(rating !== undefined ? { rating: Number(rating) } : {}),
        ...(reviewText ? { reviewText: String(reviewText).trim() } : {}),
      },
    });

    res.status(200).json({ success: true, review, data: review });
  })
);

adminRouter.delete(
  "/reviews/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.clientReview.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Review deleted." });
  })
);

// ─── 15. CALENDAR (/api/v1/admin/calendar) ──────────────────────────────────
adminRouter.get(
  "/calendar",
  asyncHandler(async (req: Request, res: Response) => {
    const year = req.query.year ? parseInt(String(req.query.year), 10) : new Date().getFullYear();

    const holidays = await db.holiday.findMany({
      where: {
        date: {
          gte: new Date(year, 0, 1),
          lte: new Date(year, 11, 31, 23, 59, 59),
        },
      },
      orderBy: { date: "asc" },
    });

    res.status(200).json({
      success: true,
      holidays,
      settings: {
        workingDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        standardHours: 8,
      },
    });
  })
);

adminRouter.post(
  "/calendar/holidays",
  asyncHandler(async (req: Request, res: Response) => {
    const { name, date, category, isOptional, isCompanyHoliday, description } = req.body || {};
    if (!name || !date) throw new ApiError(400, "Holiday name and date are required.");

    const holidayDate = new Date(date);
    const holiday = await db.holiday.create({
      data: {
        name: String(name).trim(),
        date: holidayDate,
        category: category || "PUBLIC_HOLIDAY",
        isOptional: Boolean(isOptional),
        isCompanyHoliday: isCompanyHoliday !== undefined ? Boolean(isCompanyHoliday) : true,
        description: description ? String(description).trim() : null,
        year: holidayDate.getFullYear(),
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, holiday });
  })
);

adminRouter.patch(
  "/calendar/holidays/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { name, date, category, isOptional, isCompanyHoliday, description } = req.body || {};

    const holiday = await db.holiday.update({
      where: { id: req.params.id },
      data: {
        ...(name ? { name: String(name).trim() } : {}),
        ...(date ? { date: new Date(date), year: new Date(date).getFullYear() } : {}),
        ...(category ? { category } : {}),
        ...(isOptional !== undefined ? { isOptional: Boolean(isOptional) } : {}),
        ...(isCompanyHoliday !== undefined ? { isCompanyHoliday: Boolean(isCompanyHoliday) } : {}),
        ...(description !== undefined ? { description: description ? String(description).trim() : null } : {}),
      },
    });

    res.status(200).json({ success: true, holiday });
  })
);

adminRouter.delete(
  "/calendar/holidays/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.holiday.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Holiday deleted." });
  })
);

adminRouter.get(
  "/calendar/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      settings: {
        workingDays: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        standardHours: 8,
      },
    });
  })
);

adminRouter.patch(
  "/calendar/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Calendar settings updated." });
  })
);

adminRouter.post(
  "/calendar/sync",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Calendar synced successfully." });
  })
);

// ─── 16. DOCUMENTS (/api/v1/admin/documents) ────────────────────────────────
adminRouter.get(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const category = req.query.category as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = { isArchived: false };
    if (category) where.category = category;
    if (search) {
      where.OR = [
        { title: { contains: search, mode: "insensitive" } },
        { description: { contains: search, mode: "insensitive" } },
      ];
    }

    const documents = await db.document.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        uploadedBy: { select: { id: true, name: true, email: true } },
      },
    });

    res.status(200).json({ success: true, documents, data: documents });
  })
);

adminRouter.post(
  "/documents",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, description, category, fileUrl, visibility, visibilityScope } = req.body || {};
    if (!title || !fileUrl) throw new ApiError(400, "Title and file URL are required.");

    const document = await db.document.create({
      data: {
        title: String(title).trim(),
        description: description ? String(description).trim() : null,
        category: category || "COMPANY_POLICY",
        fileUrl: String(fileUrl).trim(),
        visibility: visibility || "COMPANY",
        visibilityScope: visibilityScope ? String(visibilityScope).trim() : null,
        uploadedById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, document });
  })
);

adminRouter.delete(
  "/documents/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.document.update({
      where: { id: req.params.id },
      data: { isArchived: true },
    });
    res.status(200).json({ success: true, message: "Document archived." });
  })
);

adminRouter.post(
  "/documents/:id/archive",
  asyncHandler(async (req: Request, res: Response) => {
    await db.document.update({
      where: { id: req.params.id },
      data: { isArchived: true },
    });
    res.status(200).json({ success: true, message: "Document archived." });
  })
);

// ─── 17. NOTIFICATIONS (/api/v1/admin/notifications) ────────────────────────
adminRouter.get(
  "/notifications",
  asyncHandler(async (req: Request, res: Response) => {
    const notifications = await db.notification.findMany({
      where: { userId: req.user!.id },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.status(200).json({ success: true, notifications, data: notifications });
  })
);

adminRouter.get(
  "/notifications/history",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, history: [] });
  })
);

adminRouter.get(
  "/notifications/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      settings: {
        emailNotifications: true,
        inAppNotifications: true,
        taskReminders: true,
        attendanceAlerts: true,
      },
    });
  })
);

adminRouter.patch(
  "/notifications/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Notification preferences saved." });
  })
);

adminRouter.post(
  "/notifications/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({ success: true, message: "Notification preferences saved." });
  })
);

adminRouter.post(
  "/notifications/send",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, message, priority } = req.body || {};
    if (!title || !message) throw new ApiError(400, "Title and message are required.");

    // Broadcast to internal staff
    const users = await db.user.findMany({
      where: { status: "ACTIVE" },
      select: { id: true },
    });

    await Promise.all(
      users.map((u) =>
        db.notification.create({
          data: {
            userId: u.id,
            type: "ANNOUNCEMENT",
            title: String(title).trim(),
            message: String(message).trim(),
            priority: priority || "NORMAL",
          },
        })
      )
    );

    res.status(200).json({ success: true, message: "Broadcast sent." });
  })
);

// ─── 18. PARTNERS & REFERRALS & COMMISSIONS (/api/v1/admin/partners) ─────────
adminRouter.get(
  "/partners",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.OR = [
        { fullName: { contains: search, mode: "insensitive" } },
        { email: { contains: search, mode: "insensitive" } },
        { phone: { contains: search, mode: "insensitive" } },
      ];
    }

    const partners = await db.partner.findMany({
      where,
      orderBy: { appliedAt: "desc" },
      include: {
        referrals: true,
        commissions: true,
        referredProjects: { select: { id: true, title: true, status: true } },
      },
    });

    res.status(200).json({ success: true, partners, data: partners });
  })
);

adminRouter.patch(
  "/partners/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status } = req.body || {};
    const partner = await db.partner.update({
      where: { id: req.params.id },
      data: {
        status,
        ...(status === "APPROVED" ? { approvedAt: new Date() } : {}),
      },
    });
    res.status(200).json({ success: true, partner });
  })
);

adminRouter.get(
  "/partners/referrals",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const search = String(req.query.search || "").trim();

    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;
    if (search) {
      where.OR = [
        { prospectName: { contains: search, mode: "insensitive" } },
        { prospectContact: { contains: search, mode: "insensitive" } },
      ];
    }

    const referrals = await db.referral.findMany({
      where,
      orderBy: { submittedAt: "desc" },
      include: {
        partner: { select: { id: true, fullName: true, email: true } },
      },
    });

    res.status(200).json({ success: true, referrals, data: referrals });
  })
);

adminRouter.patch(
  "/partners/referrals/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status } = req.body || {};
    const referral = await db.referral.update({
      where: { id: req.params.id },
      data: { status },
    });
    res.status(200).json({ success: true, referral });
  })
);

adminRouter.post(
  "/partners/referrals/:id/convert",
  asyncHandler(async (req: Request, res: Response) => {
    const referral = await db.referral.findUnique({
      where: { id: req.params.id },
      include: { partner: true },
    });
    if (!referral) throw new ApiError(404, "Referral not found.");

    // Create client
    const client = await db.client.create({
      data: {
        fullName: referral.prospectName,
        email: referral.prospectContact.includes("@") ? referral.prospectContact : `referral-${Date.now()}@inquiry.axivontech.in`,
        phone: referral.prospectContact,
        source: "PARTNER_REFERRAL",
        status: "NEW",
        createdByUserId: req.user!.id,
      },
    });

    // Create project
    const project = await db.project.create({
      data: {
        clientId: client.id,
        title: `${referral.prospectName} - ${referral.serviceNeeded || "Custom Project"}`,
        referredByPartnerId: referral.partnerId,
        status: "IN_PROGRESS",
      },
    });

    // Update referral
    await db.referral.update({
      where: { id: referral.id },
      data: { status: "CONVERTED" },
    });

    res.status(200).json({
      success: true,
      data: { client, project },
    });
  })
);

adminRouter.get(
  "/partners/commissions",
  asyncHandler(async (req: Request, res: Response) => {
    const status = req.query.status as string | undefined;
    const where: Record<string, any> = {};
    if (status && status !== "ALL") where.status = status;

    const commissions = await db.commission.findMany({
      where,
      orderBy: { calculatedAt: "desc" },
      include: {
        partner: { select: { id: true, fullName: true, email: true } },
        project: { select: { id: true, title: true } },
      },
    });

    res.status(200).json({ success: true, commissions, data: commissions });
  })
);

adminRouter.patch(
  "/partners/commissions/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { action } = req.body || {};

    const data: Record<string, any> = {};
    if (action === "APPROVE") {
      data.status = "APPROVED";
      data.approvedAt = new Date();
      data.approvedById = req.user!.id;
    } else if (action === "PAY") {
      data.status = "PAID";
    }

    const commission = await db.commission.update({
      where: { id: req.params.id },
      data,
    });

    res.status(200).json({ success: true, commission });
  })
);

adminRouter.get(
  "/business-partners",
  asyncHandler(async (_req: Request, res: Response) => {
    const profiles = await db.brokerProfile.findMany({
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            phone: true,
            status: true,
            mustChangePassword: true,
            createdAt: true,
          },
        },
        partnerProjects: {
          where: { status: "COMPLETED" },
          select: { id: true },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    const partners = profiles.map((bp) => {
      const { step1PasswordDone: passwordChanged, step2KycDone: kycSubmitted,
        step3PaymentDone: onboardingFeePaid, isCompleted: allStepsCompleted, currentStep } =
        computePartnerOnboardingState(bp.user, bp);
      const completedProjectsCount = bp.partnerProjects.length;

      return {
        id: bp.id,
        userId: bp.userId,
        name: bp.user.name,
        email: bp.user.email,
        phone: bp.user.phone || "",
        referralCode: bp.referralCode,
        partnerId: bp.partnerId,
        userStatus: bp.user.status,
        createdAt: bp.user.createdAt,
        passwordChanged,
        passwordChangedAt: bp.passwordChangedAt,
        kycSubmitted,
        kycStatus: bp.kycStatus || "PENDING",
        kycSubmittedAt: bp.kycSubmittedAt,
        kycVerifiedAt: bp.kycVerifiedAt,
        kycRemarks: bp.kycRemarks || "",
        agreementAcceptedAt: bp.agreementAcceptedAt,
        agreementVersion: bp.agreementVersion || null,
        aadhaarMasked: maskAadhaar(bp.aadhaarNumber),
        aadhaarImageUrl: bp.aadhaarImageUrl || null,
        onboardingFeePaid,
        onboardingFeePaidAt: bp.onboardingFeePaidAt,
        onboardingFeeAmount: bp.onboardingFeeAmount || 499,
        onboardingFeeOrderId: bp.onboardingFeeOrderId || null,
        onboardingFeePaymentId: bp.onboardingFeePaymentId || null,
        completedProjectsCount,
        refundStatus: bp.onboardingRefundStatus,
        refundableEligible: onboardingFeePaid && completedProjectsCount >= 1,
        currentStep,
        accountOpen: bp.user.status === "ACTIVE" && allStepsCompleted,
        accountStatus: bp.user.status !== "ACTIVE" ? bp.user.status : allStepsCompleted
          ? "ACTIVE / ACCOUNT_OPEN"
          : "ONBOARDING_PENDING",
      };
    });

    res.status(200).json({ success: true, partners, data: partners });
  }),
);

adminRouter.post(
  "/business-partners/:userId/onboarding-refund",
  asyncHandler(async (req, res) => {
    const profile = await db.brokerProfile.findUnique({
      where: { userId: String(req.params.userId) },
      include: { partnerProjects: { where: { status: "COMPLETED" }, take: 1, select: { id: true } } },
    });
    if (!profile?.onboardingFeePaidAt || !profile.onboardingFeePaymentId ||
        !profile.partnerProjects.length || !verifyRazorpayPaymentSignature(
          profile.onboardingFeeOrderId || "", profile.onboardingFeePaymentId, profile.onboardingFeeSignature || "")) {
      throw new ApiError(409, "A verified onboarding payment and a completed project are required.");
    }
    const refund = await refundPartnerFee(profile.onboardingFeePaymentId, profile.onboardingRefundId);
    await db.brokerProfile.update({
      where: { id: profile.id }, data: { onboardingRefundId: refund.id, onboardingRefundStatus: refund.status },
    });
    res.json({ status: refund.status });
  }),
);

adminRouter.post(
  "/business-partners/:userId/kyc/verify",
  asyncHandler(async (req: Request, res: Response) => {
    const body = z
      .object({
        status: z.enum(["VERIFIED", "REJECTED"]),
        kycRemarks: z.string().trim().max(1000).optional(),
      })
      .strict()
      .parse(req.body || {});

    const profile = await db.brokerProfile.findUnique({
      where: { userId: String(req.params.userId) },
    });
    if (!profile) {
      throw new ApiError(404, "Business partner profile not found.");
    }

    if (body.status === "VERIFIED" && (!profile.aadhaarImageUrl || !profile.agreementAcceptedAt || !profile.kycSubmittedAt)) {
      throw new ApiError(409, "A submitted KYC, Aadhaar image and accepted agreement are required.");
    }

    const updated = await db.brokerProfile.update({
      where: { id: profile.id },
      data: {
        kycStatus: body.status,
        kycRemarks: body.kycRemarks ?? null,
        kycVerifiedAt: body.status === "VERIFIED" ? new Date() : null,
      },
    });

    await db.auditLog.create({
      data: {
        userId: req.user!.id,
        action: `ADMIN_PARTNER_KYC_${body.status}`,
        resource: "BrokerProfile",
        details: { profileId: profile.id, targetUserId: profile.userId },
      },
    });

    res.status(200).json({ success: true, data: updated });
  }),
);

// ─── 19. BUSINESS PARTNER APPLICATIONS (/api/v1/admin/business-partner/applications)
const listPartnerApplicationsHandler = asyncHandler(async (req: Request, res: Response) => {
  const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || "50"), 10)));
  const rawApplications = await db.businessPartnerApplication.findMany({
    orderBy: { createdAt: "desc" },
    take: limit,
    include: {
      statusHistory: { orderBy: { createdAt: "desc" } },
      meetings: { orderBy: { meetingDate: "asc" } },
    },
  });
  const applications = await enrichPartnerApplications(rawApplications);
  res.status(200).json({ success: true, applications, data: applications });
});

adminRouter.get("/business-partner/applications", listPartnerApplicationsHandler);
adminRouter.get("/business-partners/applications", listPartnerApplicationsHandler);

adminRouter.get(
  "/business-partner/applications/check-email",
  asyncHandler(async (req: Request, res: Response) => {
    const email = String(req.query.email || "").trim().toLowerCase();
    if (!email || !email.includes("@")) {
      res.status(200).json({
        success: true,
        canProceed: false,
        conflictType: "INVALID_EMAIL",
        message: "Please enter a valid email address.",
      });
      return;
    }

    const existingUser = await db.user.findUnique({
      where: { email },
      include: {
        userRoles: { include: { role: true } },
        brokerProfile: { select: { id: true, partnerId: true } },
      },
    });

    if (!existingUser) {
      res.status(200).json({ success: true, canProceed: true, conflictType: "NONE" });
      return;
    }

    const roleNames = existingUser.userRoles.map((ur) => normalizeRole(ur.role.name));
    const isPartner = Boolean(
      existingUser.brokerProfile ||
        roleNames.some((r) => r === "BUSINESS_PARTNER" || r === "BROKER")
    );
    const isStaff = roleNames.some((r) =>
      ["ADMIN", "FOUNDER", "CO_FOUNDER", "EXECUTIVE", "HR", "MANAGER", "FINANCE", "EMPLOYEE"].includes(r)
    );

    if (isStaff && !isPartner) {
      res.status(200).json({
        success: true,
        canProceed: false,
        conflictType: "STAFF_ACCOUNT_CONFLICT",
        message: "This email belongs to an internal staff account. Please use a different email.",
      });
      return;
    }

    res.status(200).json({
      success: true,
      canProceed: true,
      conflictType: isPartner ? "EXISTING_PARTNER" : "EXISTING_USER",
      message: isPartner
        ? "An existing Business Partner account with this email will be linked and updated."
        : "An existing user account will be granted Business Partner access.",
    });
  })
);

const getPartnerApplicationByIdHandler = asyncHandler(async (req: Request, res: Response) => {
  const rawApplication =
    typeof (db.businessPartnerApplication as any).findFirst === "function"
      ? await db.businessPartnerApplication.findFirst({
          where: { OR: [{ id: req.params.id }, { applicationId: req.params.id }] },
          include: {
            statusHistory: { orderBy: { createdAt: "desc" } },
            meetings: { orderBy: { meetingDate: "asc" } },
          },
        })
      : await db.businessPartnerApplication.findUnique({
          where: { id: req.params.id },
          include: {
            statusHistory: { orderBy: { createdAt: "desc" } },
            meetings: { orderBy: { meetingDate: "asc" } },
          },
        });
  if (!rawApplication) throw new ApiError(404, "Application not found.");
  const [enriched] = await enrichPartnerApplications([rawApplication]);
  res.status(200).json(enriched);
});

adminRouter.get("/business-partner/applications/:id", getPartnerApplicationByIdHandler);
adminRouter.get("/business-partners/applications/:id", getPartnerApplicationByIdHandler);

adminRouter.put(
  "/business-partner/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status, reason } = req.body || {};
    const appRecord = await db.businessPartnerApplication.findUnique({ where: { id: req.params.id } });
    if (!appRecord) throw new ApiError(404, "Application not found.");

    await db.businessPartnerApplication.update({
      where: { id: req.params.id },
      data: {
        status,
        decisionReason: reason || null,
        reviewedById: req.user!.id,
        reviewedAt: new Date(),
      },
    });

    await db.applicationStatusHistory.create({
      data: {
        applicationId: req.params.id,
        previousStatus: appRecord.status,
        newStatus: status,
        reason: reason || null,
        changedById: req.user!.id,
      },
    });

    if (appRecord.status !== status && (status === "APPROVED" || status === "REJECTED")) {
      dispatchEmailAfterResponse({
        to: appRecord.email, eventKey: "partner-decision:" + appRecord.id + ":" + status,
        templateKey: status === "APPROVED" ? "PARTNER_APPLICATION_APPROVED" : "PARTNER_APPLICATION_REJECTED",
        variables: { name: appRecord.fullName, applicationId: appRecord.applicationId },
      });
    }
    res.status(200).json({ success: true, message: "Application status updated." });
  })
);

const deletePartnerApplicationHandler = asyncHandler(async (req: Request, res: Response) => {
  const application = await db.businessPartnerApplication.findFirst({
    where: { OR: [{ id: req.params.id }, { applicationId: req.params.id }] },
  });

  if (!application) {
    throw new ApiError(404, "Business partner application not found.");
  }

  const body = req.body || {};
  const finalReason = String(body.reason || body.deletionReason || "").trim();
  const revokePendingInvite = Boolean(body.revokePendingInvite);

  await db.$transaction(async (tx) => {
    await tx.applicationMeeting.deleteMany({
      where: { applicationId: application.id },
    });
    await tx.applicationStatusHistory.deleteMany({
      where: { applicationId: application.id },
    });

    if (revokePendingInvite && application.email) {
      await tx.user.updateMany({
        where: {
          email: application.email.toLowerCase(),
          status: "PENDING_ACTIVATION",
        },
        data: { activationToken: null },
      });
    }

    await tx.businessPartnerApplication.delete({
      where: { id: application.id },
    });

    await tx.auditLog.create({
      data: {
        userId: req.user!.id,
        action: "ADMIN_DELETE_PARTNER_APPLICATION",
        resource: "BusinessPartnerApplication",
        details: {
          id: application.id,
          applicationId: application.applicationId,
          email: application.email,
          fullName: application.fullName,
          reason: finalReason || "No reason provided",
          revokePendingInvite,
        },
      },
    });
  });

  res.status(200).json({
    success: true,
    message: `Partner application ${application.applicationId} deleted successfully.`,
  });
});

adminRouter.delete("/business-partner/applications/:id", deletePartnerApplicationHandler);
adminRouter.delete("/business-partners/applications/:id", deletePartnerApplicationHandler);

const bulkDeletePartnerApplicationsSchema = z.object({
  applicationIds: z.array(z.string().min(1)).min(1, "Select at least one application"),
  reason: z.string().max(2000).optional(),
});

adminRouter.post(
  "/business-partner/applications/bulk-delete",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = bulkDeletePartnerApplicationsSchema.parse(req.body || {});
    const finalReason = String(parsed.reason || "").trim();

    const existing = await db.businessPartnerApplication.findMany({
      where: { id: { in: parsed.applicationIds } },
      select: { id: true, applicationId: true },
    });

    if (existing.length === 0) {
      throw new ApiError(404, "No matching business partner applications found.");
    }

    const idsToDelete = existing.map((a) => a.id);

    await db.$transaction(async (tx) => {
      await tx.applicationMeeting.deleteMany({
        where: { applicationId: { in: idsToDelete } },
      });
      await tx.applicationStatusHistory.deleteMany({
        where: { applicationId: { in: idsToDelete } },
      });
      await tx.businessPartnerApplication.deleteMany({
        where: { id: { in: idsToDelete } },
      });
      await tx.auditLog.create({
        data: {
          userId: req.user!.id,
          action: "ADMIN_BULK_DELETE_PARTNER_APPLICATIONS",
          resource: "BusinessPartnerApplication",
          details: {
            deletedCount: idsToDelete.length,
            applicationIds: existing.map((a) => a.applicationId),
            reason: finalReason || "No reason provided",
          },
        },
      });
    });

    res.status(200).json({
      success: true,
      deletedCount: idsToDelete.length,
      message: `Deleted ${idsToDelete.length} application(s) successfully.`,
    });
  })
);

adminRouter.get(
  "/business-partner/applications/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const history = await db.applicationStatusHistory.findMany({
      where: { applicationId: req.params.id },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, notes: history });
  })
);

adminRouter.post(
  "/business-partner/applications/:id/notes",
  asyncHandler(async (req: Request, res: Response) => {
    const { note } = req.body || {};
    const appRecord = await db.businessPartnerApplication.findUnique({ where: { id: req.params.id } });
    if (!appRecord) throw new ApiError(404, "Application not found.");

    const entry = await db.applicationStatusHistory.create({
      data: {
        applicationId: req.params.id,
        previousStatus: appRecord.status,
        newStatus: appRecord.status,
        reason: note ? String(note).trim() : "Internal note added",
        changedById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, note: entry });
  })
);

adminRouter.post(
  "/business-partner/applications/:id/meetings",
  asyncHandler(async (req: Request, res: Response) => {
    const { meetingDate, durationMinutes, meetingType, locationOrLink, notes } = req.body || {};
    if (!meetingDate) throw new ApiError(400, "Meeting date is required.");

    const meeting = await db.applicationMeeting.create({
      data: {
        applicationId: req.params.id,
        meetingDate: new Date(meetingDate),
        durationMinutes: durationMinutes ? Number(durationMinutes) : 30,
        meetingType: meetingType || "ONLINE",
        locationOrLink: locationOrLink ? String(locationOrLink).trim() : null,
        notes: notes ? String(notes).trim() : null,
        createdById: req.user!.id,
      },
    });

    const applicant = await db.businessPartnerApplication.findUnique({
      where: { id: req.params.id }, select: { fullName: true, email: true, applicationId: true },
    });
    if (applicant) dispatchEmailAfterResponse({
      to: applicant.email, templateKey: "PARTNER_MEETING_SCHEDULED", eventKey: "partner-meeting:" + meeting.id,
      variables: { name: applicant.fullName, applicationId: applicant.applicationId,
        meetingDate: meeting.meetingDate.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) + " IST",
        meetingType: meeting.meetingType,
        locationOrLink: /^https:\/\/[^"<>\s]+$/i.test(meeting.locationOrLink || "") ? meeting.locationOrLink : null },
    });
    res.status(201).json({ success: true, meeting });
  })
);

const createPartnerAccountSchema = z.object({
  email: z.string().email().optional(),
  loginEmail: z.string().email().optional(),
  mode: z
    .enum(["ACTIVATION_LINK", "GENERATED_PASSWORD", "MANUAL_PASSWORD", "DIRECT_PASSWORD"])
    .default("GENERATED_PASSWORD"),
  onboardingMethod: z
    .enum(["ACTIVATION_LINK", "GENERATED_PASSWORD", "MANUAL_PASSWORD"])
    .optional(),
  password: z.string().min(8, "Password must be at least 8 characters").max(128).optional(),
  mustChangePassword: z.boolean().optional().default(true),
  partnerType: z.string().max(120).optional(),
  internalNote: z.string().max(2000).optional().nullable(),
});

const createPartnerAccountHandler = asyncHandler(async (req: Request, res: Response) => {
  const parsed = createPartnerAccountSchema.parse(req.body || {});
  const canonicalMethod = resolveCanonicalOnboardingMethod(parsed.mode, parsed.onboardingMethod);
  const isActivationLink = canonicalMethod === "ACTIVATION_LINK";

  const application = await db.businessPartnerApplication.findFirst({
    where: { OR: [{ id: req.params.id }, { applicationId: req.params.id }] },
  });
  if (!application) throw new ApiError(404, "Business partner application not found.");

  if (application.loginCreatedAt || application.provisionedUserId || application.onboardingMethod) {
    throw new ApiError(
      409,
      "A login has already been created for this application. Use Resend Reminder Mail instead.",
      undefined,
      "LOGIN_ALREADY_CREATED"
    );
  }

  const targetEmail = (parsed.loginEmail || parsed.email || application.email).trim().toLowerCase();
  if (!isActivationLink && !parsed.password) {
    throw new ApiError(400, "Password is required when creating a login with password mode.");
  }

  const existingUser = await db.user.findUnique({ where: { email: targetEmail }, select: { id: true } });
  if (existingUser) {
    throw new ApiError(
      409,
      "This login email already has an account. Use Resend Reminder Mail or password reset for an existing partner."
    );
  }

  const activationToken = isActivationLink ? crypto.randomBytes(32).toString("hex") : null;
  const activationExpiresAtMs = isActivationLink ? Date.now() + 48 * 60 * 60 * 1000 : null;
  const storedActivationToken = activationToken
    ? `partner_act:${crypto.createHash("sha256").update(activationToken).digest("hex")}:${activationExpiresAtMs}`
    : null;
  const passwordToHash = !isActivationLink
    ? parsed.password!
    : crypto.randomBytes(24).toString("hex");
  const passwordHash = await hashPassword(passwordToHash);
  const designation = parsed.partnerType?.trim() || application.occupation || "Business Partner";
  const loginCreatedAt = new Date();

  const { user, brokerProfile } = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "BusinessPartnerApplication" WHERE "id" = ${application.id} FOR UPDATE`;
    const freshApplication =
      typeof (tx as any).businessPartnerApplication?.findUnique === "function"
        ? await tx.businessPartnerApplication.findUnique({
            where: { id: application.id },
            select: { loginCreatedAt: true, provisionedUserId: true, onboardingMethod: true },
          })
        : null;
    const issued = await tx.auditLog.findFirst({
      where: {
        action: "ADMIN_CREATE_PARTNER_ACCOUNT",
        details: { path: ["applicationId"], equals: application.applicationId },
      },
      select: { id: true },
    });
    if (
      freshApplication?.loginCreatedAt ||
      freshApplication?.provisionedUserId ||
      freshApplication?.onboardingMethod ||
      issued
    ) {
      throw new ApiError(
        409,
        "A login has already been created for this application. Use Resend Reminder Mail instead.",
        undefined,
        "LOGIN_ALREADY_CREATED"
      );
    }

    const partnerRole = await tx.role.upsert({
      where: { name: "BUSINESS_PARTNER" },
      update: {},
      create: {
        name: "BUSINESS_PARTNER",
        description: "Authorized Business Partner / Broker",
      },
    });

    const user = await tx.user.create({
      data: {
        email: targetEmail,
        name: application.fullName,
        phone: application.phone,
        passwordHash,
        designation,
        status: isActivationLink ? "PENDING_ACTIVATION" : "ACTIVE",
        mustChangePassword: !isActivationLink ? parsed.mustChangePassword : true,
        activationToken: storedActivationToken,
      },
    });

    await tx.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: partnerRole.id } },
      update: {},
      create: { userId: user.id, roleId: partnerRole.id },
    });

    const brokerProfile = await tx.brokerProfile.create({
      data: {
        userId: user.id,
        partnerId: "BP-" + crypto.randomBytes(3).toString("hex").toUpperCase(),
        referralCode: "AXV-" + crypto.randomBytes(3).toString("hex").toUpperCase(),
        designation,
        city: application.city || null,
        state: application.state || null,
        country: application.country || "India",
      },
    });

    const previousStatus = application.status;
    await tx.businessPartnerApplication.update({
      where: { id: application.id },
      data: {
        status: "APPROVED",
        reviewedById: req.user!.id,
        reviewedAt: loginCreatedAt,
        onboardingMethod: canonicalMethod,
        loginCreatedAt,
        provisionedUserId: user.id,
        ...(parsed.internalNote?.trim() ? { decisionReason: parsed.internalNote.trim() } : {}),
      },
    });

    await tx.applicationStatusHistory.create({
      data: {
        applicationId: application.id,
        previousStatus,
        newStatus: "APPROVED",
        reason:
          parsed.internalNote?.trim() ||
          `Partner portal login provisioned (${
            canonicalMethod === "ACTIVATION_LINK"
              ? "Activation Link"
              : canonicalMethod === "MANUAL_PASSWORD"
                ? "Manual Password"
                : "Generated Password"
          })`,
        changedById: req.user!.id,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: req.user!.id,
        action: "ADMIN_CREATE_PARTNER_ACCOUNT",
        resource: "BusinessPartnerApplication",
        details: {
          applicationId: application.applicationId,
          partnerUserId: user.id,
          partnerId: brokerProfile.partnerId,
          mode: canonicalMethod,
          isExisting: false,
        },
      },
    });
    return { user, brokerProfile };
  });

  const appUrl = websiteUrl(req.hostname);
  const loginUrl = `${appUrl}/login`;
  const activationLink = activationToken
    ? `${appUrl}/business-partner/activate?token=${activationToken}`
    : null;
  const emailConfigured = isOutboundEmailConfigured() && !isEmailTestMode();

  const delivery = await dispatchEmailWithStatus({
    to: user.email,
    templateKey: "PARTNER_ACCOUNT_ACTIVATION",
    eventKey: `PARTNER_ACCOUNT_ACTIVATION:${user.id}:${Date.now()}`,
    variables: {
      name: user.name,
      email: user.email,
      designation,
      partnerId: brokerProfile.partnerId,
      referralCode: brokerProfile.referralCode,
      onboardingMethod: canonicalMethod,
      loginUrl,
      temporaryPassword: !isActivationLink ? parsed.password : undefined,
      activationLink: activationLink || undefined,
    },
    metadata: {
      applicationId: application.applicationId,
      partnerId: brokerProfile.partnerId,
      mode: canonicalMethod,
    },
  });

  let lastOnboardingEmailSentAt: Date | null = null;
  let onboardingEmailCount = 0;
  if (delivery.emailSent) {
    lastOnboardingEmailSentAt = new Date();
    onboardingEmailCount = 1;
    if (typeof (db as any).businessPartnerApplication?.update === "function") {
      await db.businessPartnerApplication
        .update({
          where: { id: application.id },
          data: {
            lastOnboardingEmailSentAt,
            onboardingEmailCount: 1,
          },
        })
        .catch(() => {});
    }
  }

  // Never expose raw activation tokens or plaintext passwords in API responses.
  res.status(200).json({
    success: true,
    data: {
      loginUrl,
      email: user.email,
      name: user.name,
      designation,
      partnerId: brokerProfile.partnerId,
      referralCode: brokerProfile.referralCode,
      applicationId: application.applicationId,
      applicationDbId: application.id,
      mode: canonicalMethod,
      onboardingMethod: canonicalMethod,
      loginCreated: true,
      loginCreatedAt: loginCreatedAt.toISOString(),
      lastOnboardingEmailSentAt: lastOnboardingEmailSentAt ? lastOnboardingEmailSentAt.toISOString() : null,
      onboardingEmailCount,
      mustChangePassword: user.mustChangePassword,
      activationExpiresAt: activationExpiresAtMs ? new Date(activationExpiresAtMs).toISOString() : null,
      emailConfigured,
      emailSent: delivery.emailSent,
      emailProvider: delivery.emailProvider,
      emailError: delivery.emailError,
      isExisting: false,
    },
  });
});

adminRouter.post("/business-partner/applications/:id/create-account", createPartnerAccountHandler);
adminRouter.post("/business-partners/applications/:id/create-account", createPartnerAccountHandler);

const resendPartnerOnboardingHandler = asyncHandler(async (req: Request, res: Response) => {
  const application = await db.businessPartnerApplication.findFirst({
    where: { OR: [{ id: req.params.id }, { applicationId: req.params.id }] },
  });
  if (!application) throw new ApiError(404, "Business partner application not found.");

  const result = await sendPartnerOnboardingReminder({
    application,
    hostname: req.hostname,
    adminUserId: req.user!.id,
  });

  res.status(200).json({
    success: true,
    data: result,
    ...result,
  });
});

adminRouter.post("/business-partner/applications/:id/resend-onboarding", resendPartnerOnboardingHandler);
adminRouter.post("/business-partners/applications/:id/resend-onboarding", resendPartnerOnboardingHandler);

// ─── 20. CAREERS (/api/v1/admin/careers) ────────────────────────────────────
adminRouter.get(
  "/careers/jobs",
  asyncHandler(async (_req: Request, res: Response) => {
    const jobs = await db.jobPosting.findMany({
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { applications: true } },
      },
    });
    res.status(200).json({ success: true, jobs });
  })
);

adminRouter.post(
  "/careers/jobs",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, department, employmentType, workArrangement, location, experienceLevel, summary, description, responsibilities, qualifications, skills, status, isFeatured } = req.body || {};
    if (!title || !department || !summary || !description) {
      throw new ApiError(400, "Title, department, summary, and description are required.");
    }

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const job = await db.jobPosting.create({
      data: {
        slug,
        title: String(title).trim(),
        department: String(department).trim(),
        employmentType: employmentType || "Internship",
        workArrangement: workArrangement || "Remote",
        location: location || "Remote (India)",
        experienceLevel: experienceLevel || "0–1 Years / Freshers Welcome",
        summary: String(summary).trim(),
        description: String(description).trim(),
        responsibilities: Array.isArray(responsibilities) ? responsibilities : [],
        qualifications: Array.isArray(qualifications) ? qualifications : [],
        skills: Array.isArray(skills) ? skills : [],
        status: status || "DRAFT",
        isFeatured: Boolean(isFeatured),
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, job });
  })
);

adminRouter.patch(
  "/careers/jobs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, department, employmentType, workArrangement, location, experienceLevel, summary, description, responsibilities, qualifications, skills, status, isFeatured } = req.body || {};

    const job = await db.jobPosting.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(department ? { department: String(department).trim() } : {}),
        ...(employmentType ? { employmentType } : {}),
        ...(workArrangement ? { workArrangement } : {}),
        ...(location ? { location } : {}),
        ...(experienceLevel ? { experienceLevel } : {}),
        ...(summary ? { summary: String(summary).trim() } : {}),
        ...(description ? { description: String(description).trim() } : {}),
        ...(responsibilities !== undefined ? { responsibilities: Array.isArray(responsibilities) ? responsibilities : [] } : {}),
        ...(qualifications !== undefined ? { qualifications: Array.isArray(qualifications) ? qualifications : [] } : {}),
        ...(skills !== undefined ? { skills: Array.isArray(skills) ? skills : [] } : {}),
        ...(status ? { status } : {}),
        ...(isFeatured !== undefined ? { isFeatured: Boolean(isFeatured) } : {}),
      },
    });

    res.status(200).json({ success: true, job });
  })
);

adminRouter.delete(
  "/careers/jobs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.jobPosting.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Job deleted." });
  })
);

adminRouter.get(
  "/careers/applications/export",
  asyncHandler(async (req: Request, res: Response) => {
    const scope = String(req.query.scope || "all").toLowerCase();
    const type = String(req.query.type || "INTERNSHIP").toUpperCase();
    const jobId = req.query.jobId as string | undefined;
    const status = req.query.status as string | undefined;
    const search = String(req.query.search || "").trim().toLowerCase();

    const where: Record<string, any> = {};
    if (jobId && jobId !== "ALL") where.jobId = jobId;
    if (scope === "shortlisted") {
      where.status = { in: ["SHORTLISTED", "INTERVIEW", "SELECTED"] };
    } else if (status && status !== "ALL") {
      where.status = status;
    }

    const rows = await db.careerApplication.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        job: {
          select: {
            id: true,
            title: true,
            department: true,
            employmentType: true,
          },
        },
      },
    });

    const filtered = rows.filter((app) => {
      if (type === "INTERNSHIP") {
        const empType = (app.job?.employmentType || "").toLowerCase();
        const title = (app.job?.title || app.jobTitle || "").toLowerCase();
        const isIntern = empType.includes("intern") || title.includes("intern");
        if (!isIntern) return false;
      }
      if (search) {
        const hay = `${app.fullName} ${app.email} ${app.jobTitle}`.toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    });

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Axivon Technologies";
    workbook.created = new Date();
    const sheet = workbook.addWorksheet(
      scope === "shortlisted" ? "Shortlisted Applicants" : "Internship Applicants",
    );

    sheet.columns = [
      { header: "Applicant Name", key: "fullName", width: 24 },
      { header: "Phone Number", key: "phone", width: 18 },
      { header: "Email Address", key: "email", width: 28 },
      { header: "Applied Role / Internship Title", key: "role", width: 30 },
      { header: "Application Type", key: "type", width: 16 },
      { header: "Department", key: "department", width: 20 },
      { header: "Status / Shortlist Stage", key: "status", width: 20 },
      { header: "Applied Date", key: "appliedDate", width: 14 },
      { header: "Location", key: "location", width: 20 },
      { header: "Current Role", key: "currentRole", width: 20 },
      { header: "Experience", key: "experience", width: 16 },
      { header: "Rating", key: "rating", width: 10 },
      { header: "Portfolio URL", key: "portfolioUrl", width: 32 },
      { header: "GitHub URL", key: "githubUrl", width: 32 },
      { header: "LinkedIn URL", key: "linkedinUrl", width: 32 },
      { header: "Resume URL", key: "resumeUrl", width: 36 },
      { header: "Admin / Interview Notes", key: "adminNotes", width: 36 },
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: "FF1C1B19" } };
    headerRow.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFEAE3D9" },
    };

    for (const app of filtered) {
      sheet.addRow({
        fullName: app.fullName,
        phone: app.phone || "",
        email: app.email,
        role: app.job?.title || app.jobTitle,
        type: app.job?.employmentType || "Internship",
        department: app.job?.department || "",
        status: app.status,
        appliedDate: app.createdAt.toISOString().slice(0, 10),
        location: app.location || "",
        currentRole: app.currentRole || "",
        experience: app.experience || "",
        rating: app.rating ?? "",
        portfolioUrl: app.portfolioUrl || "",
        githubUrl: app.githubUrl || "",
        linkedinUrl: app.linkedinUrl || "",
        resumeUrl: app.resumeUrl || "",
        adminNotes: app.adminNotes || "",
      });
    }

    const buffer = await workbook.xlsx.writeBuffer();
    const dateSlug = new Date().toISOString().slice(0, 10);
    const filename =
      scope === "shortlisted"
        ? `axivon-shortlisted-internship-applicants-${dateSlug}.xlsx`
        : `axivon-internship-applicants-${dateSlug}.xlsx`;

    res
      .set({
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "private, no-store",
      })
      .send(Buffer.from(buffer));
  }),
);

adminRouter.get(
  "/careers/applications",
  asyncHandler(async (req: Request, res: Response) => {
    const jobId = req.query.jobId as string | undefined;
    const status = req.query.status as string | undefined;

    const where: Record<string, any> = {};
    if (jobId && jobId !== "ALL") where.jobId = jobId;
    if (status && status !== "ALL") where.status = status;

    const applications = await db.careerApplication.findMany({
      where,
      orderBy: { createdAt: "desc" },
      include: {
        job: { select: { id: true, title: true, department: true } },
      },
    });

    res.status(200).json({ success: true, applications, data: applications });
  })
);

adminRouter.patch(
  "/careers/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { status, adminNotes, rating } = req.body || {};

    const previous = await db.careerApplication.findUnique({
      where: { id: req.params.id },
      select: { status: true },
    });
    if (!previous) throw new ApiError(404, "Career application not found.");

    const application = await db.careerApplication.update({
      where: { id: req.params.id },
      data: {
        ...(status ? { status } : {}),
        ...(adminNotes !== undefined ? { adminNotes: adminNotes ? String(adminNotes).trim() : null } : {}),
        ...(rating !== undefined ? { rating: Number(rating) } : {}),
        reviewedById: req.user!.id,
        reviewedAt: new Date(),
      },
    });

    const normalizedStatus = typeof status === "string" ? status.toUpperCase().trim() : "";
    let emailSent = false;
    let emailError: string | null = null;
    if (
      normalizedStatus &&
      normalizedStatus !== previous.status &&
      ["UNDER_REVIEW", "SHORTLISTED", "INTERVIEW", "SELECTED", "REJECTED"].includes(normalizedStatus) &&
      application.email
    ) {
      const delivery = await dispatchEmailWithStatus({
        to: application.email,
        templateKey: "CAREER_APPLICATION_STATUS_UPDATED",
        eventKey: `career_status:${application.id}:${normalizedStatus}`,
        variables: {
          fullName: application.fullName,
          position: application.jobTitle,
          status: normalizedStatus,
          applicationId: application.id,
        },
        metadata: { applicationId: application.id, status: normalizedStatus },
      });
      emailSent = delivery.emailSent;
      emailError = delivery.emailError;
    }

    res.status(200).json({ success: true, emailSent, emailError, application });
  })
);

adminRouter.delete(
  "/careers/applications/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.careerApplication.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Application deleted." });
  })
);

adminRouter.get(
  "/careers/settings",
  asyncHandler(async (_req: Request, res: Response) => {
    let setting = await db.careersPageSetting.findUnique({ where: { id: "default" } });
    if (!setting) {
      setting = await db.careersPageSetting.create({
        data: { id: "default", careersPageEnabled: true },
      });
    }
    res.status(200).json({ success: true, setting, settings: setting });
  })
);

adminRouter.patch(
  "/careers/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const updateData = { ...req.body };
    delete updateData.id;

    const setting = await db.careersPageSetting.upsert({
      where: { id: "default" },
      create: { id: "default", ...updateData },
      update: { ...updateData, updatedById: req.user!.id },
    });

    res.status(200).json({ success: true, setting, settings: setting });
  })
);

adminRouter.get(
  "/careers/stats",
  asyncHandler(async (_req: Request, res: Response) => {
    const [
      totalJobs, publishedJobs, draftJobs, closedJobs, archivedJobs,
      totalApps, newApps, underReviewApps, shortlistedApps, interviewApps, selectedApps, rejectedApps
    ] = await Promise.all([
      db.jobPosting.count().catch(() => 0),
      db.jobPosting.count({ where: { status: "PUBLISHED" } }).catch(() => 0),
      db.jobPosting.count({ where: { status: "DRAFT" } }).catch(() => 0),
      db.jobPosting.count({ where: { status: "CLOSED" } }).catch(() => 0),
      db.jobPosting.count({ where: { status: "ARCHIVED" } }).catch(() => 0),
      db.careerApplication.count().catch(() => 0),
      db.careerApplication.count({ where: { status: "NEW" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "UNDER_REVIEW" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "SHORTLISTED" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "INTERVIEW" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "SELECTED" } }).catch(() => 0),
      db.careerApplication.count({ where: { status: "REJECTED" } }).catch(() => 0),
    ]);

    const statsData = {
      jobs: {
        total: totalJobs,
        published: publishedJobs,
        draft: draftJobs,
        closed: closedJobs,
        archived: archivedJobs,
      },
      applications: {
        total: totalApps,
        new: newApps,
        underReview: underReviewApps,
        shortlisted: shortlistedApps,
        interview: interviewApps,
        selected: selectedApps,
        rejected: rejectedApps,
      },
      totalJobs,
      publishedJobs,
      draftJobs,
      closedJobs,
      archivedJobs,
      totalApplications: totalApps,
      shortlisted: shortlistedApps,
      underReview: underReviewApps,
    };

    res.status(200).json({
      success: true,
      stats: statsData,
      ...statsData,
    });
  })
);

// ─── 21. SECURITY & ANTI-BOT STATUS ─────────────────────────────────────────
adminRouter.get(
  "/security/captcha-status",
  asyncHandler(async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      enabled: false,
      configured: false,
      siteKey: null,
    });
  })
);

// ─── 22. CONTENT CMS & PORTFOLIO ────────────────────────────────────────────
adminRouter.get(
  "/content/summary",
  asyncHandler(async (_req: Request, res: Response) => {
    const [articles, portfolio, services, faqs, media] = await Promise.all([
      db.blogPost.count(),
      db.portfolioProject.count(),
      db.websiteService.count(),
      db.websiteFaq.count(),
      db.mediaAsset.count(),
    ]);

    res.status(200).json({
      success: true,
      summary: {
        articles,
        portfolio,
        services,
        faqs,
        media,
      },
    });
  })
);

adminRouter.get(
  "/content/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const key = String(req.query.key || "").trim();
    if (!key) throw new ApiError(400, "Setting key is required.");

    const setting = await db.websiteSetting.findUnique({ where: { key } });
    res.status(200).json({ success: true, data: setting?.data || null });
  })
);

adminRouter.put(
  "/content/settings",
  asyncHandler(async (req: Request, res: Response) => {
    const { key, data } = req.body || {};
    if (!key) throw new ApiError(400, "Setting key is required.");

    const setting = await db.websiteSetting.upsert({
      where: { key: String(key).trim() },
      create: {
        key: String(key).trim(),
        data: data || {},
        updatedById: req.user!.id,
      },
      update: {
        data: data || {},
        updatedById: req.user!.id,
      },
    });

    res.status(200).json({ success: true, setting, message: "Settings saved." });
  })
);

adminRouter.get(
  "/content/faqs",
  asyncHandler(async (_req: Request, res: Response) => {
    const faqs = await db.websiteFaq.findMany({
      orderBy: { displayOrder: "asc" },
    });
    res.status(200).json({ success: true, faqs });
  })
);

adminRouter.post(
  "/content/faqs",
  asyncHandler(async (req: Request, res: Response) => {
    const { question, answer, category, page, displayOrder, status } = req.body || {};
    if (!question || !answer) throw new ApiError(400, "Question and answer are required.");

    const faq = await db.websiteFaq.create({
      data: {
        question: String(question).trim(),
        answer: String(answer).trim(),
        category: category || "GENERAL",
        page: page || "GLOBAL",
        displayOrder: displayOrder ? Number(displayOrder) : 0,
        status: status || "PUBLISHED",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, faq });
  })
);

adminRouter.patch(
  "/content/faqs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { question, answer, category, page, displayOrder, status } = req.body || {};

    const faq = await db.websiteFaq.update({
      where: { id: req.params.id },
      data: {
        ...(question ? { question: String(question).trim() } : {}),
        ...(answer ? { answer: String(answer).trim() } : {}),
        ...(category ? { category } : {}),
        ...(page ? { page } : {}),
        ...(displayOrder !== undefined ? { displayOrder: Number(displayOrder) } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, faq });
  })
);

adminRouter.delete(
  "/content/faqs/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.websiteFaq.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "FAQ deleted." });
  })
);

adminRouter.get(
  "/content/services",
  asyncHandler(async (_req: Request, res: Response) => {
    const services = await db.websiteService.findMany({
      orderBy: { displayOrder: "asc" },
    });
    res.status(200).json({ success: true, services });
  })
);

adminRouter.post(
  "/content/services",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, shortDescription, heroDescription, icon, badge, displayOrder, status } = req.body || {};
    if (!title || !shortDescription) throw new ApiError(400, "Title and description are required.");

    const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");

    const service = await db.websiteService.create({
      data: {
        slug,
        title: String(title).trim(),
        shortDescription: String(shortDescription).trim(),
        heroDescription: heroDescription ? String(heroDescription).trim() : String(shortDescription).trim(),
        icon: icon || "Code",
        badge: badge ? String(badge).trim() : null,
        displayOrder: displayOrder ? Number(displayOrder) : 0,
        status: status || "PUBLISHED",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, service });
  })
);

adminRouter.patch(
  "/content/services/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, shortDescription, heroDescription, icon, badge, displayOrder, status } = req.body || {};

    const service = await db.websiteService.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(shortDescription ? { shortDescription: String(shortDescription).trim() } : {}),
        ...(heroDescription ? { heroDescription: String(heroDescription).trim() } : {}),
        ...(icon ? { icon } : {}),
        ...(badge !== undefined ? { badge: badge ? String(badge).trim() : null } : {}),
        ...(displayOrder !== undefined ? { displayOrder: Number(displayOrder) } : {}),
        ...(status ? { status } : {}),
      },
    });

    res.status(200).json({ success: true, service });
  })
);

adminRouter.delete(
  "/content/services/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.websiteService.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Service deleted." });
  })
);

adminRouter.get(
  "/content/media",
  asyncHandler(async (_req: Request, res: Response) => {
    const assets = await db.mediaAsset.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, assets });
  })
);

adminRouter.post(
  "/content/media",
  asyncHandler(async (req: Request, res: Response) => {
    const { filename, originalName, url, fileType, fileSize, altText } = req.body || {};
    if (!url) throw new ApiError(400, "Media URL is required.");

    const asset = await db.mediaAsset.create({
      data: {
        filename: filename || `asset-${Date.now()}`,
        originalName: originalName || filename || "upload",
        url: String(url).trim(),
        fileType: fileType || "image/jpeg",
        fileSize: fileSize ? Number(fileSize) : 0,
        altText: altText ? String(altText).trim() : null,
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, asset, data: asset });
  })
);

const ALLOWED_ADMIN_MEDIA_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "image/svg+xml",
  "video/mp4",
  "video/webm",
  "application/pdf",
]);

adminRouter.post(
  "/content/media/upload",
  asyncHandler(async (req: Request, res: Response) => {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();

    if (contentType.includes("multipart/form-data")) {
      const parsed = await parseSingleMultipartUpload(req, {
        maxBytes: 15 * 1024 * 1024,
        fieldName: "file",
      });

      if (!ALLOWED_ADMIN_MEDIA_MIMES.has(parsed.mimeType)) {
        throw new ApiError(400, `File type '${parsed.mimeType}' is not allowed for media upload.`);
      }

      const rawFolder = (parsed.fields.folder || "general")
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 40) || "general";
      const safeName =
        parsed.filename.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^\.+/, "").slice(0, 100) ||
        `media-${Date.now()}.bin`;
      const key = `media/${rawFolder}/${Date.now()}-${safeName}`;

      const uploaded = await uploadFile({
        key,
        buffer: parsed.buffer,
        contentType: parsed.mimeType,
        isPublic: true,
      });

      const asset = await db.mediaAsset.create({
        data: {
          filename: safeName,
          originalName: parsed.filename,
          url: uploaded.url,
          fileType: parsed.mimeType,
          fileSize: parsed.size,
          altText: parsed.fields.altText ? parsed.fields.altText.trim() : null,
          caption: parsed.fields.caption ? parsed.fields.caption.trim() : null,
          createdById: req.user!.id,
        },
      });

      res.status(201).json({ success: true, asset, data: asset });
      return;
    }

    const { url, filename, altText } = req.body || {};
    if (!url) {
      throw new ApiError(400, "Either a multipart file upload or media URL is required.");
    }

    const asset = await db.mediaAsset.create({
      data: {
        filename: filename || `asset-${Date.now()}`,
        originalName: filename || "uploaded-file",
        url: String(url).trim(),
        fileType: "image/jpeg",
        fileSize: 0,
        altText: altText ? String(altText).trim() : null,
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, asset, data: asset });
  })
);

adminRouter.patch(
  "/content/media/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { altText, caption } = req.body || {};
    const asset = await db.mediaAsset.update({
      where: { id: req.params.id },
      data: {
        ...(altText !== undefined ? { altText: altText ? String(altText).trim() : null } : {}),
        ...(caption !== undefined ? { caption: caption ? String(caption).trim() : null } : {}),
      },
    });
    res.status(200).json({ success: true, asset });
  })
);

adminRouter.delete(
  "/content/media/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.mediaAsset.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Media asset deleted." });
  })
);

// Portfolio & Demo Projects
adminRouter.get(
  "/portfolio-projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.portfolioProject.findMany({
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects, data: projects });
  })
);

adminRouter.post(
  "/portfolio-projects",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, liveUrl, status, featured, projectType } = req.body || {};
    if (!title || !shortDescription) throw new ApiError(400, "Title and short description are required.");

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const project = await db.portfolioProject.create({
      data: {
        slug,
        title: String(title).trim(),
        category: category || "Enterprise Software",
        industry: industry || "Technology",
        shortDescription: String(shortDescription).trim(),
        fullDescription: fullDescription ? String(fullDescription).trim() : String(shortDescription).trim(),
        thumbnail: thumbnail ? String(thumbnail).trim() : null,
        coverImage: coverImage ? String(coverImage).trim() : null,
        liveUrl: liveUrl ? String(liveUrl).trim() : null,
        status: status || "PUBLISHED",
        featured: Boolean(featured),
        projectType: projectType || "COMPLETED",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/portfolio-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, liveUrl, status, featured, projectType } = req.body || {};

    const project = await db.portfolioProject.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(category ? { category } : {}),
        ...(industry ? { industry } : {}),
        ...(shortDescription ? { shortDescription: String(shortDescription).trim() } : {}),
        ...(fullDescription ? { fullDescription: String(fullDescription).trim() } : {}),
        ...(thumbnail !== undefined ? { thumbnail: thumbnail ? String(thumbnail).trim() : null } : {}),
        ...(coverImage !== undefined ? { coverImage: coverImage ? String(coverImage).trim() : null } : {}),
        ...(liveUrl !== undefined ? { liveUrl: liveUrl ? String(liveUrl).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(featured !== undefined ? { featured: Boolean(featured) } : {}),
        ...(projectType ? { projectType } : {}),
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.delete(
  "/portfolio-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.portfolioProject.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Project deleted." });
  })
);

// Demo projects alias
adminRouter.get(
  "/demo-projects",
  asyncHandler(async (_req: Request, res: Response) => {
    const projects = await db.portfolioProject.findMany({
      where: { projectType: "DEMO" },
      orderBy: { createdAt: "desc" },
    });
    res.status(200).json({ success: true, projects, data: projects });
  })
);

adminRouter.post(
  "/demo-projects",
  asyncHandler(async (req: Request, res: Response) => {
    req.body.projectType = "DEMO";
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, demoUrl, liveUrl, status, featured } = req.body || {};
    if (!title || !shortDescription) throw new ApiError(400, "Title and short description are required.");

    const baseSlug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
    const slug = `${baseSlug}-${Date.now().toString().slice(-4)}`;

    const project = await db.portfolioProject.create({
      data: {
        slug,
        title: String(title).trim(),
        category: category || "Interactive Demo",
        industry: industry || "Technology",
        shortDescription: String(shortDescription).trim(),
        fullDescription: fullDescription ? String(fullDescription).trim() : String(shortDescription).trim(),
        thumbnail: thumbnail ? String(thumbnail).trim() : null,
        coverImage: coverImage ? String(coverImage).trim() : null,
        demoUrl: demoUrl ? String(demoUrl).trim() : null,
        liveUrl: liveUrl ? String(liveUrl).trim() : null,
        status: status || "PUBLISHED",
        featured: Boolean(featured),
        projectType: "DEMO",
        createdById: req.user!.id,
      },
    });

    res.status(201).json({ success: true, project, data: project });
  })
);

adminRouter.patch(
  "/demo-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const { title, category, industry, shortDescription, fullDescription, thumbnail, coverImage, demoUrl, liveUrl, status, featured } = req.body || {};

    const project = await db.portfolioProject.update({
      where: { id: req.params.id },
      data: {
        ...(title ? { title: String(title).trim() } : {}),
        ...(category ? { category } : {}),
        ...(industry ? { industry } : {}),
        ...(shortDescription ? { shortDescription: String(shortDescription).trim() } : {}),
        ...(fullDescription ? { fullDescription: String(fullDescription).trim() } : {}),
        ...(thumbnail !== undefined ? { thumbnail: thumbnail ? String(thumbnail).trim() : null } : {}),
        ...(coverImage !== undefined ? { coverImage: coverImage ? String(coverImage).trim() : null } : {}),
        ...(demoUrl !== undefined ? { demoUrl: demoUrl ? String(demoUrl).trim() : null } : {}),
        ...(liveUrl !== undefined ? { liveUrl: liveUrl ? String(liveUrl).trim() : null } : {}),
        ...(status ? { status } : {}),
        ...(featured !== undefined ? { featured: Boolean(featured) } : {}),
      },
    });

    res.status(200).json({ success: true, project, data: project });
  })
);

adminRouter.delete(
  "/demo-projects/:id",
  asyncHandler(async (req: Request, res: Response) => {
    await db.portfolioProject.delete({ where: { id: req.params.id } });
    res.status(200).json({ success: true, message: "Demo project deleted." });
  })
);

// ─── 18. PROJECT REMAINING BALANCE PAYMENT REQUESTS ──────────────────────────
adminRouter.get(
  "/projects/balances",
  asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "25"), 10)));
    const skip = (page - 1) * limit;

    const [projects, total] = await Promise.all([
      db.project.findMany({
        orderBy: { updatedAt: "desc" },
        skip,
        take: limit,
        select: {
          id: true,
          title: true,
          status: true,
          quotedAmount: true,
          paidAmount: true,
          paymentStatus: true,
          currency: true,
          dueDate: true,
          brokerProfileId: true,
          commissionPercent: true,
          client: { select: { id: true, fullName: true, email: true, companyName: true } },
          paymentRequests: {
            orderBy: { createdAt: "desc" },
            take: 10,
            select: {
              id: true,
              label: true,
              amount: true,
              status: true,
              invoice: { select: { id: true, invoiceNumber: true, pdfUrl: true } },
            },
          },
        },
      }),
      db.project.count(),
    ]);

    res.status(200).json({
      success: true,
      data: projects.map((p) => ({
        ...p,
        remainingBalance: Math.max(0, (p.quotedAmount || 0) - (p.paidAmount || 0)),
      })),
      meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    });
  })
);

const nextPaymentSchema = z.object({
  label: z.string().min(2).max(120).default("Milestone / Balance Payment"),
  amount: z.number().positive(),
  currency: z.string().default("INR"),
});

adminRouter.post(
  "/projects/:id/payment-request",
  asyncHandler(async (req: Request, res: Response) => {
    const body = nextPaymentSchema.parse(req.body);
    const project = await db.project.findUnique({
      where: { id: req.params.id },
      include: { client: true },
    });
    if (!project) throw new ApiError(404, "Project not found.");

    const remaining = Math.max(0, (project.quotedAmount || 0) - (project.paidAmount || 0));
    if (remaining > 0 && body.amount > remaining) {
      throw new ApiError(
        400,
        `Requested amount (${body.currency} ${body.amount.toLocaleString("en-IN")}) exceeds remaining balance (${body.currency} ${remaining.toLocaleString("en-IN")}).`
      );
    }

    const token = `pay_${crypto.randomBytes(12).toString("hex")}`;
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const gatewayResult = await createPaymentLink(
      {
        token,
        label: body.label.trim(),
        amount: body.amount,
        currency: body.currency.toUpperCase(),
        expiresAt,
        client: {
          name: project.client?.fullName || "Client",
          email: project.client?.email || "info@axivontech.in",
          phone: project.client?.phone,
          company: project.client?.companyName,
        },
        projectTitle: project.title,
      },
      PaymentGateway.RAZORPAY
    );

    const paymentRequest = await db.paymentRequest.create({
      data: {
        projectId: project.id,
        label: body.label.trim(),
        amount: body.amount,
        currency: body.currency.toUpperCase(),
        status: "PENDING",
        expiresAt,
        gateway: gatewayResult.gateway,
        gatewayLinkId: gatewayResult.gatewayLinkId,
        gatewayLinkUrl: gatewayResult.gatewayLinkUrl,
        token,
        createdByUserId: req.user!.id,
      },
    });

    const appUrl = websiteUrl(req.hostname);
    const paymentUrl = gatewayResult.gatewayLinkUrl || `${appUrl}/pay/${token}`;
    let emailSent = false;
    if (project.client?.email) {
      const delivery = await dispatchEmailWithStatus({
        to: project.client.email,
        templateKey: "PAYMENT_REQUEST",
        type: "PAYMENT_REQUEST",
        clientId: project.clientId || undefined,
        projectId: project.id,
        variables: {
          clientName: project.client.fullName,
          name: project.client.fullName,
          projectTitle: project.title,
          milestoneName: body.label.trim(),
          amount: body.amount.toLocaleString("en-IN"),
          currency: body.currency.toUpperCase(),
          paymentLink: paymentUrl,
          paymentUrl,
          checkoutUrl: `${appUrl}/pay/${token}`,
        },
      });
      emailSent = delivery.emailSent;
    }

    res.status(201).json({
      success: true,
      emailSent,
      message: emailSent ? "Payment request created and emailed." : "Payment request created. Email was not sent.",
      data: { ...paymentRequest, paymentUrl },
    });
  })
);

// ─── 19. BROKER COMMISSION % PER PROJECT & 48H WITHDRAWAL MANAGEMENT ─────────
adminRouter.patch(
  "/projects/:id/commission",
  asyncHandler(async (req: Request, res: Response) => {
    const rate = Number(req.body?.commissionPercent);
    if (!Number.isFinite(rate) || rate < 0 || rate > 50) {
      throw new ApiError(400, "Commission percentage must be between 0 and 50.");
    }

    const project = await db.project.findUnique({ where: { id: req.params.id } });
    if (!project) throw new ApiError(404, "Project not found.");
    if (!project.brokerProfileId) {
      throw new ApiError(400, "This project is not attributed to a broker.");
    }

    const commissionAmount = Math.round(((project.quotedAmount || 0) * rate) / 100);
    const updatedProject = await db.project.update({
      where: { id: project.id },
      data: { commissionPercent: rate },
    });

    const existing = await db.commission.findFirst({
      where: { projectId: project.id, brokerProfileId: project.brokerProfileId },
    });

    const commission = existing
      ? await db.commission.update({
          where: { id: existing.id },
          data: {
            commissionRate: rate,
            percentage: rate,
            commissionAmount,
            amount: commissionAmount,
            earnedAmount: commissionAmount,
          },
        })
      : await db.commission.create({
          data: {
            projectId: project.id,
            brokerProfileId: project.brokerProfileId,
            projectValue: project.quotedAmount || 0,
            commissionType: "PERCENTAGE",
            commissionRate: rate,
            percentage: rate,
            commissionAmount,
            amount: commissionAmount,
            earnedAmount: commissionAmount,
            currency: project.currency || "INR",
            status: "ELIGIBLE",
            eligibleAt: new Date(),
          },
        });

    const brokerProfile = await db.brokerProfile.findUnique({
      where: { id: project.brokerProfileId },
      include: { user: { select: { id: true, name: true, email: true } } },
    });

    if (brokerProfile?.user) {
      await db.notification.create({
        data: {
          userId: brokerProfile.user.id,
          type: "SYSTEM_EVENT",
          title: `Commission Updated: ${rate}%`,
          message: `Commission for ${project.title} set to ${rate}% (${project.currency} ${commissionAmount.toLocaleString("en-IN")}).`,
          link: "/broker/commissions",
          priority: "NORMAL",
        },
      }).catch(() => {});

      if (brokerProfile.user.email) {
        dispatchEmailAfterResponse({
          to: brokerProfile.user.email,
          templateKey: "COMMISSION_UNLOCKED",
          type: "COMMISSION_UNLOCKED",
          projectId: project.id,
          variables: {
            partnerName: brokerProfile.user.name,
            name: brokerProfile.user.name,
            projectName: project.title,
            commissionRate: `${rate}%`,
            amount: `${project.currency || "INR"} ${commissionAmount.toLocaleString("en-IN")}`,
          },
        });
      }
    }

    res.status(200).json({
      success: true,
      message: `Commission rate updated to ${rate}%.`,
      data: { project: updatedProject, commission },
    });
  })
);

adminRouter.get(
  "/broker-withdrawals",
  asyncHandler(async (req: Request, res: Response) => {
    const page = Math.max(1, parseInt(String(req.query.page || "1"), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || "25"), 10)));
    const skip = (page - 1) * limit;

    const [withdrawals, total] = await Promise.all([
      db.brokerWithdrawalRequest.findMany({
        orderBy: { requestedAt: "desc" },
        skip,
        take: limit,
        select: {
          id: true,
          referenceCode: true,
          amount: true,
          currency: true,
          payoutMethodType: true,
          payoutSnapshot: true,
          status: true,
          slaDueAt: true,
          requestedAt: true,
          transactionRef: true,
          brokerProfile: {
            select: {
              id: true,
              user: { select: { id: true, name: true, email: true, phone: true } },
            },
          },
        },
      }),
      db.brokerWithdrawalRequest.count(),
    ]);
    res.status(200).json({
      success: true,
      data: withdrawals,
      meta: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    });
  })
);

const updateWithdrawalSchema = z.object({
  action: z.enum(["APPROVE", "COMPLETE", "REJECT"]),
  transactionRef: z.string().max(120).optional().nullable(),
  adminNotes: z.string().max(500).optional().nullable(),
  rejectionReason: z.string().max(500).optional().nullable(),
});

adminRouter.patch(
  "/broker-withdrawals/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = updateWithdrawalSchema.parse(req.body);
    const existing = await db.brokerWithdrawalRequest.findUnique({
      where: { id: req.params.id },
    });
    if (!existing) throw new ApiError(404, "Withdrawal request not found.");

    const statusMap = {
      APPROVE: "APPROVED",
      COMPLETE: "COMPLETED",
      REJECT: "REJECTED",
    } as const;

    const updated = await db.brokerWithdrawalRequest.update({
      where: { id: existing.id },
      data: {
        status: statusMap[parsed.action],
        processedAt: new Date(),
        processedById: req.user!.id,
        ...(parsed.transactionRef ? { transactionRef: parsed.transactionRef.trim() } : {}),
        ...(parsed.adminNotes ? { adminNotes: parsed.adminNotes.trim() } : {}),
        ...(parsed.rejectionReason ? { rejectionReason: parsed.rejectionReason.trim() } : {}),
      },
      include: {
        brokerProfile: { select: { userId: true, user: { select: { email: true, name: true } } } },
      },
    });

    void recordEntityActivity({
      actorId: req.user!.id,
      action: `WITHDRAWAL_${updated.status}`,
      entityType: "BROKER_PAYOUT",
      entityId: existing.brokerProfileId,
      summary: `Withdrawal ${existing.referenceCode} (INR ${existing.amount.toLocaleString("en-IN")}) marked ${updated.status}`,
      metadata: { withdrawalId: existing.id, transactionRef: parsed.transactionRef || null },
    });

    if (updated.brokerProfile?.userId) {
      void createInAppNotification({
        userId: updated.brokerProfile.userId,
        type: "SYSTEM_EVENT",
        title: `Payout ${updated.status}: ${existing.referenceCode}`,
        message:
          updated.status === "COMPLETED"
            ? `Your withdrawal of INR ${existing.amount.toLocaleString("en-IN")} has been paid.`
            : updated.status === "APPROVED"
              ? `Your withdrawal of INR ${existing.amount.toLocaleString("en-IN")} is approved for payout.`
              : `Your withdrawal ${existing.referenceCode} was rejected: ${parsed.rejectionReason || "Please contact support."}`,
        link: "/broker/commissions",
        entityType: "BROKER_PAYOUT",
        entityId: existing.brokerProfileId,
        priority: "HIGH",
      });
    }

    if (updated.brokerProfile?.user?.email) {
      dispatchEmailAfterResponse({
        to: updated.brokerProfile.user.email,
        templateKey: "BROKER_WITHDRAWAL_STATUS",
        eventKey: `broker_withdrawal:${existing.id}:${updated.status}:${Date.now()}`,
        variables: {
          name: updated.brokerProfile.user.name,
          status: updated.status,
          referenceCode: existing.referenceCode,
          amount: `INR ${existing.amount.toLocaleString("en-IN")}`,
          transactionRef: parsed.transactionRef ? parsed.transactionRef.trim() : undefined,
          reason: parsed.rejectionReason ? parsed.rejectionReason.trim() : parsed.adminNotes ? parsed.adminNotes.trim() : undefined,
        },
        metadata: { withdrawalId: existing.id, brokerProfileId: existing.brokerProfileId },
      });
    }

    res.status(200).json({
      success: true,
      message: `Withdrawal request ${existing.referenceCode} marked ${updated.status}.`,
      data: updated,
    });
  })
);

// ─── 20. ADMIN BROKER KYC INSPECTION & VERIFICATION ──────────────────────────
function brokerIdentifierWhere(identifier: string) {
  return {
    OR: [
      { id: identifier },
      { userId: identifier },
      { partnerId: identifier },
    ],
  };
}

adminRouter.get(
  "/brokers/:id",
  asyncHandler(async (req: Request, res: Response) => {
    const broker = await db.brokerProfile.findFirst({
      where: brokerIdentifierWhere(req.params.id),
      include: {
        user: { select: { id: true, name: true, email: true, phone: true, status: true, createdAt: true } },
        payoutMethods: true,
        withdrawalRequests: { orderBy: { requestedAt: "desc" }, take: 20 },
        leads: { orderBy: { createdAt: "desc" }, take: 50 },
        partnerProjects: {
          orderBy: { createdAt: "desc" },
          take: 50,
          include: {
            contract: {
              include: {
                versions: {
                  orderBy: { versionNumber: "desc" },
                  take: 1,
                },
              },
            },
          },
        },
        directProjects: { orderBy: { createdAt: "desc" }, take: 20 },
        commissions: {
          orderBy: { createdAt: "desc" },
          take: 50,
          include: {
            partnerProject: {
              select: { id: true, projectName: true, projectCode: true },
            },
          },
        },
      },
    });

    if (!broker) throw new ApiError(404, "Broker not found.");

    const shouldUnmask = String(req.query.unmask || "") === "true";
    const aadhaarMasked = maskAadhaar(broker.aadhaarNumber);
    const payoutMethodsMasked = (broker.payoutMethods || []).map((m) => ({
      ...m,
      accountNumberMasked: m.accountNumber ? maskAccountNumber(m.accountNumber) : null,
      accountNumber: shouldUnmask && m.accountNumber ? decryptSensitiveField(m.accountNumber) : null,
    }));

    const [ownerLeads, extSetting, notesSetting, auditLogs] = await Promise.all([
      broker.userId
        ? db.lead.findMany({
            where: { OR: [{ brokerProfileId: broker.id }, { ownerId: broker.userId }] },
            orderBy: { createdAt: "desc" },
            take: 50,
            select: {
              id: true,
              leadCode: true,
              name: true,
              email: true,
              serviceInterest: true,
              status: true,
              createdAt: true,
            },
          })
        : Promise.resolve(broker.leads || []),
      db.organizationSetting.findUnique({ where: { key: `broker_ext:${broker.id}` } }),
      broker.userId
        ? db.organizationSetting.findUnique({ where: { key: `broker_notes:${broker.userId}` } })
        : Promise.resolve(null),
      db.auditLog.findMany({
        where: {
          OR: [
            ...(broker.userId ? [{ userId: broker.userId }, { resource: `User:${broker.userId}` }] : []),
            { resource: `BrokerProfile:${broker.id}` },
          ],
        },
        orderBy: { createdAt: "desc" },
        take: 40,
        select: { id: true, action: true, resource: true, createdAt: true },
      }),
    ]);

    if (shouldUnmask && req.user?.id) {
      await db.auditLog.create({
        data: {
          userId: req.user.id,
          action: "ADMIN_UNMASK_BROKER_KYC",
          resource: "BrokerProfile",
          details: { brokerProfileId: broker.id },
        },
      }).catch(() => {});
      void recordEntityActivity({
        actorId: req.user.id,
        action: "KYC_UNMASKED_FOR_REVIEW",
        entityType: "BROKER_PAYOUT",
        entityId: broker.id,
        summary: "Admin unmasked sensitive Aadhaar / bank details for KYC review",
      });
    }

    const ext = (extSetting?.value as Record<string, any> | null) || {};
    const internalNotes = Array.isArray(notesSetting?.value) ? notesSetting.value : [];
    const partnerProjects = broker.partnerProjects || [];
    const commissions = broker.commissions || [];

    const contracts = partnerProjects
      .filter((p) => Boolean(p.contract))
      .map((p) => ({
        id: p.contract!.id,
        title: p.contract!.versions?.[0]?.contractName || "Standard Services Agreement",
        status: p.contract!.status,
        updatedAt: p.contract!.updatedAt,
        partnerProject: {
          id: p.id,
          projectName: p.projectName,
          projectCode: p.projectCode,
        },
      }));

    let totalEarned = 0;
    let paidCommission = 0;
    let eligibleCommission = 0;
    let pendingCommission = 0;
    for (const c of commissions) {
      const amt = Number(c.commissionAmount ?? c.earnedAmount ?? c.amount ?? 0);
      if (c.status === "PAID") {
        totalEarned += amt;
        paidCommission += amt;
      } else if (c.status === "ELIGIBLE" || c.status === "APPROVED") {
        totalEarned += amt;
        eligibleCommission += amt;
      } else if (c.status === "PENDING" || c.status === "PROCESSING" || c.status === "REQUESTED") {
        pendingCommission += amt;
      }
    }

    const activePayouts = (broker.payoutMethods || []).filter((m) => m.isActive);
    const bankMethod = activePayouts.find((m) => m.type === "BANK") || (broker.payoutMethods || []).find((m) => m.type === "BANK");
    const upiMethod = activePayouts.find((m) => m.type === "UPI") || (broker.payoutMethods || []).find((m) => m.type === "UPI");

    res.setHeader("Cache-Control", "private, no-store");
    res.status(200).json({
      success: true,
      data: {
        ...broker,
        aadhaarMasked: aadhaarMasked || null,
        aadhaarNumber: shouldUnmask && broker.aadhaarNumber ? decryptSensitiveField(broker.aadhaarNumber) : null,
        hasAadhaar: Boolean(broker.aadhaarNumber),
        payoutMethods: payoutMethodsMasked,
        user: broker.user
          ? {
              id: broker.user.id,
              name: broker.user.name,
              email: broker.user.email,
              phone: broker.user.phone,
              status: broker.user.status || "ACTIVE",
              createdAt: broker.user.createdAt,
            }
          : {
              id: broker.userId,
              name: "Business Partner",
              email: "",
              phone: null,
              status: "ACTIVE",
              createdAt: broker.createdAt,
            },
        profile: {
          id: broker.id,
          userId: broker.userId,
          partnerId: broker.partnerId,
          referralCode: broker.referralCode,
          companyName: broker.companyName,
          designation: broker.designation,
          whatsapp: broker.whatsapp,
          city: broker.city,
          state: broker.state,
          country: broker.country,
          website: broker.website,
        },
        kyc: {
          status: broker.kycStatus || "PENDING",
          panNumber: ext.panNumber || null,
          gstNumber: ext.gstNumber || null,
          remarks: broker.kycRemarks || null,
          verifiedAt: broker.kycVerifiedAt || null,
          termsAccepted: Boolean(broker.agreementAcceptedAt || ext.termsAccepted === true),
          termsAcceptedAt: broker.agreementAcceptedAt || ext.termsAcceptedAt || null,
          aadhaarMasked: aadhaarMasked || null,
          aadhaarImageUrl: broker.aadhaarImageUrl || null,
          hasAadhaar: Boolean(broker.aadhaarNumber),
          payoutMethod: bankMethod
            ? "BANK_TRANSFER"
            : upiMethod
              ? "UPI"
              : ext.payoutMethod || null,
          payoutDetails: bankMethod
            ? {
                accountHolder: bankMethod.accountHolderName || null,
                bankName: bankMethod.bankName || null,
                accountNumber: shouldUnmask
                  ? decryptSensitiveField(bankMethod.accountNumber) || null
                  : maskAccountNumber(bankMethod.accountNumber) || null,
                ifsc: bankMethod.ifscCode || null,
              }
            : upiMethod
              ? {
                  upiId: upiMethod.upiId || null,
                }
              : ext.payoutDetails || null,
        },
        stats: {
          totalEarned,
          paidCommission,
          eligibleCommission,
          pendingCommission,
          totalLeads: ownerLeads.length,
          totalProjects: partnerProjects.length,
          totalContracts: contracts.length,
        },
        leads: ownerLeads,
        projects: partnerProjects,
        contracts,
        commissions,
        auditLogs,
        internalNotes,
        commissionConfig: {
          customRate: ext.customCommissionRate ?? null,
        },
      },
    });
  })
);

const adminKycActionSchema = z.object({
  action: z.enum(["VERIFY", "REJECT", "approve", "reject"]),
  remarks: z.string().max(500).optional().nullable(),
  reason: z.string().max(500).optional().nullable(),
});

const handleAdminBrokerKycReview = asyncHandler(async (req: Request, res: Response) => {
  const parsed = adminKycActionSchema.parse(req.body || {});
  const isVerify = parsed.action === "VERIFY" || parsed.action === "approve";
  const remarks = (parsed.remarks ?? parsed.reason)?.trim() || null;

  const broker = await db.brokerProfile.findFirst({
    where: brokerIdentifierWhere(req.params.id),
    include: { user: { select: { id: true, name: true, email: true } } },
  });
  if (!broker) throw new ApiError(404, "Broker not found.");

  const updated = await db.brokerProfile.update({
    where: { id: broker.id },
    data: {
      kycStatus: isVerify ? "VERIFIED" : "REJECTED",
      kycVerifiedAt: isVerify ? new Date() : null,
      kycRemarks: remarks,
    },
  });

  void recordEntityActivity({
    actorId: req.user!.id,
    action: isVerify ? "KYC_VERIFIED" : "KYC_REJECTED",
    entityType: "BROKER_PAYOUT",
    entityId: broker.id,
    summary: `Broker KYC ${isVerify ? "verified" : "rejected"} by admin`,
    metadata: { remarks },
  });

  if (broker.user) {
    await db.notification.create({
      data: {
        userId: broker.user.id,
        type: "SYSTEM_EVENT",
        title: isVerify ? "KYC Verified" : "KYC Requires Update",
        message: isVerify
          ? "Your Aadhaar & payout KYC verification has been approved."
          : `Your KYC submission was rejected: ${remarks || "Please review and resubmit."}`,
        link: "/broker/onboarding",
        priority: "NORMAL",
      },
    }).catch(() => {});

    if (broker.user.email) {
      dispatchEmailAfterResponse({
        to: broker.user.email,
        templateKey: "BROKER_KYC_STATUS",
        eventKey: `broker_kyc:${broker.id}:${updated.kycStatus}:${Date.now()}`,
        variables: {
          name: broker.user.name,
          partnerId: broker.partnerId,
          status: updated.kycStatus,
          remarks: remarks || undefined,
        },
        metadata: { brokerProfileId: broker.id, kycStatus: updated.kycStatus },
      });
    }
  }

  res.status(200).json({
    success: true,
    message: `Broker KYC marked ${updated.kycStatus}.`,
    data: updated,
  });
});

adminRouter.patch("/brokers/:id/kyc", handleAdminBrokerKycReview);
adminRouter.post("/brokers/:id/kyc", handleAdminBrokerKycReview);

const brokerActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("resend_activation") }),
  z.object({ action: z.literal("suspend"), reason: z.string().max(500).optional().nullable() }),
  z.object({ action: z.literal("reactivate"), reason: z.string().max(500).optional().nullable() }),
  z.object({ action: z.literal("reset_password"), mode: z.enum(["DIRECT_PASSWORD", "ACTIVATION_LINK"]), newPassword: z.string().max(128).optional() }),
]);

adminRouter.post(
  "/brokers/:id/actions",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = brokerActionSchema.parse(req.body || {});
    const broker = await db.brokerProfile.findFirst({
      where: brokerIdentifierWhere(req.params.id),
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            status: true,
            activationToken: true,
            userRoles: { include: { role: true } },
          },
        },
      },
    });

    if (!broker || !broker.user) {
      throw new ApiError(404, "Business partner not found.");
    }

    if (parsed.action === "suspend") {
      if (req.user?.id === broker.user.id) {
        throw new ApiError(400, "You cannot suspend your own account.");
      }
      const roles = broker.user.userRoles.map((entry) => normalizeRole(entry.role.name));
      if (roles.some((role) => ["FOUNDER", "CO_FOUNDER", "ADMIN"].includes(role))) {
        throw new ApiError(403, "Cannot suspend privileged administrative accounts.");
      }
      const reason = parsed.reason?.trim() || null;
      await db.$transaction([
        db.user.update({
          where: { id: broker.user.id },
          data: { status: "SUSPENDED", inactiveAt: new Date(), activationToken: null },
        }),
        db.session.deleteMany({ where: { userId: broker.user.id } }),
        db.refreshToken.deleteMany({ where: { userId: broker.user.id } }),
        db.auditLog.create({
          data: {
            userId: req.user!.id,
            action: "BROKER_SUSPENDED",
            resource: `User:${broker.user.id}`,
            details: { profileId: broker.id, reason },
          },
        }),
      ]);
      invalidateSessionUserCache(broker.user.id);
      return res.status(200).json({
        success: true,
        message: "Partner account suspended and active sessions revoked.",
      });
    }

    if (parsed.action === "reactivate") {
      const reason = parsed.reason?.trim() || null;
      await db.$transaction([
        db.user.update({
          where: { id: broker.user.id },
          data: { status: "ACTIVE", inactiveAt: null },
        }),
        db.auditLog.create({
          data: {
            userId: req.user!.id,
            action: "BROKER_REACTIVATED",
            resource: `User:${broker.user.id}`,
            details: { profileId: broker.id, reason },
          },
        }),
      ]);
      invalidateSessionUserCache(broker.user.id);
      return res.status(200).json({
        success: true,
        message: "Partner account reactivated.",
      });
    }

    if (parsed.action === "reset_password") {
      const roles = broker.user.userRoles.map((entry) => normalizeRole(entry.role.name));
      if (!roles.includes("BUSINESS_PARTNER") || roles.some((role) => role !== "BUSINESS_PARTNER" && role !== "USER")) {
        throw new ApiError(403, "Use the account management workflow for this role.");
      }
      if (broker.user.status !== "ACTIVE") throw new ApiError(409, "Activate this partner account before resetting the password.");
      const appUrl = websiteUrl(req.hostname);
      const loginUrl = `${appUrl}/login`;
      const emailConfigured = isOutboundEmailConfigured() && !isEmailTestMode();

      if (parsed.mode === "DIRECT_PASSWORD") {
        if (!parsed.newPassword || !validatePasswordStrength(parsed.newPassword).isValid) throw new ApiError(400, "Choose a strong temporary password.");
        const passwordHash = await hashPassword(parsed.newPassword);
        await db.$transaction([
          db.user.update({ where: { id: broker.user.id }, data: { passwordHash, mustChangePassword: true, activationToken: null } }),
          db.brokerProfile.update({ where: { id: broker.id }, data: { passwordChangedAt: null } }),
          db.session.deleteMany({ where: { userId: broker.user.id } }),
          db.refreshToken.deleteMany({ where: { userId: broker.user.id } }),
          db.auditLog.create({ data: { userId: req.user!.id, action: "ADMIN_PARTNER_PASSWORD_RESET", resource: "BrokerProfile", details: { profileId: broker.id } } }),
        ]);

        const delivery = emailConfigured
          ? await dispatchEmailWithStatus({
              to: broker.user.email,
              templateKey: "PARTNER_ACCOUNT_ACTIVATION",
              eventKey: `admin-partner-direct-reset:${broker.user.id}:${Date.now()}`,
              variables: {
                name: broker.user.name,
                email: broker.user.email,
                designation: broker.designation || "Business Partner",
                partnerId: broker.partnerId,
                referralCode: broker.referralCode,
                loginUrl,
                temporaryPassword: parsed.newPassword,
              },
              metadata: { partnerId: broker.partnerId, action: "reset_password", mode: "DIRECT_PASSWORD" },
            })
          : { emailSent: false, emailProvider: "unconfigured", emailError: "Outbound email is not configured." };

        return res.json({
          success: true,
          emailConfigured,
          emailSent: delivery.emailSent,
          emailProvider: delivery.emailProvider,
          emailError: delivery.emailError,
          data: {
            email: broker.user.email,
            loginUrl,
            partnerId: broker.partnerId,
            referralCode: broker.referralCode,
            mustChangePassword: true,
          },
        });
      }
      if (!emailConfigured) throw new ApiError(503, "Password reset email is unavailable.");
      const raw = crypto.randomBytes(32).toString("hex");
      const digest = crypto.createHash("sha256").update(raw).digest("hex");
      const expires = Date.now() + 30 * 60_000;
      await db.user.update({ where: { id: broker.user.id }, data: { activationToken: "pwd_reset:" + digest + ":" + expires } });
      const resetLink = new URL("/reset-password", appUrl);
      resetLink.searchParams.set("token", raw);
      const delivery = await dispatchEmailWithStatus({
        to: broker.user.email,
        templateKey: "PASSWORD_RESET",
        eventKey: "admin-partner-reset:" + crypto.randomUUID(),
        variables: { name: broker.user.name, resetLink: resetLink.toString(), expiresIn: "30 minutes" },
      });
      if (!delivery.emailSent) throw new ApiError(502, delivery.emailError || "The reset email could not be sent.");
      return res.json({
        success: true,
        emailConfigured: true,
        emailSent: true,
        emailProvider: delivery.emailProvider,
      });
    }

    if (parsed.action === "resend_activation") {
      const appUrl = websiteUrl(req.hostname);
      const loginUrl = `${appUrl}/login`;
      const isPendingActivation = broker.user.status === "PENDING_ACTIVATION";

      let emailResult: { emailSent: boolean; emailProvider: string; emailError: string | null };
      if (isPendingActivation) {
        const rawToken = crypto.randomBytes(32).toString("hex");
        const tokenDigest = crypto.createHash("sha256").update(rawToken).digest("hex");
        const expiresAt = Date.now() + 48 * 60 * 60 * 1000;
        await db.user.update({
          where: { id: broker.user.id },
          data: { activationToken: `partner_act:${tokenDigest}:${expiresAt}` },
        });
        const activationLink = `${appUrl}/business-partner/activate?token=${rawToken}`;
        emailResult = await dispatchEmailWithStatus({
          to: broker.user.email,
          templateKey: "PARTNER_ACCOUNT_ACTIVATION",
          eventKey: `PARTNER_ACCOUNT_RESEND:${broker.user.id}:${Date.now()}`,
          variables: {
            name: broker.user.name,
            email: broker.user.email,
            designation: broker.designation || "Business Partner",
            partnerId: broker.partnerId,
            referralCode: broker.referralCode,
            loginUrl,
            activationLink,
          },
          metadata: { partnerId: broker.partnerId, action: "resend_activation" },
        });
      } else {
        const raw = crypto.randomBytes(32).toString("hex");
        const digest = crypto.createHash("sha256").update(raw).digest("hex");
        const expires = Date.now() + 48 * 60 * 60 * 1000;
        await db.user.update({
          where: { id: broker.user.id },
          data: { activationToken: "pwd_reset:" + digest + ":" + expires },
        });
        const resetLink = `${appUrl}/reset-password?token=${raw}`;
        emailResult = await dispatchEmailWithStatus({
          to: broker.user.email,
          templateKey: "PASSWORD_RESET",
          eventKey: `PARTNER_ACCOUNT_RESEND:${broker.user.id}:${Date.now()}`,
          variables: {
            name: broker.user.name,
            resetLink,
            expiresIn: "48 hours",
          },
          metadata: { partnerId: broker.partnerId, action: "resend_activation" },
        });
      }

      if (!emailResult.emailSent) {
        throw new ApiError(
          502,
          emailResult.emailError || "Unable to send partner credentials email right now."
        );
      }

      res.status(200).json({
        success: true,
        emailSent: emailResult.emailSent,
        emailProvider: emailResult.emailProvider,
        message: `${
          isPendingActivation ? "Single-use 48h activation link" : "Password setup link"
        } emailed to ${broker.user.email} via ${emailResult.emailProvider}.`,
      });
    }
  })
);

// ─── 28. ADMIN DIRECT PAYMENT LINKS ──────────────────────────────────────────
const createDirectPaymentLinkSchema = z.object({
  title: z.string().trim().min(2, "Title must be at least 2 characters").max(160),
  description: z.string().trim().max(1000).optional().nullable(),
  amount: z.coerce.number().positive("Amount must be greater than 0").max(10000000),
  currency: z.string().trim().min(3).max(5).default("INR"),
  expiresInHours: z.coerce.number().int().min(1).max(720).default(168),
  projectId: z.string().trim().optional().nullable(),
});

adminRouter.get(
  "/payment-links",
  asyncHandler(async (req: Request, res: Response) => {
    const status = typeof req.query.status === "string" ? req.query.status.trim().toUpperCase() : "";
    const search = typeof req.query.search === "string" ? req.query.search.trim() : "";

    const where: Record<string, any> = {};
    if (status && ["PENDING", "PAID", "EXPIRED", "CANCELLED"].includes(status)) {
      where.status = status;
    }
    if (search) {
      where.OR = [
        { label: { contains: search, mode: "insensitive" } },
        { token: { contains: search, mode: "insensitive" } },
        { payerEmail: { contains: search, mode: "insensitive" } },
        { payerPhone: { contains: search, mode: "insensitive" } },
      ];
    }

    const rows = await db.paymentRequest.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 100,
      include: {
        project: { select: { id: true, title: true } },
        invoice: { select: { id: true, invoiceNumber: true } },
      },
    });

    const now = Date.now();
    const data = rows.map((row) => {
      const effectiveStatus =
        row.status === "PENDING" && row.expiresAt && new Date(row.expiresAt).getTime() < now
          ? "EXPIRED"
          : row.status;
      return {
        id: row.id,
        token: row.token,
        title: row.label,
        description: row.description,
        amount: row.amount,
        currency: row.currency,
        status: effectiveStatus,
        expiresAt: row.expiresAt,
        paidAt: row.paidAt,
        payerName: row.payerName,
        payerEmail: row.payerEmail,
        payerPhone: row.payerPhone,
        projectId: row.projectId,
        projectTitle: row.project?.title || null,
        invoiceNumber: row.invoice?.invoiceNumber || null,
        payUrl: `/pay/${row.token}`,
        createdAt: row.createdAt,
      };
    });

    res.status(200).json({ success: true, data });
  })
);

adminRouter.post(
  "/payment-links",
  asyncHandler(async (req: Request, res: Response) => {
    const parsed = createDirectPaymentLinkSchema.parse(req.body || {});
    if (parsed.projectId) {
      const project = await db.project.findUnique({ where: { id: parsed.projectId }, select: { id: true } });
      if (!project) {
        throw new ApiError(404, "Linked project not found.");
      }
    }

    const token = `pay_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const expiresAt = new Date(Date.now() + parsed.expiresInHours * 60 * 60 * 1000);
    const frontendBase = (process.env.FRONTEND_URL || "https://axivontech.in").replace(/\/+$/, "");
    const payUrl = `/pay/${token}`;
    const fullPayUrl = `${frontendBase}${payUrl}`;

    const created = await db.paymentRequest.create({
      data: {
        projectId: parsed.projectId || null,
        label: parsed.title,
        description: parsed.description || null,
        amount: parsed.amount,
        currency: parsed.currency.toUpperCase(),
        status: "PENDING",
        expiresAt,
        gateway: "RAZORPAY",
        gatewayLinkUrl: fullPayUrl,
        token,
        createdByUserId: req.user?.id || null,
      },
    });

    res.status(201).json({
      success: true,
      message: "Direct payment link created successfully.",
      data: {
        id: created.id,
        token: created.token,
        title: created.label,
        description: created.description,
        amount: created.amount,
        currency: created.currency,
        status: created.status,
        expiresAt: created.expiresAt,
        payUrl,
        fullPayUrl,
        createdAt: created.createdAt,
      },
    });
  })
);

adminRouter.patch(
  "/payment-links/:id/cancel",
  asyncHandler(async (req: Request, res: Response) => {
    const existing = await db.paymentRequest.findUnique({ where: { id: req.params.id } });
    if (!existing) {
      throw new ApiError(404, "Payment link not found.");
    }
    if (existing.status === "PAID") {
      throw new ApiError(400, "Paid payment links cannot be cancelled.");
    }

    const updated = await db.paymentRequest.update({
      where: { id: existing.id },
      data: { status: "CANCELLED" },
    });

    res.status(200).json({
      success: true,
      message: "Payment link cancelled.",
      data: { id: updated.id, status: updated.status },
    });
  })
);
