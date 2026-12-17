import { db } from "../db";
import { getCurrentCorrelationId, logStructured } from "../observability";
import {
  fetchRazorpayOrderPaidPayment,
  fetchRazorpayPayment,
  fetchRazorpayPaymentLinkStatus,
  verifyRazorpayPaymentLinkSignature,
} from "./gateway";
import { markPaymentRequestPaid } from "./invoice-service";

export interface RazorpayLinkCallbackParams {
  razorpay_payment_id?: string;
  razorpay_payment_link_id?: string;
  razorpay_payment_link_reference_id?: string;
  razorpay_payment_link_status?: string;
  razorpay_signature?: string;
}

export interface PendingPaymentCandidate {
  id: string;
  token: string;
  amount: number;
  currency: string;
  status: string;
  gateway: string;
  gatewayLinkId: string | null;
  razorpayOrderId: string | null;
}

/**
 * Reconciles a still-PENDING Razorpay PaymentRequest against Razorpay's live API
 * (Payment Link callback/status and Order payments) so paid links reflect immediately
 * on the website even before/without asynchronous webhook delivery.
 */
export async function reconcilePendingRazorpayPayment(
  pr: PendingPaymentCandidate,
  callbackParams?: RazorpayLinkCallbackParams
): Promise<boolean> {
  if (pr.status !== "PENDING" || pr.gateway !== "RAZORPAY") {
    return false;
  }

  const expectedAmountSubunits = Math.round(pr.amount * 100);
  const expectedCurrency = (pr.currency || "INR").toUpperCase();

  let settledPaymentId: string | null = null;
  let source = "";

  // 1. Verify signed Razorpay Payment Link callback parameters if present
  const cbPaymentId = typeof callbackParams?.razorpay_payment_id === "string"
    ? callbackParams.razorpay_payment_id.trim()
    : "";
  const cbLinkId = typeof callbackParams?.razorpay_payment_link_id === "string"
    ? callbackParams.razorpay_payment_link_id.trim()
    : "";
  const cbRefId = typeof callbackParams?.razorpay_payment_link_reference_id === "string"
    ? callbackParams.razorpay_payment_link_reference_id.trim()
    : "";
  const cbStatus = typeof callbackParams?.razorpay_payment_link_status === "string"
    ? callbackParams.razorpay_payment_link_status.trim()
    : "";
  const cbSig = typeof callbackParams?.razorpay_signature === "string"
    ? callbackParams.razorpay_signature.trim()
    : "";

  if (cbPaymentId && cbLinkId && cbSig && cbStatus === "paid") {
    const linkMatches = !pr.gatewayLinkId || pr.gatewayLinkId === cbLinkId;
    const refMatches = !cbRefId || cbRefId === pr.token;
    if (
      linkMatches &&
      refMatches &&
      verifyRazorpayPaymentLinkSignature({
        paymentLinkId: cbLinkId,
        referenceId: cbRefId,
        status: cbStatus,
        paymentId: cbPaymentId,
        signature: cbSig,
      })
    ) {
      try {
        const payment = await fetchRazorpayPayment(cbPaymentId);
        if (
          payment.status === "captured" &&
          payment.amount === expectedAmountSubunits &&
          (payment.currency || "INR").toUpperCase() === expectedCurrency
        ) {
          settledPaymentId = cbPaymentId;
          source = "payment_link_callback";
        }
      } catch {
        // Fall through to link/order checks
      }
    }
  }

  // 2. Actively query Razorpay Payment Link status if this request has a gatewayLinkId
  if (!settledPaymentId && pr.gatewayLinkId && !pr.gatewayLinkId.includes("_sim_")) {
    const link = await fetchRazorpayPaymentLinkStatus(pr.gatewayLinkId);
    if (
      link &&
      link.status === "paid" &&
      link.amount_paid === expectedAmountSubunits &&
      (link.currency || "INR").toUpperCase() === expectedCurrency
    ) {
      const capturedPayment =
        link.payments?.find((p) => p.status === "captured")?.payment_id ||
        link.payments?.[0]?.payment_id ||
        (cbPaymentId || null) ||
        link.id;
      settledPaymentId = capturedPayment;
      source = "payment_link_poll";
    }
  }

  // 3. Actively query Razorpay Order payments if this request has a razorpayOrderId
  if (!settledPaymentId && pr.razorpayOrderId && !pr.razorpayOrderId.startsWith("sim_order_")) {
    const captured = await fetchRazorpayOrderPaidPayment(pr.razorpayOrderId);
    if (
      captured &&
      captured.amount === expectedAmountSubunits &&
      (captured.currency || "INR").toUpperCase() === expectedCurrency
    ) {
      settledPaymentId = captured.id || cbPaymentId || pr.razorpayOrderId;
      source = "order_poll";
    }
  }

  if (!settledPaymentId) {
    return false;
  }

  await markPaymentRequestPaid({
    paymentRequestId: pr.id,
    gatewayPaymentId: settledPaymentId,
    paymentMode: "ONLINE",
  });

  if (db.auditLog?.create) {
    await db.auditLog
      .create({
        data: {
          action: "PAYMENT_REQUEST_PAID",
          resource: "PaymentRequest",
          details: {
            paymentRequestId: pr.id,
            orderId: pr.razorpayOrderId,
            paymentLinkId: pr.gatewayLinkId,
            paymentId: settledPaymentId,
            source,
            correlationId: getCurrentCorrelationId(),
          },
        },
      })
      .catch(() => {});
  }

  logStructured("info", "razorpay.payment_reconciled", {
    paymentRequestId: pr.id,
    paymentId: settledPaymentId,
    source,
    correlationId: getCurrentCorrelationId(),
  });

  return true;
}
