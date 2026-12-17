import crypto from "node:crypto";

const ENC_PREFIX = "enc:v1:";

function resolveEncryptionKey(): Buffer {
  const raw = (process.env.DATA_ENCRYPTION_KEY || "").trim();
  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error(
        "DATA_ENCRYPTION_KEY is not configured. Set a 32-byte key via `npx wrangler secret put DATA_ENCRYPTION_KEY`."
      );
    }
    // Non-production local dev fallback derived deterministically so localhost dev works without extra setup
    return crypto
      .createHash("sha256")
      .update("axivon-local-dev-fallback-key-do-not-use-in-prod")
      .digest();
  }

  // Support 64-char hex or base64 or arbitrary passphrase -> 32-byte AES-256 key
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  try {
    const b64 = Buffer.from(raw, "base64");
    if (b64.length === 32) return b64;
  } catch {
    // Fall through to SHA-256 derivation
  }
  return crypto.createHash("sha256").update(raw, "utf8").digest();
}

/**
 * Encrypts sensitive PII/financial fields (Aadhaar, bank account number) using AES-256-GCM.
 */
export function encryptSensitiveField(plaintext: string): string {
  const clean = (plaintext || "").trim();
  if (!clean) return "";
  if (clean.startsWith(ENC_PREFIX)) return clean;

  const key = resolveEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${ENC_PREFIX}${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

/**
 * Decrypts AES-256-GCM encrypted fields; gracefully returns legacy plaintext values unchanged.
 */
export function decryptSensitiveField(stored: string | null | undefined): string {
  if (!stored) return "";
  const trimmed = stored.trim();
  if (!trimmed) return "";
  if (!trimmed.startsWith(ENC_PREFIX)) {
    return trimmed;
  }

  const parts = trimmed.slice(ENC_PREFIX.length).split(":");
  if (parts.length !== 3) {
    throw new Error("Malformed encrypted field payload.");
  }

  const [ivB64, tagB64, cipherB64] = parts;
  const key = resolveEncryptionKey();
  const iv = Buffer.from(ivB64, "base64");
  const tag = Buffer.from(tagB64, "base64");
  const ciphertext = Buffer.from(cipherB64, "base64");

  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

/**
 * Masks a 12-digit Aadhaar number as `XXXX-XXXX-1234`.
 */
export function maskAadhaar(storedOrPlain: string | null | undefined): string {
  const plain = decryptSensitiveField(storedOrPlain).replace(/[\s-]+/g, "");
  if (!plain) return "";
  if (plain.length <= 4) return `XXXX-XXXX-${plain}`;
  return `XXXX-XXXX-${plain.slice(-4)}`;
}

/**
 * Masks a bank account number as `XXXXXX7890`.
 */
export function maskAccountNumber(storedOrPlain: string | null | undefined): string {
  const plain = decryptSensitiveField(storedOrPlain).replace(/\s+/g, "");
  if (!plain) return "";
  if (plain.length <= 4) return `XXXX${plain}`;
  return `${"X".repeat(Math.max(4, plain.length - 4))}${plain.slice(-4)}`;
}
