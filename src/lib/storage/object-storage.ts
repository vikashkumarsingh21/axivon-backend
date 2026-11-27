import crypto from "crypto";
import { promises as fs } from "fs";
import path from "path";

export type StorageProvider = "s3" | "r2" | "local";

export interface UploadOptions {
  key: string;
  buffer: Buffer;
  contentType: string;
  isPublic?: boolean;
}

export interface UploadResult {
  url: string;
  key: string;
  provider: StorageProvider;
  size: number;
}

export interface StorageConfig {
  provider: StorageProvider;
  bucket: string;
  region: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl?: string;
}

/**
 * Validates and retrieves the storage configuration.
 * Fails closed in production if cloud credentials are missing.
 */
export function getStorageConfig(): StorageConfig {
  const isProd = process.env.NODE_ENV === "production";
  const rawProvider = (process.env.STORAGE_PROVIDER || (isProd ? "s3" : "local")).toLowerCase();

  const provider: StorageProvider =
    rawProvider === "r2" ? "r2" : rawProvider === "s3" ? "s3" : "local";

  const bucket = process.env.S3_BUCKET || process.env.STORAGE_BUCKET || "";
  const region =
    process.env.S3_REGION ||
    process.env.STORAGE_REGION ||
    (provider === "r2" ? "auto" : "us-east-1");
  const endpoint = process.env.S3_ENDPOINT || process.env.STORAGE_ENDPOINT || undefined;
  const accessKeyId =
    process.env.S3_ACCESS_KEY_ID || process.env.STORAGE_ACCESS_KEY_ID || "";
  const secretAccessKey =
    process.env.S3_SECRET_ACCESS_KEY || process.env.STORAGE_SECRET_ACCESS_KEY || "";
  const publicBaseUrl = process.env.STORAGE_PUBLIC_BASE_URL || "";

  if (isProd) {
    if (provider === "local") {
      throw new Error(
        "[Storage Security Block] STORAGE_PROVIDER cannot be 'local' in production. Configure AWS S3 or Cloudflare R2 credentials."
      );
    }
    if (!bucket || !accessKeyId || !secretAccessKey) {
      throw new Error(
        `[Storage Security Block] Missing required cloud storage environment variables in production: ${[
          !bucket && "S3_BUCKET",
          !accessKeyId && "S3_ACCESS_KEY_ID",
          !secretAccessKey && "S3_SECRET_ACCESS_KEY",
        ]
          .filter(Boolean)
          .join(", ")}`
      );
    }
  }

  return {
    provider,
    bucket,
    region,
    endpoint,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// AWS SigV4 Helpers (Zero Native Dependencies, 100% Serverless / Edge Portable)
// ─────────────────────────────────────────────────────────────────────────────

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac("sha256", key).update(data, "utf8").digest();
}

function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function getSignatureKey(secret: string, dateStamp: string, region: string, service: string): Buffer {
  const kDate = hmac("AWS4" + secret, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, "aws4_request");
}

function getHostAndBaseUrl(config: StorageConfig): { host: string; baseUrl: string; pathPrefix: string } {
  if (config.endpoint) {
    const url = new URL(config.endpoint);
    // Cloudflare R2 or custom endpoint
    if (url.hostname.includes("r2.cloudflarestorage.com") || url.hostname.includes("digitaloceanspaces.com")) {
      const host = `${config.bucket}.${url.host}`;
      return { host, baseUrl: `${url.protocol}//${host}`, pathPrefix: "" };
    }
    // Path-style or standard custom endpoint
    return { host: url.host, baseUrl: `${url.protocol}//${url.host}/${config.bucket}`, pathPrefix: `/${config.bucket}` };
  }

  // Standard AWS S3 virtual-host style
  const host = `${config.bucket}.s3.${config.region}.amazonaws.com`;
  return { host, baseUrl: `https://${host}`, pathPrefix: "" };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public Storage API
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Uploads a file buffer to S3, Cloudflare R2, or local disk.
 */
export async function uploadFile(options: UploadOptions): Promise<UploadResult> {
  const config = getStorageConfig();
  const cleanKey = options.key.replace(/^\/+/, "");

  if (config.provider === "local") {
    const uploadsDir = path.join(process.cwd(), "public", "uploads", path.dirname(cleanKey));
    await fs.mkdir(uploadsDir, { recursive: true });
    const fullPath = path.join(process.cwd(), "public", "uploads", cleanKey);
    await fs.writeFile(fullPath, options.buffer);

    const url = `/uploads/${cleanKey.replace(/\\/g, "/")}`;
    return {
      url,
      key: cleanKey,
      provider: "local",
      size: options.buffer.length,
    };
  }

  // AWS S3 / Cloudflare R2 Upload using SigV4 signed PUT
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, ""); // YYYYMMDDTHHMMSSZ
  const dateStamp = amzDate.slice(0, 8); // YYYYMMDD
  const { host, baseUrl } = getHostAndBaseUrl(config);

  const payloadHash = sha256Hex(options.buffer);
  const uriPath = `/${cleanKey.split("/").map(encodeURIComponent).join("/")}`;
  const requestUrl = `${baseUrl}${uriPath}`;

  const headers: Record<string, string> = {
    host,
    "content-type": options.contentType,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };

  if (options.isPublic) {
    headers["x-amz-acl"] = "public-read";
  }

  const sortedHeaderKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k]}\n`).join("");
  const signedHeaders = sortedHeaderKeys.join(";");

  const canonicalRequest = [
    "PUT",
    uriPath,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = getSignatureKey(config.secretAccessKey, dateStamp, config.region, "s3");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const uploadRes = await fetch(requestUrl, {
    method: "PUT",
    headers: {
      ...headers,
      authorization: authorizationHeader,
    },
    body: new Uint8Array(options.buffer),
  });

  if (!uploadRes.ok) {
    const errorText = await uploadRes.text().catch(() => "");
    throw new Error(
      `[Storage Upload Failed] Failed to upload to ${config.provider.toUpperCase()} (${uploadRes.status} ${uploadRes.statusText}): ${errorText.slice(0, 300)}`
    );
  }

  const publicUrl = config.publicBaseUrl
    ? `${config.publicBaseUrl.replace(/\/+$/, "")}/${cleanKey}`
    : requestUrl;

  return {
    url: publicUrl,
    key: cleanKey,
    provider: config.provider,
    size: options.buffer.length,
  };
}

/**
 * Generates a presigned download URL for a file key.
 * In local mode, returns the direct public URL.
 */
export async function getSignedDownloadUrl(
  key: string,
  expiresInSeconds: number = 3600
): Promise<string> {
  const config = getStorageConfig();
  const cleanKey = key.replace(/^\/+/, "");

  if (config.provider === "local") {
    // If stored locally in public/uploads
    if (cleanKey.startsWith("uploads/")) {
      return `/${cleanKey}`;
    }
    return `/uploads/${cleanKey}`;
  }

  // Cloudflare R2 / AWS S3 Presigned GET Query SigV4
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const { host, baseUrl } = getHostAndBaseUrl(config);

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const uriPath = `/${cleanKey.split("/").map(encodeURIComponent).join("/")}`;

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresInSeconds),
    "X-Amz-SignedHeaders": "host",
  };

  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k])}`)
    .join("&");

  const canonicalHeaders = `host:${host}\n`;
  const canonicalRequest = [
    "GET",
    uriPath,
    canonicalQuery,
    canonicalHeaders,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = getSignatureKey(config.secretAccessKey, dateStamp, config.region, "s3");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  return `${baseUrl}${uriPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}

/**
 * Generates a presigned PUT upload URL for direct-to-cloud upload.
 * Allows mobile clients (Android/iOS) to upload directly to Cloudflare R2 / AWS S3.
 */
export async function getSignedUploadUrl(
  key: string,
  contentType: string,
  expiresInSeconds: number = 300
): Promise<{ uploadUrl: string; publicUrl: string; key: string; expiresIn: number }> {
  const config = getStorageConfig();
  const cleanKey = key.replace(/^\/+/, "");

  if (config.provider === "local") {
    // In local development mode, fallback to internal upload route
    const publicUrl = `/uploads/${cleanKey}`;
    return {
      uploadUrl: `/api/v1/mobile/uploads/direct?key=${encodeURIComponent(cleanKey)}`,
      publicUrl,
      key: cleanKey,
      expiresIn: expiresInSeconds,
    };
  }

  // Cloudflare R2 / AWS S3 Presigned PUT Query SigV4
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const { host, baseUrl } = getHostAndBaseUrl(config);

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const uriPath = `/${cleanKey.split("/").map(encodeURIComponent).join("/")}`;

  const queryParams: Record<string, string> = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${credentialScope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresInSeconds),
    "X-Amz-SignedHeaders": "content-type;host",
  };

  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(queryParams[k])}`)
    .join("&");

  const canonicalHeaders = `content-type:${contentType.trim().toLowerCase()}\nhost:${host}\n`;
  const canonicalRequest = [
    "PUT",
    uriPath,
    canonicalQuery,
    canonicalHeaders,
    "content-type;host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = getSignatureKey(config.secretAccessKey, dateStamp, config.region, "s3");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  const uploadUrl = `${baseUrl}${uriPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
  const publicUrl = config.publicBaseUrl
    ? `${config.publicBaseUrl.replace(/\/+$/, "")}/${cleanKey}`
    : `${baseUrl}${uriPath}`;

  return {
    uploadUrl,
    publicUrl,
    key: cleanKey,
    expiresIn: expiresInSeconds,
  };
}

/**
 * Deletes a file from storage.
 */
export async function deleteFile(key: string): Promise<boolean> {
  const config = getStorageConfig();
  const cleanKey = key.replace(/^\/+/, "");

  if (config.provider === "local") {
    const fullPath = path.join(process.cwd(), "public", "uploads", cleanKey);
    try {
      await fs.unlink(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  // AWS S3 / Cloudflare R2 DELETE
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const { host, baseUrl } = getHostAndBaseUrl(config);

  const uriPath = `/${cleanKey.split("/").map(encodeURIComponent).join("/")}`;
  const requestUrl = `${baseUrl}${uriPath}`;

  const headers: Record<string, string> = {
    host,
    "x-amz-content-sha256": sha256Hex(""),
    "x-amz-date": amzDate,
  };

  const sortedHeaderKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderKeys.map((k) => `${k}:${headers[k]}\n`).join("");
  const signedHeaders = sortedHeaderKeys.join(";");

  const canonicalRequest = [
    "DELETE",
    uriPath,
    "",
    canonicalHeaders,
    signedHeaders,
    sha256Hex(""),
  ].join("\n");

  const credentialScope = `${dateStamp}/${config.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const signingKey = getSignatureKey(config.secretAccessKey, dateStamp, config.region, "s3");
  const signature = crypto.createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const deleteRes = await fetch(requestUrl, {
    method: "DELETE",
    headers: {
      ...headers,
      authorization: authorizationHeader,
    },
  });

  return deleteRes.ok || deleteRes.status === 404;
}
