import type { Request } from "express";
import { requirePermission } from "@/lib/auth/permissions";

import { getKnowledgeGaps } from "@/lib/chatbot/knowledge-gap-logger";

export async function GET(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const status = searchParams.get("status") || undefined;
  const search = searchParams.get("search") || undefined;
  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(searchParams.get("limit") || "20", 10);

  const result = await getKnowledgeGaps({ status, search, page, limit });

  return Response.json({
    success: true,
    data: result.gaps,
    meta: {
      total: result.total,
      page,
      limit,
      pages: result.pages,
    },
  });
}
