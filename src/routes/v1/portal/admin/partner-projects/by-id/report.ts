import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";
import { generateAndPublishDeliveryReport } from "@/lib/reports/project-report-generator";

export async function POST(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  const params = await props.params;
  const { id } = params;
  const userId = req.user!.id;
  await requirePermission(userId, "users:write");

  if (!userId) throw new ApiError(401, "Unauthorized");

  const project = await db.partnerProject.findUnique({
    where: { id },
    select: { id: true, projectCode: true },
  });

  if (!project) throw new ApiError(404, "Project not found.");

  const { reportDoc, reportHtml } = await generateAndPublishDeliveryReport(
    id,
    userId,
  );

  return Response.json({
    success: true,
    message: `Verified delivery report generated and published for ${project.projectCode}.`,
    document: {
      id: reportDoc.id,
      title: reportDoc.title,
      category: reportDoc.category,
      fileUrl: reportDoc.fileUrl,
    },
  });
}

export async function GET(
  req: Request,
  props: { params: Promise<{ id: string }> },
) {
  const params = await props.params;
  const { id } = params;
  const userId = req.user!.id;
  await requirePermission(userId, "users:read");

  const reportDoc = await db.partnerDocument.findFirst({
    where: {
      partnerProjectId: id,
      category: "CLIENT_REPORT",
    },
    orderBy: { createdAt: "desc" },
  });

  if (!reportDoc) {
    return Response.json(
      {
        success: false,
        message: "No delivery report generated yet for this project.",
      },
      { status: 404 },
    );
  }

  return Response.json({
    success: true,
    document: reportDoc,
  });
}
