import type { Request } from "express";
import { requirePermission } from "@/lib/auth/permissions";

import { seedInitialKnowledge } from "@/lib/chatbot/knowledge-base";

export async function POST(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "admin:access");

  const result = await seedInitialKnowledge(userId);

  return Response.json({
    success: result.success,
    message: `Knowledge seeding complete: ${result.seededCount} records created, ${result.skippedCount} existing records preserved.`,
    data: result,
  });
}
