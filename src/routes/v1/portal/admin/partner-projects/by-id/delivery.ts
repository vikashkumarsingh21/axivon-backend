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
    include: {
      brokerProfile: { select: { userId: true, user: { select: { email: true, name: true } } } },
    },
  });

  if (!project) throw new ApiError(404, "Project not found.");

  if (project.qaStatus !== "UAT_APPROVED") {
    throw new ApiError(400, "Project UAT must be approved before delivery.");
  }

  let updatedProject = project;
  if (project.status !== "DELIVERED" && project.status !== "COMPLETED") {
    updatedProject = await db.partnerProject.update({
      where: { id },
      data: {
        status: "DELIVERED",
        deliveredAt: new Date(),
      },
      include: {
        brokerProfile: { select: { userId: true, user: { select: { email: true, name: true } } } },
      },
    });

    await db.auditLog.create({
      data: {
        userId,
        action: "PROJECT_DELIVERED",
        resource: "PartnerProject",
        details: { projectId: id, projectCode: project.projectCode },
      },
    });
  }

  // Automatically generate and publish the verified delivery report
  const { reportDoc } = await generateAndPublishDeliveryReport(id, userId);

  const { dispatchEmailAfterResponse } = await import("@/lib/email/dispatch");
  const clientUserRecord = project.clientUserId
    ? await db.user.findUnique({ where: { id: project.clientUserId }, select: { email: true, name: true } }).catch(() => null)
    : null;
  const clientEmail = clientUserRecord?.email || project.clientEmail;
  if (clientEmail) {
    dispatchEmailAfterResponse({
      to: clientEmail,
      templateKey: "PROJECT_STATUS_UPDATE",
      type: "PROJECT_STATUS_UPDATE",
      eventKey: `partner_project_delivered:${id}:client`,
      variables: {
        clientName: clientUserRecord?.name || project.clientName || "Valued Client",
        projectTitle: `${project.projectName} (${project.projectCode})`,
        statusLabel: "Delivered & Report Published",
        statusNotes: "Your project has officially been delivered and the verified delivery report is now available in your portal.",
        link: `/client/projects/${id}`,
      },
      metadata: { partnerProjectId: id, projectCode: project.projectCode },
    });
  }

  // Notify client if account exists
  if (project.clientUserId) {
    await db.notification.create({
      data: {
        userId: project.clientUserId,
        type: "SYSTEM",
        title: "Project Delivered & Report Published",
        message: `Your project ${project.projectCode} has officially been delivered! Your verified delivery report is now available for review and download.`,
        link: `/client/projects/${id}`,
      },
    });
  }

  // Notify broker if broker-referred
  if (project.brokerProfile?.userId) {
    await db.notification.create({
      data: {
        userId: project.brokerProfile.userId,
        type: "SYSTEM",
        title: "Project Delivered",
        message: `Project ${project.projectCode} has been delivered and final delivery report published.`,
        link: `/broker/projects/${id}`,
      },
    });
    if (project.brokerProfile.user?.email) {
      dispatchEmailAfterResponse({
        to: project.brokerProfile.user.email,
        templateKey: "PROJECT_STATUS_UPDATE",
        type: "PROJECT_STATUS_UPDATE",
        eventKey: `partner_project_delivered:${id}:broker`,
        variables: {
          clientName: project.brokerProfile.user.name || "Partner",
          projectTitle: `${project.projectName} (${project.projectCode})`,
          statusLabel: "Delivered",
          statusNotes: `Referred project ${project.projectCode} has been delivered and its final delivery report is published.`,
          link: `/broker/projects/${id}`,
        },
        metadata: { partnerProjectId: id, projectCode: project.projectCode },
      });
    }
  }

  return Response.json({
    success: true,
    data: updatedProject,
    deliveryReport: {
      id: reportDoc.id,
      title: reportDoc.title,
      category: reportDoc.category,
    },
  });
}
