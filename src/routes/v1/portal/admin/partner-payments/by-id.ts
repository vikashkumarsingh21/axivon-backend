import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";

export async function GET(
  req: Request,
  props: { params: Promise<{ [key: string]: string }> },
) {
  const params = await props.params;
  const userId = req.user!.id;
  await requirePermission(userId, "users:read");

  const payment = await db.partnerPayment.findUnique({
    where: { id: params.id },
    include: {
      partnerProject: {
        include: {
          brokerProfile: {
            select: { id: true, user: { select: { name: true, email: true } } },
          },
        },
      },
    },
  });
  if (!payment) throw new ApiError(404, "Payment not found.");

  return Response.json({ data: payment });
}

export async function PATCH(
  req: Request,
  props: { params: Promise<{ [key: string]: string }> },
) {
  const params = await props.params;
  const userId = req.user!.id;
  await requirePermission(userId, "users:write");

  const body = req.body;
  const { action, rejectionReason } = body;

  const payment = await db.partnerPayment.findUnique({
    where: { id: params.id },
    include: {
      partnerProject: {
        select: {
          id: true,
          projectCode: true,
          projectName: true,
          clientName: true,
          clientEmail: true,
          brokerProfileId: true,
          brokerProfile: { select: { id: true, userId: true } },
        },
      },
    },
  });
  if (!payment) throw new ApiError(404, "Payment not found.");

  const brokerUserId = payment.partnerProject.brokerProfile?.userId;
  const projectId = payment.partnerProject.id;
  const projectCode = payment.partnerProject.projectCode;
  const brokerProfileId = payment.partnerProject.brokerProfile?.id;

  if (action === "verify") {
    if (payment.status !== "SUBMITTED" && payment.status !== "UNDER_REVIEW") {
      throw new ApiError(
        400,
        "Payment must be in SUBMITTED or UNDER_REVIEW status to verify.",
      );
    }

    // Contract gate: verify contract is VERIFIED before allowing payment verification
    const contract = await db.partnerContract.findUnique({
      where: { partnerProjectId: projectId },
    });
    if (!contract || contract.status !== "VERIFIED") {
      throw new ApiError(
        400,
        "Project contract must be VERIFIED before payment can be verified.",
      );
    }

    // COMMISSION CALCULATION (supports broker custom rate override or active global rule)
    const extSetting =
      brokerProfileId && db.organizationSetting?.findUnique
        ? await db.organizationSetting.findUnique({
            where: { key: `broker_ext:${brokerProfileId}` },
          })
        : null;
    const customRate = (extSetting?.value as any)?.customCommissionRate;

    const activeRule = await db.commissionRule.findFirst({
      where: { isActive: true },
    });
    let commAmount = 0;
    let effectiveRate =
      activeRule?.type === "PERCENTAGE" ? activeRule.value : null;

    if (customRate != null && Number(customRate) > 0) {
      effectiveRate = Number(customRate);
      commAmount =
        Math.round(((payment.projectPrice * effectiveRate) / 100) * 100) / 100;
    } else if (activeRule && brokerProfileId) {
      if (activeRule.type === "PERCENTAGE") {
        commAmount =
          Math.round(((payment.projectPrice * activeRule.value) / 100) * 100) /
          100;
      } else {
        commAmount = Math.round(activeRule.value * 100) / 100;
      }
    }

    const transactionOps: any[] = [
      db.partnerPayment.update({
        where: { id: params.id },
        data: {
          status: "VERIFIED",
          verifiedAt: new Date(),
          verifiedById: userId,
        },
      }),
      db.partnerProject.update({
        where: { id: projectId },
        data: { status: "PROJECT_CONFIRMED" },
      }),
      db.auditLog.create({
        data: {
          userId,
          action: "PAYMENT_VERIFIED",
          resource: "PartnerPayment",
          details: {
            paymentId: params.id,
            projectCode,
            amount: payment.amountPaid,
          },
        },
      }),
    ];

    if (brokerUserId) {
      transactionOps.push(
        db.notification.create({
          data: {
            userId: brokerUserId,
            type: "SYSTEM",
            title: "Payment Verified",
            message: `Payment for project ${projectCode} has been verified. Your project is now confirmed!`,
            link: `/broker/projects/${projectId}`,
          },
        }),
      );
    }

    // Direct projects without valid broker attribution do not generate broker commissions
    if (activeRule && brokerProfileId) {
      // Idempotency guard: prevent duplicate commission creation if retried
      const existingCommission = await db.commission.findUnique({
        where: { partnerProjectId: projectId },
      });

      if (!existingCommission) {
        transactionOps.push(
          db.commission.create({
            data: {
              partnerProjectId: projectId,
              brokerProfileId: brokerProfileId,
              commissionRuleId: activeRule.id,
              projectValue: payment.projectPrice,
              commissionType: activeRule ? activeRule.type : "PERCENTAGE",
              commissionRate: effectiveRate,
              commissionAmount: commAmount,
              status: "ELIGIBLE",
              eligibleAt: new Date(),
            },
          }),
          db.auditLog.create({
            data: {
              userId,
              action: "COMMISSION_ELIGIBLE",
              resource: "Commission",
              details: { projectId, projectCode, amount: commAmount },
            },
          }),
        );

        if (brokerUserId) {
          transactionOps.push(
            db.notification.create({
              data: {
                userId: brokerUserId,
                type: "SYSTEM",
                title: "Commission Eligible",
                message: `Your commission for project ${projectCode} is now eligible.`,
                link: `/broker/commissions`,
              },
            }),
          );
        }
      }
    }

    await db.$transaction(transactionOps);

    // Dispatch Transactional Payment Receipt Email to Client and Internal Accounts
    try {
      const { sendTransactionalEmail } = await import("@/lib/email/service");
      const { getEmailConfig } = await import("@/lib/email/config");
      const emailConfig = getEmailConfig();

      const amountFormatted = `₹${(payment.amountPaid ?? 0).toLocaleString("en-IN")}`;
      const targetEmail =
        payment.partnerProject.clientEmail ||
        emailConfig.internalNotificationEmail;

      await sendTransactionalEmail({
        to: targetEmail,
        templateKey: "PAYMENT_RECEIVED",
        eventKey: `payment_verified:${payment.id}`,
        variables: {
          clientName: payment.partnerProject.clientName || "Valued Client",
          amount: amountFormatted,
          paymentCode:
            (payment as any).transactionRef ||
            `PAY-${params.id.slice(-6).toUpperCase()}`,
          invoiceNumber: `INV-${projectCode}`,
          projectCode,
          projectName:
            payment.partnerProject.projectName ||
            "Enterprise Software Solutions",
        },
        metadata: {
          paymentId: params.id,
          projectId,
          projectCode,
          amount: payment.amountPaid ?? 0,
          type: "PAYMENT_VERIFIED_RECEIPT",
        },
      });
    } catch (payEmailErr) {
      console.warn(
        "[PartnerPayments] Failed to dispatch payment receipt email:",
        payEmailErr,
      );
    }

    return Response.json({
      success: true,
      message: brokerProfileId
        ? "Payment verified. Project confirmed. Commission created."
        : "Payment verified. Direct project confirmed.",
    });
  }

  if (action === "reject") {
    if (!rejectionReason)
      throw new ApiError(400, "Rejection reason is required.");

    const rejectOps: any[] = [
      db.partnerPayment.update({
        where: { id: params.id },
        data: { status: "REJECTED", rejectionReason, rejectedAt: new Date() },
      }),
      db.partnerProject.update({
        where: { id: projectId },
        data: { status: "PAYMENT_PENDING" },
      }),
      db.auditLog.create({
        data: {
          userId,
          action: "PAYMENT_REJECTED",
          resource: "PartnerPayment",
          details: {
            paymentId: params.id,
            projectCode,
            reason: rejectionReason,
          },
        },
      }),
    ];

    if (brokerUserId) {
      rejectOps.push(
        db.notification.create({
          data: {
            userId: brokerUserId,
            type: "SYSTEM",
            title: "Payment Rejected",
            message: `Payment for project ${projectCode} was rejected. Reason: ${rejectionReason}`,
            link: `/broker/projects/${projectId}`,
          },
        }),
      );
    }

    await db.$transaction(rejectOps);

    return Response.json({ success: true, message: "Payment rejected." });
  }

  if (action === "request_info") {
    if (!rejectionReason)
      throw new ApiError(
        400,
        "Reason for requesting more information is required.",
      );

    const infoOps: any[] = [
      db.partnerPayment.update({
        where: { id: params.id },
        data: {
          status: "PENDING",
          rejectionReason,
          rejectedAt: null,
        },
      }),
      db.auditLog.create({
        data: {
          userId,
          action: "PAYMENT_MORE_INFO_REQUESTED",
          resource: "PartnerPayment",
          details: {
            paymentId: params.id,
            projectCode,
            reason: rejectionReason,
          },
        },
      }),
    ];

    if (brokerUserId) {
      infoOps.push(
        db.notification.create({
          data: {
            userId: brokerUserId,
            type: "SYSTEM",
            title: "Payment: More Information Required",
            message: `More information is needed for your payment on project ${projectCode}. Please update and resubmit.`,
            link: `/broker/projects/${projectId}`,
          },
        }),
      );
    }

    await db.$transaction(infoOps);

    return Response.json({
      success: true,
      message: "More information requested.",
    });
  }

  throw new ApiError(
    400,
    "Invalid action. Use 'verify', 'reject', or 'request_info'.",
  );
}
