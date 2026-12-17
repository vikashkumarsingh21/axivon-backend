import crypto from "crypto";
import { PaymentGateway } from "@prisma/client";
import { ApiError } from "../api-error";

export interface PaymentLinkParams {
  token: string;
  label: string;
  amount: number; // e.g. 15000.00
  currency: string; // e.g. "INR", "USD", "EUR"
  expiresAt: Date;
  client: {
    name: string;
    email: string;
    phone?: string | null;
    company?: string | null;
  };
  projectTitle: string;
}

export interface PaymentLinkResult {
  gateway: PaymentGateway;
  gatewayLinkId: string;
  gatewayLinkUrl: string;
  isSimulated?: boolean;
}

/**
 * Creates an expiring payment link using the configured gateway (Razorpay for INR, Stripe for International).
 * Falls back to a clean sandbox checkout URL if credentials are not configured in the environment.
 */
export async function createPaymentLink(
  params: PaymentLinkParams,
  forcedGateway?: PaymentGateway
): Promise<PaymentLinkResult> {
  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.FRONTEND_URL ||
    "https://axivontech.in";
  const currency = (params.currency || "INR").toUpperCase();

  // Decide Gateway: Default to RAZORPAY for INR, STRIPE for non-INR, or forcedGateway
  const gateway: PaymentGateway = forcedGateway || (currency === "INR" ? PaymentGateway.RAZORPAY : PaymentGateway.STRIPE);

  const razorpayKey = process.env.RAZORPAY_KEY_ID;
  const razorpaySecret = process.env.RAZORPAY_KEY_SECRET;
  const stripeSecret = process.env.STRIPE_SECRET_KEY;

  const expireByUnix = Math.floor(params.expiresAt.getTime() / 1000);

  // 1. RAZORPAY GATEWAY
  if (gateway === PaymentGateway.RAZORPAY && razorpayKey && razorpaySecret) {
    try {
      const authHeader = `Basic ${Buffer.from(`${razorpayKey}:${razorpaySecret}`).toString("base64")}`;
      const amountInPaise = Math.round(params.amount * 100);

      const response = await fetch("https://api.razorpay.com/v1/payment_links", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: authHeader,
        },
        body: JSON.stringify({
          amount: amountInPaise,
          currency: currency,
          accept_partial: false,
          expire_by: expireByUnix,
          reference_id: params.token,
          description: `${params.label} — ${params.projectTitle}`,
          notes: {
            token: params.token,
            label: params.label.slice(0, 80),
            projectTitle: params.projectTitle.slice(0, 120),
          },
          customer: {
            name: params.client.name,
            email: params.client.email,
            contact: params.client.phone || undefined,
          },
          notify: {
            sms: false,
            email: false, // We dispatch our own branded transactional emails
          },
          reminder_enable: false,
          callback_url: `${appUrl}/pay/${params.token}`,
          callback_method: "get",
        }),
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });

      if (response.ok) {
        const data = (await response.json()) as any;
        return {
          gateway: PaymentGateway.RAZORPAY,
          gatewayLinkId: data.id,
          gatewayLinkUrl: data.short_url || data.url,
          isSimulated: false,
        };
      } else {
        const errJson = await response.json().catch(() => ({}));
        console.warn("[PaymentGateway:Razorpay] API call non-200:", errJson);
      }
    } catch (err: any) {
      console.warn("[PaymentGateway:Razorpay] Error invoking Razorpay API:", err.message);
    }
  }

  // 2. STRIPE GATEWAY
  if (gateway === PaymentGateway.STRIPE && stripeSecret) {
    try {
      // Stripe checkout session expires_at must be between 30 min and 24 hours
      // If expiresAt is longer, Stripe supports up to 24h for Checkout Sessions
      const maxStripeExpiry = Math.min(
        expireByUnix,
        Math.floor(Date.now() / 1000) + 24 * 60 * 60 - 60
      );

      const paramsBody = new URLSearchParams();
      paramsBody.append("mode", "payment");
      paramsBody.append("client_reference_id", params.token);
      paramsBody.append("customer_email", params.client.email);
      paramsBody.append("expires_at", String(maxStripeExpiry));
      paramsBody.append("success_url", `${appUrl}/pay/${params.token}?status=success`);
      paramsBody.append("cancel_url", `${appUrl}/pay/${params.token}?status=cancelled`);
      paramsBody.append("line_items[0][price_data][currency]", currency.toLowerCase());
      paramsBody.append("line_items[0][price_data][unit_amount]", String(Math.round(params.amount * 100)));
      paramsBody.append("line_items[0][price_data][product_data][name]", `${params.label} — ${params.projectTitle}`);
      paramsBody.append("line_items[0][quantity]", "1");

      const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: `Bearer ${stripeSecret}`,
        },
        body: paramsBody.toString(),
      });

      if (response.ok) {
        const data = (await response.json()) as any;
        return {
          gateway: PaymentGateway.STRIPE,
          gatewayLinkId: data.id,
          gatewayLinkUrl: data.url,
          isSimulated: false,
        };
      } else {
        const errJson = await response.json().catch(() => ({}));
        console.warn("[PaymentGateway:Stripe] API call non-200:", errJson);
      }
    } catch (err: any) {
      console.warn("[PaymentGateway:Stripe] Error invoking Stripe API:", err.message);
    }
  }

  // 3. SECURE SANDBOX / SIMULATED FALLBACK
  // Used for development, testing, or when live keys are pending configuration
  const simulatedId = `${gateway === PaymentGateway.RAZORPAY ? "plink" : "cs"}_sim_${params.token.slice(-8)}`;
  const simulatedUrl = `${appUrl}/pay/${params.token}/checkout?gateway=${gateway}`;

  return {
    gateway,
    gatewayLinkId: simulatedId,
    gatewayLinkUrl: simulatedUrl,
    isSimulated: true,
  };
}

/**
 * Validates Razorpay Webhook HMAC SHA256 signature
 */
export function verifyRazorpayWebhookSignature(
  rawBody: string | Buffer,
  signature: string,
  secret = process.env.RAZORPAY_WEBHOOK_SECRET || ""
): boolean {
  if (!signature || !secret) return false;
  try {
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex");
    const expectedBuf = Buffer.from(expectedSignature, "utf8");
    const sigBuf = Buffer.from(signature, "utf8");
    if (expectedBuf.length !== sigBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, sigBuf);
  } catch {
    return false;
  }
}

/**
 * Validates Stripe Webhook signature (t=...,v1=...)
 */
export function verifyStripeWebhookSignature(
  rawBody: string | Buffer,
  signatureHeader: string,
  secret = process.env.STRIPE_WEBHOOK_SECRET || ""
): boolean {
  if (!signatureHeader || !secret) return false;
  try {
    const items = signatureHeader.split(",");
    const timestamp = items.find((i) => i.startsWith("t="))?.replace("t=", "");
    const signature = items.find((i) => i.startsWith("v1="))?.replace("v1=", "");

    if (!timestamp || !signature) return false;

    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(timestamp + ".")
      .update(rawBody)
      .digest("hex");

    const expectedBuf = Buffer.from(expectedSignature, "utf8");
    const sigBuf = Buffer.from(signature, "utf8");
    if (expectedBuf.length !== sigBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, sigBuf);
  } catch {
    return false;
  }
}

export interface RazorpayOrderResult {
  orderId: string;
  amount: number; // in smallest currency unit (paise for INR)
  currency: string;
  keyId: string | null;
  isSimulated: boolean;
}

/**
 * Creates a Razorpay Order for Checkout modal flow.
 * Gracefully falls back to a simulated order if Razorpay credentials are not configured.
 */
export async function createRazorpayOrder(params: {
  amount: number;
  currency?: string;
  receipt: string;
  notes?: Record<string, string>;
}): Promise<RazorpayOrderResult> {
  const razorpayKey = process.env.RAZORPAY_KEY_ID?.trim();
  const razorpaySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
  const currency = (params.currency || "INR").toUpperCase();
  const amountInSubunits = Math.round(params.amount * 100);

  if (razorpayKey && razorpaySecret) {
    try {
      const authHeader = `Basic ${Buffer.from(`${razorpayKey}:${razorpaySecret}`).toString("base64")}`;
      const res = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: authHeader,
        },
        body: JSON.stringify({
          amount: amountInSubunits,
          currency,
          receipt: params.receipt.slice(0, 40),
          notes: params.notes || {},
        }),
        signal:
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(8000)
            : undefined,
      });

      if (res.ok) {
        const data = (await res.json()) as { id: string; amount: number; currency: string };
        return {
          orderId: data.id,
          amount: data.amount,
          currency: data.currency,
          keyId: razorpayKey,
          isSimulated: false,
        };
      }
    } catch (err: any) {
      console.warn("[PaymentGateway:Razorpay] Order creation fallback:", err?.message || err);
    }
  }

  return {
    orderId: `sim_order_${crypto.randomBytes(6).toString("hex")}`,
    amount: amountInSubunits,
    currency,
    keyId: null,
    isSimulated: true,
  };
}

interface RazorpayPayment {
  id?: string;
  order_id: string;
  status: string;
  amount: number;
  currency: string;
}

export interface RazorpayPaymentLinkDetails {
  id: string;
  status: string;
  amount: number;
  amount_paid: number;
  currency: string;
  reference_id?: string | null;
  payments?: Array<{
    payment_id: string;
    status?: string;
    amount?: number;
  }>;
}

export async function fetchRazorpayPayment(paymentId: string): Promise<RazorpayPayment> {
  const key = process.env.RAZORPAY_KEY_ID?.trim();
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  const unavailable = new ApiError(503, "Payment confirmation is temporarily unavailable.");
  if (!key || !secret) throw unavailable;

  try {
    const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}` },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel().catch(() => {});
      throw unavailable;
    }
    if (!response.ok) throw unavailable;
    return (await response.json()) as RazorpayPayment;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw unavailable;
  }
}

export async function fetchRazorpayPaymentLinkStatus(
  paymentLinkId: string
): Promise<RazorpayPaymentLinkDetails | null> {
  const key = process.env.RAZORPAY_KEY_ID?.trim();
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!key || !secret || !paymentLinkId || paymentLinkId.includes("_sim_")) return null;

  try {
    const response = await fetch(
      `https://api.razorpay.com/v1/payment_links/${encodeURIComponent(paymentLinkId)}`,
      {
        headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}` },
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    return (await response.json()) as RazorpayPaymentLinkDetails;
  } catch {
    return null;
  }
}

export async function fetchRazorpayOrderPaidPayment(
  orderId: string
): Promise<RazorpayPayment | null> {
  const key = process.env.RAZORPAY_KEY_ID?.trim();
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!key || !secret || !orderId || orderId.startsWith("sim_order_")) return null;

  try {
    const response = await fetch(
      `https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments`,
      {
        headers: { Authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString("base64")}` },
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    const payload = (await response.json()) as { items?: RazorpayPayment[] };
    const captured = payload?.items?.find((item) => item.status === "captured");
    return captured || null;
  } catch {
    return null;
  }
}

/** Verifies the Razorpay Checkout signature for a server-known order and payment ID. */
export function verifyRazorpayPaymentSignature(
  orderId: string,
  paymentId: string,
  signature: string,
  secret = process.env.RAZORPAY_KEY_SECRET || ""
): boolean {
  if (!orderId || !paymentId || !signature || !secret) return false;
  try {
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(`${orderId}|${paymentId}`)
      .digest("hex");
    const expectedBuf = Buffer.from(expectedSignature, "utf8");
    const sigBuf = Buffer.from(signature, "utf8");
    if (expectedBuf.length !== sigBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, sigBuf);
  } catch {
    return false;
  }
}

/** Verifies the Razorpay Payment Link callback_url signature: payment_link_id|reference_id|status|payment_id */
export function verifyRazorpayPaymentLinkSignature(params: {
  paymentLinkId: string;
  referenceId: string;
  status: string;
  paymentId: string;
  signature: string;
  secret?: string;
}): boolean {
  const secret = params.secret ?? (process.env.RAZORPAY_KEY_SECRET || "");
  if (
    !params.paymentLinkId ||
    !params.status ||
    !params.paymentId ||
    !params.signature ||
    !secret
  ) {
    return false;
  }
  try {
    const payload = `${params.paymentLinkId}|${params.referenceId}|${params.status}|${params.paymentId}`;
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(payload)
      .digest("hex");
    const expectedBuf = Buffer.from(expectedSignature, "utf8");
    const sigBuf = Buffer.from(params.signature, "utf8");
    if (expectedBuf.length !== sigBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, sigBuf);
  } catch {
    return false;
  }
}

export async function refundPartnerFee(paymentId: string, refundId: string | null) {
  const key = process.env.RAZORPAY_KEY_ID?.trim();
  const secret = process.env.RAZORPAY_KEY_SECRET?.trim();
  if (!key || !secret) throw new ApiError(503, "Refund service is unavailable.");
  const path = refundId ? "refunds/" + encodeURIComponent(refundId) : "payments/" + encodeURIComponent(paymentId) + "/refund";
  const response = await fetch("https://api.razorpay.com/v1/" + path, {
    method: refundId ? "GET" : "POST",
    headers: {
      Authorization: "Basic " + Buffer.from(key + ":" + secret).toString("base64"),
      "Content-Type": "application/json",
      "X-Refund-Idempotency": "partner-fee-" + paymentId,
    },
    ...(refundId ? {} : { body: JSON.stringify({ amount: 49900, speed: "normal" }) }),
    redirect: "manual",
    signal: AbortSignal.timeout(8000),
  });
  if ((response.status >= 300 && response.status < 400) || !response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new ApiError(502, "Razorpay could not confirm the refund. Check the payment and retry.");
  }
  const refund = await response.json() as { id: string; status: string; amount: number; payment_id: string };
  if (!refund.id || refund.payment_id !== paymentId || refund.amount !== 49900 || !["pending", "processed", "failed"].includes(refund.status)) {
    throw new ApiError(502, "Unexpected refund confirmation.");
  }
  return refund;
}
