import { db } from "@/lib/db";
import { dispatchEmail, dispatchEmailAfterResponse, getEmailConfig } from "@/lib/email/dispatch";
import { sendTransactionalEmail } from "@/lib/email/service";
import { provisionClientPortalAccount } from "@/lib/clients/provisioning";
import { CONTACT_CONFIG, getWhatsAppUrl } from "@/config/contact";
import { PaymentRequestStatus, ProjectStatus } from "@prisma/client";
import { createInAppNotification, notifyAdminsInApp, recordEntityActivity } from "@/lib/activity/audit";

export interface MarkPaymentPaidParams {
  paymentRequestId: string;
  gatewayPaymentId?: string | null;
  paidAt?: Date;
  metadata?: Record<string, any>;
  paymentMode?: "ONLINE" | "CASH" | string;
  cashReceivedById?: string | null;
  cashReceiptNote?: string | null;
}

/**
 * Handles the full automated workflow once a PaymentRequest is confirmed paid by a gateway webhook or checkout.
 * 1. Sets PaymentRequest status to PAID with timestamp & gateway payment ID.
 * 2. Auto-generates official Invoice record with unique invoice number.
 * 3. Records audit log in ClientActivityLog or AuditLog.
 * 4. Post-payment kickoff: Transitions project to IN_PROGRESS and sets start timestamp.
 * 5. Automated Client Portal Provisioning: Dispatches onboarding activation link.
 * 6. Milestone settlement logging if linked to ProjectMilestone or PartnerProjectMilestone.
 * 7. Dispatches PAYMENT_RECEIVED transactional email to the client with invoice details.
 * 8. Sends internal notification alert to Axivon management.
 */
export async function markPaymentRequestPaid(params: MarkPaymentPaidParams) {
  const { paymentRequestId, gatewayPaymentId, paidAt = new Date() } = params;

  const paymentRequest = await db.paymentRequest.findUnique({
    where: { id: paymentRequestId },
    include: {
      invoice: true,
      project: {
        include: {
          client: true,
        },
      },
      partnerProject: true,
      milestone: true,
      partnerMilestone: true,
    },
  });

  if (!paymentRequest) {
    throw new Error(`Payment request ${paymentRequestId} not found`);
  }

  // Idempotency: if already marked PAID and invoice exists, return existing
  if (paymentRequest.status === PaymentRequestStatus.PAID && paymentRequest.invoice) {
    return {
      paymentRequest,
      invoice: paymentRequest.invoice,
    };
  }

  // Generate unique invoice number: AXV-INV-YYYYMM-XXXXX
  const now = new Date();
  const yearMonth = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}`;
  const suffix = paymentRequest.id.slice(-5).toUpperCase();
  const invoiceNumber = `AXV-INV-${yearMonth}-${suffix}`;

  // Update PaymentRequest and Create Invoice in a transaction
  const result = await db.$transaction(async (tx) => {
    const updatedPayment = await tx.paymentRequest.update({
      where: { id: paymentRequestId },
      data: {
        status: PaymentRequestStatus.PAID,
        paidAt,
        gatewayPaymentId: gatewayPaymentId || paymentRequest.gatewayPaymentId,
        paymentMode: params.paymentMode || paymentRequest.paymentMode || "ONLINE",
        cashReceivedById: params.cashReceivedById || paymentRequest.cashReceivedById,
        cashReceiptNote: params.cashReceiptNote || paymentRequest.cashReceiptNote,
      },
    });

    let invoice = await tx.invoice.findUnique({
      where: { paymentRequestId },
    });

    if (!invoice) {
      let invTotalCost: number | null = null;
      let invPaidAmount: number | null = null;
      let invRemainingAmount: number | null = null;

      if (paymentRequest.projectId && paymentRequest.project) {
        const prevPaid = await tx.paymentRequest.aggregate({
          where: { projectId: paymentRequest.projectId, status: PaymentRequestStatus.PAID },
          _sum: { amount: true },
        });
        invPaidAmount = prevPaid._sum.amount || updatedPayment.amount;
        invTotalCost = Math.max(paymentRequest.project.quotedAmount || 0, invPaidAmount);
        invRemainingAmount = Math.max(0, invTotalCost - invPaidAmount);
      } else {
        invPaidAmount = updatedPayment.amount;
        invTotalCost = updatedPayment.amount;
        invRemainingAmount = 0;
      }

      invoice = await tx.invoice.create({
        data: {
          paymentRequestId,
          invoiceNumber,
          pdfUrl: `/api/invoices/temp/pdf`, // updated with real id below
          totalCost: invTotalCost,
          paidAmount: invPaidAmount,
          remainingAmount: invRemainingAmount,
          issuedAt: paidAt,
        },
      });

      invoice = await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          pdfUrl: `/api/v1/vault/invoices/${invoice.id}/pdf`,
        },
      });
    }

    // Record in ClientActivityLog
    if (paymentRequest.project?.clientId) {
      await tx.clientActivityLog.create({
        data: {
          clientId: paymentRequest.project.clientId,
          projectId: paymentRequest.projectId,
          action: "PAYMENT_RECEIVED",
          meta: {
            paymentRequestId: updatedPayment.id,
            invoiceNumber: invoice.invoiceNumber,
            invoiceId: invoice.id,
            amount: updatedPayment.amount,
            currency: updatedPayment.currency,
            label: updatedPayment.label,
            gateway: updatedPayment.gateway,
            gatewayPaymentId: updatedPayment.gatewayPaymentId,
            paidAt: paidAt.toISOString(),
          },
        },
      });
    } else if (paymentRequest.partnerProjectId) {
      await tx.auditLog.create({
        data: {
          action: "PAYMENT_RECEIVED",
          resource: "PaymentRequest",
          details: {
            partnerProjectId: paymentRequest.partnerProjectId,
            paymentRequestId: updatedPayment.id,
            invoiceNumber: invoice.invoiceNumber,
            amount: updatedPayment.amount,
            currency: updatedPayment.currency,
          },
        },
      });
    }

    // Milestone settlement log if tied to a direct or partner milestone
    if (paymentRequest.milestoneId && paymentRequest.project?.clientId) {
      await tx.clientActivityLog.create({
        data: {
          clientId: paymentRequest.project.clientId,
          projectId: paymentRequest.projectId,
          action: "MILESTONE_PAYMENT_SETTLED",
          meta: {
            milestoneId: paymentRequest.milestoneId,
            milestoneTitle: paymentRequest.milestone?.title,
            paymentRequestId: updatedPayment.id,
            amount: updatedPayment.amount,
            timestamp: paidAt.toISOString(),
          },
        },
      });
    } else if (paymentRequest.partnerMilestoneId && paymentRequest.partnerProjectId) {
      await tx.auditLog.create({
        data: {
          action: "PARTNER_MILESTONE_PAYMENT_SETTLED",
          resource: "PartnerProjectMilestone",
          details: {
            partnerProjectId: paymentRequest.partnerProjectId,
            partnerMilestoneId: paymentRequest.partnerMilestoneId,
            milestoneName: paymentRequest.partnerMilestone?.title,
            amount: updatedPayment.amount,
          },
        },
      });
    }

    return { updatedPayment, invoice };
  });

  if (paymentRequest.projectId) {
    void recordEntityActivity({
      action: "PAYMENT_VERIFIED",
      entityType: "PROJECT",
      entityId: paymentRequest.projectId,
      summary: `Payment ${result.invoice.invoiceNumber} (${paymentRequest.currency} ${paymentRequest.amount.toLocaleString("en-IN")}) verified`,
      metadata: {
        invoiceId: result.invoice.id,
        paymentRequestId: paymentRequest.id,
        gatewayPaymentId,
      },
    });
  }
  void notifyAdminsInApp({
    type: "PAYMENT_RECEIVED",
    title: `Payment Received: ${paymentRequest.currency} ${paymentRequest.amount.toLocaleString("en-IN")}`,
    message: `Invoice ${result.invoice.invoiceNumber} settled for ${paymentRequest.project?.title || paymentRequest.label}.`,
    link: paymentRequest.projectId ? `/admin/projects/${paymentRequest.projectId}` : "/admin/dashboard",
    entityType: "PROJECT",
    entityId: paymentRequest.projectId || result.invoice.id,
    priority: "HIGH",
    dedupKey: `payment_paid_${paymentRequest.id}`,
  });
  const clientUserId = paymentRequest.project?.clientUserId || paymentRequest.project?.client?.userId;
  if (clientUserId) {
    void createInAppNotification({
      userId: clientUserId,
      type: "PAYMENT_RECEIVED",
      title: `Payment Confirmed: ${result.invoice.invoiceNumber}`,
      message: `Thank you! Your payment of ${paymentRequest.currency} ${paymentRequest.amount.toLocaleString("en-IN")} is confirmed.`,
      link: "/client/dashboard",
      entityType: "PROJECT",
      entityId: paymentRequest.projectId || result.invoice.id,
      dedupKey: `client_payment_paid_${paymentRequest.id}`,
    });
  }

  // Compute cumulative paid amount & remaining balance
  let totalProjectCost = paymentRequest.amount;
  let paidToDate = paymentRequest.amount;
  let expectedCompletionDate: string | null = null;

  if (paymentRequest.projectId && paymentRequest.project) {
    const paidAgg = await db.paymentRequest.aggregate({
      where: {
        projectId: paymentRequest.projectId,
        status: PaymentRequestStatus.PAID,
      },
      _sum: { amount: true },
    });
    paidToDate = paidAgg._sum.amount || paymentRequest.amount;
    totalProjectCost = Math.max(paymentRequest.project.quotedAmount || 0, paidToDate);
    if (paymentRequest.project.dueDate) {
      expectedCompletionDate = paymentRequest.project.dueDate.toISOString().split("T")[0];
    }
    const nextPaymentStatus =
      totalProjectCost - paidToDate <= 0 ? "PAID_IN_FULL" : "PARTIALLY_PAID";

    const directProj = paymentRequest.project;
    const eligibleStatuses: string[] = [
      ProjectStatus.CONTRACT_SIGNED,
      ProjectStatus.CONTRACT_PENDING,
      ProjectStatus.PROPOSAL_SENT,
      ProjectStatus.INQUIRY,
    ];
    const shouldKickoff = eligibleStatuses.includes(directProj.status);
    if (db.project?.update) {
      await db.project.update({
        where: { id: directProj.id },
        data: {
          paidAmount: paidToDate,
          paymentStatus: nextPaymentStatus,
          ...(shouldKickoff
            ? {
                status: ProjectStatus.IN_PROGRESS,
                startDate: directProj.startDate || new Date(),
              }
            : {}),
        },
      });

      if (shouldKickoff && directProj.clientId && db.clientActivityLog?.create) {
        await db.clientActivityLog.create({
          data: {
            clientId: directProj.clientId,
            projectId: directProj.id,
            action: "PROJECT_KICKOFF",
            meta: {
              reason: "ADVANCE_PAYMENT_SETTLED",
              paymentRequestId: paymentRequest.id,
              newStatus: "IN_PROGRESS",
              timestamp: new Date().toISOString(),
            },
          },
        }).catch(() => {});
      }

      // Transition linked qualified Lead -> CONVERTED on verified payment
      if (db.lead?.updateMany) {
        await db.lead.updateMany({
          where: { convertedDirectProjectId: directProj.id, status: { not: "CONVERTED" } },
          data: { status: "CONVERTED", convertedAt: paidAt },
        }).catch(() => {});
      }
    }
  } else if (paymentRequest.partnerProjectId && paymentRequest.partnerProject) {
    const paidAgg = await db.paymentRequest.aggregate({
      where: {
        partnerProjectId: paymentRequest.partnerProjectId,
        status: PaymentRequestStatus.PAID,
      },
      _sum: { amount: true },
    });
    paidToDate = paidAgg._sum.amount || paymentRequest.amount;
    totalProjectCost = Math.max(
      (paymentRequest.partnerProject as any).finalPrice ||
        (paymentRequest.partnerProject as any).quotedAmount ||
        (paymentRequest.partnerProject as any).estimatedBudget ||
        0,
      paidToDate
    );
    const partnerProj = paymentRequest.partnerProject;
    const eligibleStatuses = [
      "CONTRACT_SIGNED",
      "CONTRACT_PENDING",
      "PROPOSAL_SENT",
      "PROJECT_REQUESTED",
      "APPROVED",
    ];
    if (eligibleStatuses.includes(partnerProj.status) && db.partnerProject?.update) {
      await db.partnerProject.update({
        where: { id: partnerProj.id },
        data: {
          status: "IN_PROGRESS",
          startedAt: partnerProj.startedAt || new Date(),
        },
      });

      if (db.auditLog?.create) {
        await db.auditLog.create({
          data: {
            action: "PROJECT_STARTED",
            resource: "PartnerProject",
            details: {
              projectId: partnerProj.id,
              reason: "ADVANCE_PAYMENT_SETTLED",
              paymentRequestId: paymentRequest.id,
            },
          },
        }).catch(() => {});
      }
    }
  }

  const remainingBalance = Math.max(0, totalProjectCost - paidToDate);

  // Resolve Client / Payer Contact Info (supports project, partner project, and direct payment links)
  const clientEmail =
    paymentRequest.project?.client?.email ||
    paymentRequest.partnerProject?.clientEmail ||
    paymentRequest.payerEmail ||
    undefined;
  const clientFullName =
    paymentRequest.project?.client?.fullName ||
    paymentRequest.partnerProject?.clientName ||
    paymentRequest.payerName ||
    "Client";
  const clientPhone =
    paymentRequest.project?.client?.phone ||
    paymentRequest.partnerProject?.clientPhone ||
    paymentRequest.payerPhone ||
    undefined;
  const companyName =
    paymentRequest.project?.client?.companyName ||
    paymentRequest.partnerProject?.companyName;
  const projectName =
    paymentRequest.project?.title ||
    paymentRequest.partnerProject?.projectName ||
    paymentRequest.label ||
    "Direct Payment";
  const projectCode =
    paymentRequest.partnerProject?.projectCode ||
    (paymentRequest.project ? `AXV-${paymentRequest.project.id.slice(-6).toUpperCase()}` : "AXV-PAY");

  // Automated Client Portal Account Provisioning (only for project/partner-linked payments)
  if (clientEmail && (paymentRequest.projectId || paymentRequest.partnerProjectId)) {
    try {
      await provisionClientPortalAccount({
        email: clientEmail,
        fullName: clientFullName,
        phone: clientPhone,
        projectId: paymentRequest.projectId,
        partnerProjectId: paymentRequest.partnerProjectId,
        clientId: paymentRequest.project?.clientId,
        companyName,
        projectName,
        projectCode,
      });
    } catch (provErr) {
      console.error("[markPaymentRequestPaid] Client portal provisioning error:", provErr);
    }
  }

  const appUrl = (process.env.FRONTEND_URL || process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in").replace(/\/+$/, "");
  const formattedAmount = `${paymentRequest.currency} ${paymentRequest.amount.toLocaleString("en-IN")}`;
  const formattedTotalCost = `${paymentRequest.currency} ${totalProjectCost.toLocaleString("en-IN")}`;
  const formattedPaidToDate = `${paymentRequest.currency} ${paidToDate.toLocaleString("en-IN")}`;
  const formattedRemaining = `${paymentRequest.currency} ${remainingBalance.toLocaleString("en-IN")}`;

  // Dispatch Invoice & Payment Confirmation Email to Payer / Client (awaited for explicit delivery status)
  let invoiceEmailSent = false;
  let invoiceEmailProvider = "unconfigured";
  let invoiceEmailError: string | null = null;

  if (clientEmail) {
    try {
      const emailRes = await dispatchEmail({
        to: clientEmail,
        templateKey: "PAYMENT_RECEIVED",
        type: "PAYMENT_RECEIVED",
        clientId: paymentRequest.project?.clientId || undefined,
        projectId: paymentRequest.projectId || undefined,
        eventKey: `invoice_${result.invoice.id}`,
        variables: {
          clientName: clientFullName,
          name: clientFullName,
          projectName,
          projectTitle: projectName,
          amount: formattedAmount,
          totalProjectCost: formattedTotalCost,
          paidToDate: formattedPaidToDate,
          remainingBalance: formattedRemaining,
          expectedCompletionDate: expectedCompletionDate || "As per project milestone plan",
          supportPhone: CONTACT_CONFIG.phoneDisplay,
          supportWhatsapp: CONTACT_CONFIG.phoneDisplay,
          whatsappUrl: getWhatsAppUrl(`Hi Axivon, I have a question regarding invoice ${result.invoice.invoiceNumber}`),
          currency: paymentRequest.currency,
          paymentCode: gatewayPaymentId || result.invoice.invoiceNumber,
          invoiceNumber: result.invoice.invoiceNumber,
          invoiceUrl: `${appUrl}/api/v1/public/invoices/${result.invoice.id}/pdf?token=${encodeURIComponent(paymentRequest.token)}`,
          projectCode,
        },
      });
      const emailAny = emailRes as any;
      invoiceEmailSent = Boolean(emailAny?.emailSent ?? emailAny?.status === "SENT");
      invoiceEmailProvider = emailAny?.emailProvider || "unconfigured";
      invoiceEmailError = emailAny?.emailError ?? emailAny?.error ?? null;
    } catch (emailErr: any) {
      invoiceEmailError = emailErr?.message || "Failed to send invoice email.";
    }
  } else {
    invoiceEmailError = "No payer email address recorded for this payment.";
  }

  // Dispatch Internal Team Alert
  const internalEmail = getEmailConfig().internalNotificationEmail || "info@axivontech.in";
  dispatchEmailAfterResponse({
    to: internalEmail,
    templateKey: "PAYMENT_RECEIVED",
    type: "PAYMENT_RECEIVED",
    clientId: paymentRequest.project?.clientId || undefined,
    projectId: paymentRequest.projectId || undefined,
    variables: {
      clientName: `Axivon Finance Team (Payer: ${clientFullName})`,
      name: "Finance Department",
      projectName,
      projectTitle: projectName,
      amount: formattedAmount,
      currency: paymentRequest.currency,
      paymentCode: gatewayPaymentId || result.invoice.invoiceNumber,
      invoiceNumber: result.invoice.invoiceNumber,
      invoiceUrl: `${appUrl}/api/v1/public/invoices/${result.invoice.id}/pdf?token=${encodeURIComponent(paymentRequest.token)}`,
      projectCode,
    },
  });

  // Phase 4: Auto-Commission Attribution if direct project was referred by a partner
  if (paymentRequest.project) {
    try {
      const { autoAttributeCommissionOnPayment } = await import("@/lib/partners/repository");
      await autoAttributeCommissionOnPayment({
        projectId: paymentRequest.project.id,
        amountPaid: paymentRequest.amount,
        currency: paymentRequest.currency,
        paymentRequestId: paymentRequest.id,
      });
    } catch (commErr) {
      console.error("[AutoCommission] Failed to calculate commission on payment:", commErr);
    }
  }

  // Event-Driven In-Handler Notifications (Admins & Client) - Zero Background Polling Cron
  try {
    const adminLink = paymentRequest.projectId
      ? `/admin/projects/${paymentRequest.projectId}`
      : paymentRequest.partnerProjectId
      ? `/admin/crm/partner-projects/${paymentRequest.partnerProjectId}`
      : `/admin/projects`;

    // 1. Notify Admins
    const adminRoles = db.userRole?.findMany
      ? await db.userRole.findMany({
          where: { role: { name: { in: ["ADMIN", "FOUNDER", "CO_FOUNDER"] } } },
          select: { userId: true },
        })
      : [];
    const adminIds = Array.from(new Set(adminRoles.map((ur) => ur.userId)));

    if (adminIds.length > 0 && db.notification?.createMany) {
      await db.notification.createMany({
        data: adminIds.map((userId) => ({
          userId,
          type: "SYSTEM_EVENT",
          title: `Payment Settled: ${formattedAmount}`,
          message: `Received ${formattedAmount} for ${projectName} (${result.invoice.invoiceNumber}).`,
          link: adminLink,
          priority: "HIGH",
        })),
      });
    }

    // 2. Notify Client (if client user account exists)
    let clientUserId =
      paymentRequest.project?.clientUserId ||
      paymentRequest.project?.client?.userId;

    if (!clientUserId && clientEmail && db.user?.findFirst) {
      const clientUser = await db.user.findFirst({
        where: { email: { equals: clientEmail, mode: "insensitive" } },
        select: { id: true },
      });
      clientUserId = clientUser?.id || null;
    }

    if (clientUserId && db.notification?.create) {
      await db.notification.create({
        data: {
          userId: clientUserId,
          type: "SYSTEM_EVENT",
          title: `Payment Confirmed: ${formattedAmount}`,
          message: `Your payment of ${formattedAmount} for ${projectName} was successfully confirmed. Invoice ${result.invoice.invoiceNumber} is ready.`,
          link: "/client/invoices",
          priority: "NORMAL",
        },
      });
    }
  } catch (notifErr) {
    console.error("[markPaymentRequestPaid] Non-blocking notification error:", notifErr);
  }

  return {
    paymentRequest: result.updatedPayment,
    invoice: result.invoice,
    invoiceEmailSent,
    invoiceEmailProvider,
    invoiceEmailError,
  };
}
