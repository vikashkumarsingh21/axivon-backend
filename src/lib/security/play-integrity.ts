import crypto from "node:crypto";
import { getGoogleOAuth2Token } from "../notifications/fcm-v1";

export interface PlayIntegrityDecodedResponse {
  requestDetails?: {
    requestPackageName?: string;
    nonce?: string;
    timestampMillis?: string;
  };
  appIntegrity?: {
    appRecognitionVerdict?: "PLAY_RECOGNIZED" | "UNRECOGNIZED_VERSION" | "UNEVALUATED";
    packageName?: string;
    certificateSha256Digest?: string[];
    versionCode?: string;
  };
  deviceIntegrity?: {
    deviceRecognitionVerdict?: Array<
      "MEETS_BASIC_INTEGRITY" | "MEETS_DEVICE_INTEGRITY" | "MEETS_STRONG_INTEGRITY" | "MEETS_VIRTUAL_INTEGRITY"
    >;
  };
  accountDetails?: {
    appLicensingVerdict?: "LICENSED" | "UNLICENSED" | "UNEVALUATED";
  };
  environmentDetails?: {
    playProtectVerdict?: "NO_ISSUES" | "WARN" | "DANGEROUS";
  };
}

export interface PlayIntegrityVerifyResult {
  isValid: boolean;
  appRecognized: boolean;
  deviceIntegrity: boolean;
  isLicensed: boolean;
  packageName?: string;
  error?: string;
  details?: PlayIntegrityDecodedResponse;
}

/**
 * Generates a high-entropy, cryptographically secure base64url nonce for Play Integrity.
 */
export function generateIntegrityNonce(): string {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Decodes and verifies a Google Play Integrity token against the Google Play Integrity API.
 * Uses Edge-compatible Google OAuth2 token exchange with RS256 Web Crypto.
 */
export async function verifyPlayIntegrityToken(
  integrityToken: string,
  expectedNonce: string
): Promise<PlayIntegrityVerifyResult> {
  const packageName =
    process.env.PLAY_INTEGRITY_PACKAGE_NAME ||
    process.env.ANDROID_PACKAGE_NAME ||
    "com.axivon.app";

  const isDevOrTest =
    process.env.NODE_ENV === "test" ||
    (process.env.NODE_ENV === "development" && process.env.DISABLE_PLAY_INTEGRITY === "true");

  // Check if service account credentials are available
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GOOGLE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL || process.env.GOOGLE_CLIENT_EMAIL;
  let privateKey = process.env.FIREBASE_PRIVATE_KEY || process.env.GOOGLE_PRIVATE_KEY;

  if (privateKey && privateKey.includes("\\n")) {
    privateKey = privateKey.replace(/\\n/g, "\n");
  }

  // Graceful development bypass if credentials not yet configured
  if (!projectId || !clientEmail || !privateKey) {
    if (isDevOrTest) {
      console.log("[PlayIntegrity] DEV/TEST Mode: Bypassing live Google Play verification.");
      return {
        isValid: true,
        appRecognized: true,
        deviceIntegrity: true,
        isLicensed: true,
        packageName,
      };
    }
    console.warn("[PlayIntegrity] Warning: Google service account credentials missing for Play Integrity.");
    return {
      isValid: false,
      appRecognized: false,
      deviceIntegrity: false,
      isLicensed: false,
      error: "Play Integrity credentials not configured on server",
    };
  }

  try {
    const accessToken = await getGoogleOAuth2Token(
      { projectId, clientEmail, privateKey },
      "https://www.googleapis.com/auth/playintegrity"
    );

    const endpoint = `https://playintegrity.googleapis.com/v1/${encodeURIComponent(
      packageName
    )}:decodeIntegrityToken`;

    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ integrityToken }),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        isValid: false,
        appRecognized: false,
        deviceIntegrity: false,
        isLicensed: false,
        error: `Play Integrity API rejected token: ${res.status} ${errText}`,
      };
    }

    const data = (await res.json()) as { tokenPayloadExternal?: PlayIntegrityDecodedResponse };
    const payload = data.tokenPayloadExternal || {};

    // Validate Nonce match if expectedNonce provided
    if (!expectedNonce || payload.requestDetails?.nonce !== expectedNonce || payload.requestDetails?.requestPackageName !== packageName) {
      return {
        isValid: false,
        appRecognized: false,
        deviceIntegrity: false,
        isLicensed: false,
        error: "Nonce mismatch in integrity verdict payload",
        details: payload,
      };
    }

    const appRecognized = payload.appIntegrity?.appRecognitionVerdict === "PLAY_RECOGNIZED";
    const deviceVerdicts = payload.deviceIntegrity?.deviceRecognitionVerdict || [];
    const deviceIntegrity =
      deviceVerdicts.includes("MEETS_DEVICE_INTEGRITY") ||
      deviceVerdicts.includes("MEETS_BASIC_INTEGRITY");
    const isLicensed = payload.accountDetails?.appLicensingVerdict === "LICENSED";

    const isValid = appRecognized && deviceIntegrity;

    return {
      isValid,
      appRecognized,
      deviceIntegrity,
      isLicensed,
      packageName: payload.appIntegrity?.packageName || packageName,
      details: payload,
    };
  } catch (err: any) {
    console.error("[PlayIntegrity] Verification exception:", err);
    return {
      isValid: false,
      appRecognized: false,
      deviceIntegrity: false,
      isLicensed: false,
      error: err.message || "Unknown error during integrity token decode",
    };
  }
}
