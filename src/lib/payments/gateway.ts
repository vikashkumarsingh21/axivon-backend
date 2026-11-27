import crypto from "crypto";
import { PaymentGateway } from "@prisma/client";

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
  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in";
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
          callback_url: `${appUrl}/pay/${params.token}/callback`,
          callback_method: "get",
        }),
      });

      if (response.ok) {
        const data = await response.json();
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
        const data = await response.json();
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
  rawBody: string,
  signature: string,
  secret = process.env.RAZORPAY_WEBHOOK_SECRET || ""
): boolean {
  if (!signature || !secret) return false;
  try {
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(rawBody)
      .digest("hex");
    return crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Validates Stripe Webhook signature (t=...,v1=...)
 */
export function verifyStripeWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  secret = process.env.STRIPE_WEBHOOK_SECRET || ""
): boolean {
  if (!signatureHeader || !secret) return false;
  try {
    const items = signatureHeader.split(",");
    const timestamp = items.find((i) => i.startsWith("t="))?.replace("t=", "");
    const signature = items.find((i) => i.startsWith("v1="))?.replace("v1=", "");

    if (!timestamp || !signature) return false;

    const payload = `${timestamp}.${rawBody}`;
    const expectedSignature = crypto
      .createHmac("sha256", secret)
      .update(payload)
      .digest("hex");

    return crypto.timingSafeEqual(Buffer.from(expectedSignature), Buffer.from(signature));
  } catch {
    return false;
  }
}
