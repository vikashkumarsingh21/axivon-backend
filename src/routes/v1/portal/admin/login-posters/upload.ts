import { readUploadForm } from "@/lib/http/portal-handler";
import type { Request } from "express";
import path from "path";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { uploadFile } from "@/lib/storage/object-storage";

export async function POST(req: Request) {
  try {
    const userId = req.user!.id;
    await requirePermission(userId, "admin:access");

    const formData = await readUploadForm(req);
    const file = formData.get("file") as File | null;

    if (!file) {
      throw new ApiError(400, "No file uploaded. Please select an image file.");
    }

    // Validate mime type
    const validMimes = [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
      "image/avif",
    ];
    if (!validMimes.includes(file.type)) {
      throw new ApiError(
        400,
        `Invalid file format (${file.type}). Please upload a JPEG, PNG, WebP, GIF, or AVIF image.`,
      );
    }

    // Limit size to 10MB
    const maxSize = 10 * 1024 * 1024;
    if (file.size > maxSize) {
      throw new ApiError(400, "Image file size exceeds the 10MB limit.");
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // Determine extension
    const extMap: Record<string, string> = {
      "image/jpeg": ".jpg",
      "image/png": ".png",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "image/avif": ".avif",
    };
    const ext = extMap[file.type] || path.extname(file.name) || ".png";
    const filename = `poster-${Date.now()}-${Math.random().toString(36).substring(2, 9)}${ext}`;

    const uploadRes = await uploadFile({
      key: `posters/${filename}`,
      buffer,
      contentType: file.type || "image/png",
      isPublic: true,
    });

    const publicUrl = uploadRes.url;

    return Response.json({
      success: true,
      url: publicUrl,
      filename,
      size: file.size,
      mimeType: file.type,
    });
  } catch (error: any) {
    console.error("[Poster Upload Error]:", error);
    throw error;
  }
}
