import type { Request } from "express";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { updateKnowledgeGapStatus } from "@/lib/chatbot/knowledge-gap-logger";

export async function PATCH(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  const params = await props.params;
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const body = req.body;
  const { status } = body;

  if (!["ADDRESSED", "IGNORED", "OPEN"].includes(status)) {
    throw new ApiError(
      400,
      "Invalid status. Must be ADDRESSED, IGNORED, or OPEN.",
    );
  }

  const success = await updateKnowledgeGapStatus(params.id, status as any);
  if (!success) {
    throw new ApiError(404, "Knowledge gap not found or could not be updated.");
  }

  return Response.json({
    success: true,
    message: `Gap status updated to ${status}.`,
  });
}
