import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";

export const VAULT_MAX_FILE_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_VAULT_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export type AllowedVaultMimeType = (typeof ALLOWED_VAULT_MIME_TYPES)[number];

const MIME_TO_EXT: Record<AllowedVaultMimeType, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export interface VaultPutOptions {
  key: string;
  body: Uint8Array | Buffer;
  contentType: string;
  originalName?: string;
  uploadedBy?: string;
}

export interface VaultObjectResult {
  key: string;
  body: Uint8Array;
  contentType: string;
  size: number;
  originalName?: string;
  storageProvider: "r2" | "local";
}

const vaultBucketStorage = new AsyncLocalStorage<R2Bucket | undefined>();

/**
 * Runs a callback with the request-scoped Cloudflare R2 private vault binding.
 */
export function runWithVaultBucket<T>(
  bucket: R2Bucket | undefined,
  fn: () => Promise<T>
): Promise<T> {
  return vaultBucketStorage.run(bucket, fn);
}

/**
 * Returns the active R2Bucket binding when running on Cloudflare Workers / Wrangler R2,
 * or undefined when running on Node / local disk fallback mode.
 */
export function getActiveVaultBucket(): R2Bucket | undefined {
  return vaultBucketStorage.getStore();
}

export function isAllowedVaultMimeType(mime: string): mime is AllowedVaultMimeType {
  const normalized = (mime || "").split(";")[0].trim().toLowerCase();
  return (ALLOWED_VAULT_MIME_TYPES as readonly string[]).includes(normalized);
}

export function normalizeVaultMimeType(mime: string): AllowedVaultMimeType {
  const normalized = (mime || "").split(";")[0].trim().toLowerCase();
  if (!isAllowedVaultMimeType(normalized)) {
    throw new Error(
      `Unsupported file type "${mime}". Allowed types: application/pdf, image/jpeg, image/png, image/webp.`
    );
  }
  return normalized;
}

export function sanitizeVaultKey(rawKey: string): string {
  const key = (rawKey || "").trim().replace(/^\/+/, "");
  if (
    !key ||
    key.includes("..") ||
    key.includes("\\") ||
    !/^[a-zA-Z0-9._/-]+$/.test(key)
  ) {
    throw new Error("Invalid vault object key.");
  }
  return key;
}

export function buildVaultKey(
  prefix: "kyc/aadhaar" | "kyc/upi-qr" | "contracts" | "invoices",
  entityId: string,
  mimeType: AllowedVaultMimeType
): string {
  const safeEntityId = entityId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const ext = MIME_TO_EXT[mimeType];
  const unique = crypto.randomUUID();
  return sanitizeVaultKey(`${prefix}/${safeEntityId}/${Date.now()}-${unique}.${ext}`);
}

export function getVaultAccessUrl(key: string): string {
  return `/api/v1/vault/object?key=${encodeURIComponent(sanitizeVaultKey(key))}`;
}

export function extractVaultKeyFromUrl(urlOrKey: string | null | undefined): string | null {
  if (!urlOrKey) return null;
  const trimmed = urlOrKey.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith("/api/v1/vault/object")) {
    try {
      const parsed = new URL(trimmed, "https://vault.local");
      const key = parsed.searchParams.get("key");
      return key ? sanitizeVaultKey(key) : null;
    } catch {
      return null;
    }
  }

  if (
    trimmed.startsWith("kyc/") ||
    trimmed.startsWith("contracts/") ||
    trimmed.startsWith("invoices/")
  ) {
    try {
      return sanitizeVaultKey(trimmed);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Decodes a base64 data URL (e.g. `data:image/png;base64,...`) into binary bytes + validated MIME type.
 */
export function decodeBase64DataUrl(
  dataUrl: string,
  fallbackMimeType?: string
): { buffer: Buffer; mimeType: AllowedVaultMimeType } {
  const trimmed = (dataUrl || "").trim();
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  let mimeRaw = fallbackMimeType || "";
  let base64Payload = trimmed;

  if (match) {
    mimeRaw = match[1];
    base64Payload = match[2];
  }

  const mimeType = normalizeVaultMimeType(mimeRaw);
  const cleanedBase64 = base64Payload.replace(/\s+/g, "");
  const buffer = Buffer.from(cleanedBase64, "base64");

  if (!buffer.length) {
    throw new Error("Uploaded file payload is empty.");
  }
  if (buffer.byteLength > VAULT_MAX_FILE_BYTES) {
    throw new Error(`File exceeds the maximum allowed size of ${VAULT_MAX_FILE_BYTES / (1024 * 1024)}MB.`);
  }

  return { buffer, mimeType };
}

async function getLocalUploadsRoot(): Promise<string> {
  const path = await import("node:path");
  return path.resolve(process.cwd(), "uploads");
}

/**
 * Stores a validated private object in Cloudflare R2 (`AXIVON_VAULT`) when bound,
 * or falls back to local disk `./uploads/` for localhost Node development.
 */
export async function putVaultObject(options: VaultPutOptions): Promise<{
  key: string;
  contentType: AllowedVaultMimeType;
  size: number;
  storageProvider: "r2" | "local";
}> {
  const key = sanitizeVaultKey(options.key);
  const contentType = normalizeVaultMimeType(options.contentType);
  const bytes = options.body instanceof Uint8Array ? options.body : new Uint8Array(options.body);

  if (bytes.byteLength === 0) {
    throw new Error("Cannot store an empty file.");
  }
  if (bytes.byteLength > VAULT_MAX_FILE_BYTES) {
    throw new Error(`File exceeds maximum size of ${VAULT_MAX_FILE_BYTES / (1024 * 1024)}MB.`);
  }

  const bucket = getActiveVaultBucket();
  if (bucket && typeof bucket.put === "function") {
    await bucket.put(key, bytes, {
      httpMetadata: {
        contentType,
      },
      customMetadata: {
        originalName: (options.originalName || key.split("/").pop() || "document").slice(0, 120),
        uploadedBy: options.uploadedBy || "system",
      },
    });
    return {
      key,
      contentType,
      size: bytes.byteLength,
      storageProvider: "r2",
    };
  }

  // Local filesystem fallback for localhost Node.js dev without R2 bindings
  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await getLocalUploadsRoot();
  const fullPath = path.resolve(root, key);
  if (!fullPath.startsWith(root + path.sep)) {
    throw new Error("Invalid local vault path.");
  }

  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, bytes);
  await fs.writeFile(
    `${fullPath}.meta.json`,
    JSON.stringify({
      key,
      contentType,
      size: bytes.byteLength,
      originalName: options.originalName || path.basename(fullPath),
      uploadedBy: options.uploadedBy || "system",
      createdAt: new Date().toISOString(),
    }),
    "utf8"
  );

  return {
    key,
    contentType,
    size: bytes.byteLength,
    storageProvider: "local",
  };
}

/**
 * Retrieves a private object from Cloudflare R2 (`AXIVON_VAULT`) or local `./uploads/` fallback.
 */
export async function getVaultObject(rawKey: string): Promise<VaultObjectResult | null> {
  const key = sanitizeVaultKey(rawKey);
  const bucket = getActiveVaultBucket();

  if (bucket && typeof bucket.get === "function") {
    const obj = await bucket.get(key);
    if (!obj) return null;
    const arrayBuf = await obj.arrayBuffer();
    const contentType =
      obj.httpMetadata?.contentType ||
      (key.endsWith(".pdf") ? "application/pdf" : "application/octet-stream");
    return {
      key,
      body: new Uint8Array(arrayBuf),
      contentType,
      size: obj.size ?? arrayBuf.byteLength,
      originalName: obj.customMetadata?.originalName,
      storageProvider: "r2",
    };
  }

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await getLocalUploadsRoot();
  const fullPath = path.resolve(root, key);
  if (!fullPath.startsWith(root + path.sep)) {
    return null;
  }

  try {
    const data = await fs.readFile(fullPath);
    let contentType = key.endsWith(".pdf")
      ? "application/pdf"
      : key.endsWith(".png")
        ? "image/png"
        : key.endsWith(".webp")
          ? "image/webp"
          : "image/jpeg";
    let originalName: string | undefined;

    try {
      const metaRaw = await fs.readFile(`${fullPath}.meta.json`, "utf8");
      const meta = JSON.parse(metaRaw) as { contentType?: string; originalName?: string };
      if (meta.contentType) contentType = meta.contentType;
      if (meta.originalName) originalName = meta.originalName;
    } catch {
      // Metadata sidecar is optional
    }

    return {
      key,
      body: new Uint8Array(data),
      contentType,
      size: data.byteLength,
      originalName,
      storageProvider: "local",
    };
  } catch {
    return null;
  }
}

/**
 * Deletes a private object from R2 or local `./uploads/` fallback (best-effort).
 */
export async function deleteVaultObject(rawKey: string): Promise<void> {
  const key = sanitizeVaultKey(rawKey);
  const bucket = getActiveVaultBucket();

  if (bucket && typeof bucket.delete === "function") {
    await bucket.delete(key);
    return;
  }

  const fs = await import("node:fs/promises");
  const path = await import("node:path");
  const root = await getLocalUploadsRoot();
  const fullPath = path.resolve(root, key);
  if (!fullPath.startsWith(root + path.sep)) return;

  await fs.unlink(fullPath).catch(() => {});
  await fs.unlink(`${fullPath}.meta.json`).catch(() => {});
}
