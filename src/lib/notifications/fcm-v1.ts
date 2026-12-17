import { importPKCS8, SignJWT } from "jose";

export interface FcmMessagePayload {
  title: string;
  body: string;
  target_role?: string;
  channel_type?: string;
  deep_link?: string;
  data?: Record<string, string>;
  imageUrl?: string;
}

export interface FcmSendResult {
  success: boolean;
  sentCount: number;
  failedCount: number;
  errors?: string[];
}

interface ServiceAccountConfig {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

// In-memory token cache for Edge isolate
let cachedAccessToken: string | null = null;
let tokenExpiresAt = 0;

/**
 * Extracts and normalizes Google Service Account credentials from environment variables.
 * Supports FIREBASE_SERVICE_ACCOUNT_JSON, or discrete FIREBASE_* env vars.
 */
function getServiceAccount(): ServiceAccountConfig | null {
  const jsonStr = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (jsonStr) {
    try {
      const parsed = JSON.parse(jsonStr);
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        return {
          projectId: parsed.project_id,
          clientEmail: parsed.client_email,
          privateKey: parsed.private_key,
        };
      }
    } catch (e) {
      console.error("[FCM] Failed to parse FIREBASE_SERVICE_ACCOUNT_JSON:", e);
    }
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY;

  if (projectId && clientEmail && privateKey) {
    // Normalize escaped newlines in environment variable
    if (privateKey.includes("\\n")) {
      privateKey = privateKey.replace(/\\n/g, "\n");
    }
    return { projectId, clientEmail, privateKey };
  }

  return null;
}

/**
 * Obtains an OAuth2 Access Token for Google APIs using RS256 Web Crypto via `jose`.
 * Zero Node.js SDK dependencies, 100% Cloudflare Workers V8 Isolate native.
 */
export async function getGoogleOAuth2Token(
  serviceAccount: ServiceAccountConfig,
  scope: string
): Promise<string> {
  const nowSec = Math.floor(Date.now() / 1000);

  // Return cached token if valid for at least 5 more minutes
  if (cachedAccessToken && tokenExpiresAt - nowSec > 300) {
    return cachedAccessToken;
  }

  const pkcs8Key = await importPKCS8(serviceAccount.privateKey, "RS256");

  const jwt = await new SignJWT({
    iss: serviceAccount.clientEmail,
    sub: serviceAccount.clientEmail,
    aud: "https://oauth2.googleapis.com/token",
    scope,
  })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + 3600)
    .sign(pkcs8Key);

  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }).toString(),
  });

  if (!tokenRes.ok) {
    const errorBody = await tokenRes.text().catch(() => "");
    throw new Error(`[OAuth2 Exchange Failed] ${tokenRes.status} ${tokenRes.statusText}: ${errorBody}`);
  }

  const tokenData = (await tokenRes.json()) as { access_token: string; expires_in: number };
  cachedAccessToken = tokenData.access_token;
  tokenExpiresAt = nowSec + (tokenData.expires_in || 3600);

  return cachedAccessToken;
}

/**
 * Sends a push notification to devices via FCM HTTP v1 API.
 * Uses exact payload keys: title, body, target_role, channel_type, deep_link.
 */
export async function sendFcmHttpV1(
  tokens: string[],
  payload: FcmMessagePayload
): Promise<FcmSendResult> {
  if (!tokens || tokens.length === 0) {
    return { success: true, sentCount: 0, failedCount: 0 };
  }

  const serviceAccount = getServiceAccount();
  if (!serviceAccount) {
    console.warn(
      `[FCM HTTP v1] [SIMULATED] Suppressed for ${tokens.length} devices (FIREBASE credentials not configured). Title: "${payload.title}"`
    );
    return {
      success: true,
      sentCount: tokens.length,
      failedCount: 0,
      errors: ["Simulated: Firebase credentials not set in environment"],
    };
  }

  let accessToken: string;
  try {
    accessToken = await getGoogleOAuth2Token(
      serviceAccount,
      "https://www.googleapis.com/auth/firebase.messaging"
    );
  } catch (err: any) {
    console.error("[FCM HTTP v1] Authentication error:", err);
    return { success: false, sentCount: 0, failedCount: tokens.length, errors: [err.message] };
  }

  const endpoint = `https://fcm.googleapis.com/v1/projects/${serviceAccount.projectId}/messages:send`;
  let sentCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  // Build FCM HTTP v1 data string dictionary
  const stringData: Record<string, string> = {
    title: payload.title,
    body: payload.body,
    target_role: payload.target_role || "ALL",
    channel_type: payload.channel_type || "GENERAL",
    deep_link: payload.deep_link || "",
  };

  if (payload.data) {
    for (const [k, v] of Object.entries(payload.data)) {
      stringData[k] = String(v);
    }
  }

  for (const token of tokens) {
    try {
      const messageBody = {
        message: {
          token,
          notification: {
            title: payload.title,
            body: payload.body,
            ...(payload.imageUrl ? { image: payload.imageUrl } : {}),
          },
          data: stringData,
          android: {
            priority: "HIGH",
            notification: {
              channel_id: "axivon_enterprise_alerts",
              notification_priority: "PRIORITY_HIGH",
              default_sound: true,
            },
          },
        },
      };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify(messageBody),
      });

      if (res.ok) {
        sentCount++;
      } else {
        failedCount++;
        const errJson = (await res.json().catch(() => ({}))) as any;
        const errMsg = errJson?.error?.message || `HTTP ${res.status}`;
        errors.push(`Token ${token.slice(0, 8)}...: ${errMsg}`);
      }
    } catch (err: any) {
      failedCount++;
      errors.push(`Token ${token.slice(0, 8)}...: ${err.message}`);
    }
  }

  return {
    success: failedCount === 0,
    sentCount,
    failedCount,
    errors: errors.length > 0 ? errors : undefined,
  };
}
