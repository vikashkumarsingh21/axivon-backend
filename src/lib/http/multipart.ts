import type { Request } from "express";
import { ApiError } from "../api-error";

export interface ParsedMultipartFile {
  buffer: Buffer;
  filename: string;
  mimeType: string;
  size: number;
  fields: Record<string, string>;
}

/**
 * Reads an Express multipart/form-data request into a single uploaded File plus
 * string form fields, enforcing a strict byte limit in both Node.js and Cloudflare Workers.
 */
export async function parseSingleMultipartUpload(
  req: Request,
  options: { maxBytes: number; fieldName?: string }
): Promise<ParsedMultipartFile> {
  const contentType = String(req.headers["content-type"] || "");
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new ApiError(400, "Expected multipart/form-data upload payload.");
  }

  const declaredLength = parseInt(String(req.headers["content-length"] || "0"), 10);
  if (!Number.isNaN(declaredLength) && declaredLength > options.maxBytes) {
    throw new ApiError(
      413,
      `Uploaded file exceeds maximum allowed size of ${Math.round(options.maxBytes / (1024 * 1024))}MB.`
    );
  }

  const bodyBuffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > options.maxBytes) {
        settled = true;
        req.destroy();
        reject(
          new ApiError(
            413,
            `Uploaded file exceeds maximum allowed size of ${Math.round(options.maxBytes / (1024 * 1024))}MB.`
          )
        );
        return;
      }
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });

    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });

    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });

  if (bodyBuffer.length === 0) {
    throw new ApiError(400, "Empty upload payload.");
  }

  const webReq = new globalThis.Request("https://upload.local/form", {
    method: "POST",
    headers: { "content-type": contentType },
    body: new Uint8Array(bodyBuffer),
  });

  const formData = await webReq.formData().catch(() => {
    throw new ApiError(400, "Invalid multipart upload payload.");
  });
  const preferredField = options.fieldName || "file";
  let uploadedFile: File | null = null;
  const fields: Record<string, string> = Object.create(null);

  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") {
      fields[key] = value;
    } else if (value instanceof File && (!uploadedFile || key === preferredField)) {
      uploadedFile = value;
    }
  }

  if (!uploadedFile) {
    throw new ApiError(400, "No file field was provided in multipart upload.");
  }

  if (uploadedFile.size > options.maxBytes) {
    throw new ApiError(
      413,
      `Uploaded file exceeds maximum allowed size of ${Math.round(options.maxBytes / (1024 * 1024))}MB.`
    );
  }

  const arrayBuffer = await uploadedFile.arrayBuffer();
  const fileBuffer = Buffer.from(arrayBuffer);

  return {
    buffer: fileBuffer,
    filename: uploadedFile.name || "upload.bin",
    mimeType: (uploadedFile.type || "application/octet-stream").toLowerCase().trim(),
    size: fileBuffer.length,
    fields,
  };
}
