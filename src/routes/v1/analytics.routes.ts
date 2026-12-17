import { Router } from "express";
import { requireAuth } from "../../middleware/auth";
import { asyncHandler } from "../../middleware/error";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { DateRangePreset, resolveDateRange } from "@/lib/bi/date-filters";
import { BusinessIntelligenceService } from "@/lib/bi/metrics";
import { db } from "@/lib/db";
import { CsvColumn, generateCsv } from "@/lib/bi/csv-export";

export const analyticsRouter = Router();
analyticsRouter.use(requireAuth);

analyticsRouter.get(
  "/delivery",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "admin:access");

    const { searchParams } = new URL(req.url, "http://localhost");
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const dateRange = resolveDateRange(preset, customStart, customEnd);
    const delivery =
      await BusinessIntelligenceService.getDeliveryAnalytics(dateRange);

    return res.json({
      success: true,
      data: delivery,
    });
  }),
);

analyticsRouter.get(
  "/export",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const { searchParams } = new URL(req.url, "http://localhost");
    const reportType = searchParams.get("reportType") || "leads";
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const { startDate, endDate } = resolveDateRange(
      preset,
      customStart,
      customEnd,
    );

    let csvContent = "";
    const filename = `axivon_${reportType}_${new Date().toISOString().slice(0, 10)}.csv`;

    // 1. Leads Report (Requires admin:access)
    if (reportType === "leads") {
      await requirePermission(userId, "admin:access");
      const leads = await db.lead.findMany({
        where: { createdAt: { gte: startDate, lte: endDate } },
        orderBy: { createdAt: "desc" },
        take: 1000,
      });

      const columns: CsvColumn<any>[] = [
        { header: "Lead Code", accessor: (r) => r.leadCode },
        { header: "Client Name", accessor: (r) => r.name },
        { header: "Email", accessor: (r) => r.email },
        { header: "Phone", accessor: (r) => r.phone || "N/A" },
        { header: "Company", accessor: (r) => r.companyName || "N/A" },
        {
          header: "Service Interest",
          accessor: (r) => r.serviceInterest || "General",
        },
        { header: "Source", accessor: (r) => r.source },
        { header: "Status", accessor: (r) => r.status },
        { header: "Qualification", accessor: (r) => r.qualificationStatus },
        { header: "Created At", accessor: (r) => r.createdAt.toISOString() },
      ];
      csvContent = generateCsv(leads, columns);
    }
    // 2. Projects Report (Requires admin:access)
    else if (reportType === "projects") {
      await requirePermission(userId, "admin:access");
      const [partnerProjects, directProjects] = await Promise.all([
        db.partnerProject.findMany({
          where: { createdAt: { gte: startDate, lte: endDate } },
          orderBy: { createdAt: "desc" },
          take: 1000,
        }),
        db.project.findMany({
          where: { createdAt: { gte: startDate, lte: endDate } },
          include: { client: true },
          orderBy: { createdAt: "desc" },
          take: 1000,
        }),
      ]);

      const combinedProjects = [
        ...directProjects.map((p) => ({
          projectCode: `PRJ-${p.id.slice(-6).toUpperCase()}`,
          projectName: p.title || p.name || "Untitled Project",
          clientName: p.client?.fullName || "Direct Client",
          companyName: p.client?.companyName || "N/A",
          service: p.serviceType || "CUSTOM_SOFTWARE",
          status: p.status,
          budget: p.quotedAmount
            ? `${p.currency} ${p.quotedAmount.toLocaleString("en-IN")}`
            : "N/A",
          finalValue: p.quotedAmount || 0,
          type: "DIRECT",
          createdAt: p.createdAt.toISOString(),
        })),
        ...partnerProjects.map((p) => ({
          projectCode: p.projectCode,
          projectName: p.projectName,
          clientName: p.clientName,
          companyName: p.companyName || "N/A",
          service: p.requiredService,
          status: p.status,
          budget: p.projectBudget || "N/A",
          finalValue: p.finalProjectValue || 0,
          type: "PARTNER",
          createdAt: p.createdAt.toISOString(),
        })),
      ].sort(
        (a, b) =>
          new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
      );

      const columns: CsvColumn<any>[] = [
        { header: "Project Code", accessor: (r) => r.projectCode },
        { header: "Project Name", accessor: (r) => r.projectName },
        { header: "Type", accessor: (r) => r.type },
        { header: "Client Name", accessor: (r) => r.clientName },
        { header: "Company", accessor: (r) => r.companyName },
        { header: "Service", accessor: (r) => r.service },
        { header: "Status", accessor: (r) => r.status },
        { header: "Budget", accessor: (r) => r.budget },
        { header: "Final Value (INR)", accessor: (r) => r.finalValue },
        { header: "Created At", accessor: (r) => r.createdAt },
      ];
      csvContent = generateCsv(combinedProjects, columns);
    }
    // 3. Partner Applications Report
    else if (reportType === "partners") {
      await requirePermission(userId, "admin:access");
      const apps = await db.businessPartnerApplication.findMany({
        where: { createdAt: { gte: startDate, lte: endDate } },
        orderBy: { createdAt: "desc" },
        take: 1000,
      });

      const columns: CsvColumn<any>[] = [
        { header: "Application Code", accessor: (r) => r.applicationCode },
        { header: "Applicant Name", accessor: (r) => r.fullName },
        { header: "Email", accessor: (r) => r.email },
        { header: "Company", accessor: (r) => r.companyName || "N/A" },
        { header: "Business Type", accessor: (r) => r.businessType },
        { header: "Status", accessor: (r) => r.status },
        { header: "Created At", accessor: (r) => r.createdAt.toISOString() },
      ];
      csvContent = generateCsv(apps, columns);
    }
    // 4. Tasks Report
    else if (reportType === "tasks") {
      await requirePermission(userId, "admin:access");
      const tasks = await db.task.findMany({
        where: { createdAt: { gte: startDate, lte: endDate } },
        include: { user: { select: { name: true, email: true } } },
        orderBy: { createdAt: "desc" },
        take: 1000,
      });

      const columns: CsvColumn<any>[] = [
        { header: "Task ID", accessor: (r) => r.id },
        { header: "Title", accessor: (r) => r.title },
        { header: "Assignee", accessor: (r) => r.user?.name || "Unassigned" },
        { header: "Priority", accessor: (r) => r.priority },
        { header: "Status", accessor: (r) => r.status },
        {
          header: "Due Date",
          accessor: (r) =>
            r.dueDate ? r.dueDate.toISOString().slice(0, 10) : "N/A",
        },
        { header: "Created At", accessor: (r) => r.createdAt.toISOString() },
      ];
      csvContent = generateCsv(tasks, columns);
    }
    // 5. Automation Audit Log
    else if (reportType === "automations") {
      await requirePermission(userId, "admin:access");
      const execs = await db.automationExecution.findMany({
        where: { executedAt: { gte: startDate, lte: endDate } },
        include: { automation: { select: { name: true, triggerType: true } } },
        orderBy: { executedAt: "desc" },
        take: 1000,
      });

      const columns: CsvColumn<any>[] = [
        { header: "Execution ID", accessor: (r) => r.id },
        {
          header: "Workflow Name",
          accessor: (r) => r.automation?.name || "Unknown",
        },
        { header: "Trigger Event", accessor: (r) => r.triggerEvent },
        { header: "Status", accessor: (r) => r.status },
        { header: "Dedup Key", accessor: (r) => r.dedupKey || "N/A" },
        { header: "Executed At", accessor: (r) => r.executedAt.toISOString() },
      ];
      csvContent = generateCsv(execs, columns);
    } else {
      throw new ApiError(400, `Unsupported report type: ${reportType}`);
    }

    // Log the export in AuditLog
    await db.auditLog
      .create({
        data: {
          userId,
          action: "REPORT_EXPORT_GENERATED",
          resource: reportType,
          details: { reportType, preset, startDate, endDate },
        },
      })
      .catch(() => {});

    return res
      .set({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, max-age=0",
      })
      .send(csvContent);
  }),
);

analyticsRouter.get(
  "/finance",
  asyncHandler(async (req, res) => {
    const userId = req.user!.id;

    const user = await db.user.findUnique({
      where: { id: userId },
      include: {
        userRoles: {
          include: {
            role: {
              include: {
                rolePermissions: { include: { permission: true } },
              },
            },
          },
        },
      },
    });

    if (!user || user.status === "INACTIVE") {
      throw new ApiError(401, "Unauthorized");
    }

    // Strict Role Validation: Founder, Co-Founder, or explicit reports.finance.view permission
    const isFounder = user.userRoles.some((ur) =>
      ["FOUNDER", "CO_FOUNDER"].includes(ur.role.name),
    );
    const hasFinancePerm = user.userRoles.some((ur) =>
      ur.role.rolePermissions.some(
        (rp) => rp.permission.name === "reports.finance.view",
      ),
    );

    if (!isFounder && !hasFinancePerm) {
      throw new ApiError(
        403,
        "Forbidden: Financial analytics and revenue data require Founder or Finance authorization.",
      );
    }

    const { searchParams } = new URL(req.url, "http://localhost");
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const dateRange = resolveDateRange(preset, customStart, customEnd);
    const finance =
      await BusinessIntelligenceService.getFinancialAnalytics(dateRange);

    return res.json({
      success: true,
      data: finance,
    });
  }),
);

analyticsRouter.get(
  "/overview",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "admin:access");

    const { searchParams } = new URL(req.url, "http://localhost");
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const dateRange = resolveDateRange(preset, customStart, customEnd);
    const overview =
      await BusinessIntelligenceService.getBusinessOverview(dateRange);

    return res.json({
      success: true,
      data: overview,
    });
  }),
);

analyticsRouter.get(
  "/partners",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "admin:access");

    const { searchParams } = new URL(req.url, "http://localhost");
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const dateRange = resolveDateRange(preset, customStart, customEnd);
    const partners =
      await BusinessIntelligenceService.getPartnerAnalytics(dateRange);

    return res.json({
      success: true,
      data: partners,
    });
  }),
);

analyticsRouter.get(
  "/sales",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "admin:access");

    const { searchParams } = new URL(req.url, "http://localhost");
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const dateRange = resolveDateRange(preset, customStart, customEnd);
    const sales =
      await BusinessIntelligenceService.getSalesAnalytics(dateRange);

    return res.json({
      success: true,
      data: sales,
    });
  }),
);

analyticsRouter.get(
  "/system",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "admin:access");

    const { searchParams } = new URL(req.url, "http://localhost");
    const preset =
      (searchParams.get("preset") as DateRangePreset) || "last_30_days";
    const customStart = searchParams.get("startDate");
    const customEnd = searchParams.get("endDate");

    const dateRange = resolveDateRange(preset, customStart, customEnd);
    const system =
      await BusinessIntelligenceService.getPlatformHealth(dateRange);

    return res.json({
      success: true,
      data: system,
    });
  }),
);

type ReconciliationFlag =
  | "PAID_WITHOUT_RECEIPT"
  | "REFUNDED_WITHOUT_ID"
  | "WEBHOOK_DB_MISMATCH"
  | "STALE_PENDING_PAYMENT"
  | "MISSING_CORRELATION_ID";

analyticsRouter.get(
  "/reconciliation",
  asyncHandler(async (req, res) => {
    await requirePermission(req.user!.id, "admin:access");

    const { searchParams } = new URL(req.url, "http://localhost");
    const staleHoursRaw = Number(searchParams.get("staleHours") || "24");
    const staleHours = Number.isFinite(staleHoursRaw)
      ? Math.min(Math.max(staleHoursRaw, 1), 720)
      : 24;
    const limitRaw = Number(searchParams.get("limit") || "100");
    const limit = Number.isFinite(limitRaw)
      ? Math.min(Math.max(Math.trunc(limitRaw), 1), 500)
      : 100;

    const nowMs = Date.now();
    const staleThresholdMs = staleHours * 3600 * 1000;

    const [paymentRequests, brokerProfiles, auditLogs] = await Promise.all([
      db.paymentRequest.findMany({
        take: limit,
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          projectId: true,
          partnerProjectId: true,
          label: true,
          amount: true,
          currency: true,
          status: true,
          gateway: true,
          gatewayLinkId: true,
          razorpayOrderId: true,
          gatewayPaymentId: true,
          paymentMode: true,
          paidAt: true,
          expiresAt: true,
          createdAt: true,
          updatedAt: true,
          invoice: {
            select: {
              id: true,
              invoiceNumber: true,
            },
          },
        },
      }),
      db.brokerProfile.findMany({
        take: limit,
        where: {
          OR: [
            { onboardingFeeOrderId: { not: null } },
            { onboardingFeePaymentId: { not: null } },
            { onboardingFeePaidAt: { not: null } },
            { onboardingRefundId: { not: null } },
          ],
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          userId: true,
          onboardingFeeAmount: true,
          onboardingFeePaidAt: true,
          onboardingFeeOrderId: true,
          onboardingFeePaymentId: true,
          onboardingRefundId: true,
          onboardingRefundStatus: true,
          createdAt: true,
          updatedAt: true,
          user: {
            select: {
              id: true,
              name: true,
              email: true,
            },
          },
        },
      }),
      db.auditLog.findMany({
        take: 250,
        where: {
          action: {
            in: [
              "BROKER_ONBOARDING_FEE_PAID",
              "BROKER_ONBOARDING_REFUNDED",
              "PAYMENT_REQUEST_PAID",
              "PAYMENT_WEBHOOK_RECEIVED",
              "PAYMENT_WEBHOOK_REFUNDED",
              "RAZORPAY_WEBHOOK_PROCESSED",
              "STRIPE_WEBHOOK_PROCESSED",
            ],
          },
        },
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          action: true,
          resource: true,
          details: true,
          createdAt: true,
        },
      }),
    ]);

    const parseDetails = (details: unknown): Record<string, unknown> =>
      details && typeof details === "object" && !Array.isArray(details)
        ? (details as Record<string, unknown>)
        : {};

    const byFlag: Record<ReconciliationFlag, number> = {
      PAID_WITHOUT_RECEIPT: 0,
      REFUNDED_WITHOUT_ID: 0,
      WEBHOOK_DB_MISMATCH: 0,
      STALE_PENDING_PAYMENT: 0,
      MISSING_CORRELATION_ID: 0,
    };

    const reconciledPayments = paymentRequests.map((pr: any) => {
      const matchedLogs = auditLogs.filter((log: any) => {
        const d = parseDetails(log.details);
        return (
          d.paymentRequestId === pr.id ||
          (pr.razorpayOrderId && d.orderId === pr.razorpayOrderId) ||
          (pr.gatewayPaymentId && d.paymentId === pr.gatewayPaymentId)
        );
      });

      const flags: ReconciliationFlag[] = [];
      const hasWebhookRefund = matchedLogs.some((log: any) => {
        const d = parseDetails(log.details);
        return (
          log.action.includes("REFUND") ||
          String(d.event || "").toLowerCase().includes("refund")
        );
      });
      const hasWebhookPaid = matchedLogs.some((log: any) => {
        const d = parseDetails(log.details);
        return (
          log.action === "PAYMENT_REQUEST_PAID" ||
          String(d.event || "").toLowerCase().includes("captured") ||
          String(d.event || "").toLowerCase().includes("paid")
        );
      });

      if (
        pr.status === "PAID" &&
        ((pr.paymentMode === "ONLINE" && !pr.gatewayPaymentId) || !pr.invoice)
      ) {
        flags.push("PAID_WITHOUT_RECEIPT");
      }
      if (
        (hasWebhookRefund && pr.status === "PENDING") ||
        (hasWebhookPaid && pr.status === "PENDING")
      ) {
        flags.push("WEBHOOK_DB_MISMATCH");
      }
      if (
        pr.status === "PENDING" &&
        nowMs - new Date(pr.createdAt).getTime() > staleThresholdMs
      ) {
        flags.push("STALE_PENDING_PAYMENT");
      }
      const correlationIds = matchedLogs
        .map((log: any) => parseDetails(log.details).correlationId)
        .filter((cid): cid is string => typeof cid === "string" && cid.length > 0);
      if (
        pr.status === "PAID" &&
        pr.paymentMode === "ONLINE" &&
        correlationIds.length === 0
      ) {
        flags.push("MISSING_CORRELATION_ID");
      }

      for (const f of flags) byFlag[f] += 1;

      return {
        kind: "PAYMENT_REQUEST" as const,
        id: pr.id,
        label: pr.label,
        amount: pr.amount,
        currency: pr.currency,
        status: pr.status,
        gateway: pr.gateway,
        paymentMode: pr.paymentMode,
        orderId: pr.razorpayOrderId,
        gatewayPaymentId: pr.gatewayPaymentId,
        invoiceNumber: pr.invoice?.invoiceNumber ?? null,
        paidAt: pr.paidAt,
        createdAt: pr.createdAt,
        correlationIds,
        webhookEventsCount: matchedLogs.length,
        flags,
        reconciled: flags.length === 0,
      };
    });

    const reconciledBrokerFees = brokerProfiles.map((bp: any) => {
      const matchedLogs = auditLogs.filter((log: any) => {
        const d = parseDetails(log.details);
        return (
          d.profileId === bp.id ||
          (bp.onboardingFeeOrderId && d.orderId === bp.onboardingFeeOrderId) ||
          (bp.onboardingFeePaymentId && d.paymentId === bp.onboardingFeePaymentId) ||
          (bp.onboardingRefundId && d.refundId === bp.onboardingRefundId)
        );
      });

      const flags: ReconciliationFlag[] = [];
      const hasWebhookRefund = matchedLogs.some((log: any) => {
        const d = parseDetails(log.details);
        return (
          log.action.includes("REFUND") ||
          String(d.event || "").toLowerCase().includes("refund")
        );
      });
      const hasPaidAudit = matchedLogs.some(
        (log: any) => log.action === "BROKER_ONBOARDING_FEE_PAID",
      );

      if (bp.onboardingFeePaidAt && !bp.onboardingFeePaymentId) {
        flags.push("PAID_WITHOUT_RECEIPT");
      }
      if (
        bp.onboardingRefundStatus &&
        ["INITIATED", "PROCESSED", "REFUNDED"].includes(
          String(bp.onboardingRefundStatus).toUpperCase(),
        ) &&
        !bp.onboardingRefundId
      ) {
        flags.push("REFUNDED_WITHOUT_ID");
      }
      if (
        (hasWebhookRefund &&
          (!bp.onboardingRefundStatus ||
            String(bp.onboardingRefundStatus).toUpperCase() === "NONE")) ||
        (hasPaidAudit && !bp.onboardingFeePaidAt)
      ) {
        flags.push("WEBHOOK_DB_MISMATCH");
      }
      if (
        bp.onboardingFeeOrderId &&
        !bp.onboardingFeePaidAt &&
        nowMs - new Date(bp.updatedAt).getTime() > staleThresholdMs
      ) {
        flags.push("STALE_PENDING_PAYMENT");
      }
      const correlationIds = matchedLogs
        .map((log: any) => parseDetails(log.details).correlationId)
        .filter((cid): cid is string => typeof cid === "string" && cid.length > 0);
      if (bp.onboardingFeePaidAt && correlationIds.length === 0) {
        flags.push("MISSING_CORRELATION_ID");
      }

      for (const f of flags) byFlag[f] += 1;

      return {
        kind: "BROKER_ONBOARDING_FEE" as const,
        id: bp.id,
        userId: bp.userId,
        partnerName: bp.user?.name ?? null,
        partnerEmail: bp.user?.email ?? null,
        amount: bp.onboardingFeeAmount ?? 499,
        currency: "INR",
        orderId: bp.onboardingFeeOrderId,
        paymentId: bp.onboardingFeePaymentId,
        paidAt: bp.onboardingFeePaidAt,
        refundId: bp.onboardingRefundId,
        refundStatus: bp.onboardingRefundStatus ?? "NONE",
        correlationIds,
        webhookEventsCount: matchedLogs.length,
        flags,
        reconciled: flags.length === 0,
      };
    });

    const allItems = [...reconciledPayments, ...reconciledBrokerFees];
    const mismatchCount = allItems.filter((item) => !item.reconciled).length;

    return res.json({
      success: true,
      data: {
        staleHours,
        summary: {
          totalPaymentRequests: reconciledPayments.length,
          totalBrokerFees: reconciledBrokerFees.length,
          matchedCount: allItems.length - mismatchCount,
          mismatchCount,
          stalePendingCount: byFlag.STALE_PENDING_PAYMENT,
          byFlag,
        },
        paymentRequests: reconciledPayments,
        brokerOnboardingFees: reconciledBrokerFees,
      },
    });
  }),
);
