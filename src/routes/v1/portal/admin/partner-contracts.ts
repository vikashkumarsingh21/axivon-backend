import type { Request } from "express";
import { db } from "@/lib/db";
import { requirePermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api-error";

export async function GET(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "users:read");

  const { searchParams } = new URL(req.originalUrl, "http://localhost");
  const status = searchParams.get("status") || "";
  const search = searchParams.get("search") || "";
  const page = Math.max(1, parseInt(searchParams.get("page") || "1"));
  const limit = 15;
  const skip = (page - 1) * limit;

  const where: Record<string, unknown> = {};
  if (status) where.status = status;
  if (search) {
    where.partnerProject = {
      OR: [
        { projectCode: { contains: search, mode: "insensitive" } },
        { clientName: { contains: search, mode: "insensitive" } },
        { companyName: { contains: search, mode: "insensitive" } },
      ],
    };
  }

  const [contracts, total] = await Promise.all([
    db.partnerContract.findMany({
      where,
      include: {
        versions: {
          orderBy: { versionNumber: "desc" },
          take: 1,
        },
        partnerProject: {
          select: {
            id: true,
            projectCode: true,
            clientName: true,
            companyName: true,
            status: true,
            projectBudget: true,
            brokerProfile: { select: { user: { select: { name: true } } } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
      skip,
      take: limit,
    }),
    db.partnerContract.count({ where }),
  ]);

  return Response.json({
    data: contracts,
    meta: { total, page, pages: Math.ceil(total / limit) },
  });
}

// POST: Send a contract for a project
export async function POST(req: Request) {
  const userId = req.user!.id;
  await requirePermission(userId, "users:write");

  const body = req.body;
  const {
    partnerProjectId,
    contractName,
    contractDescription,
    contractFileUrl,
    contractStorageKey,
  } = body;

  if (!partnerProjectId || !contractName || !contractFileUrl) {
    throw new ApiError(
      400,
      "Project ID, contract name, and contract file are required.",
    );
  }

  const project = await db.partnerProject.findUnique({
    where: { id: partnerProjectId },
    include: { contract: true, brokerProfile: { select: { userId: true, user: { select: { email: true, name: true } } } } },
  });
  if (!project) throw new ApiError(404, "Project not found.");
  if (project.contract)
    throw new ApiError(409, "A contract already exists for this project.");

  const txOps: any[] = [
    db.partnerContract.create({
      data: {
        partnerProjectId,
        status: "SENT",
        versions: {
          create: {
            versionNumber: 1,
            contractName: contractName.trim(),
            contractDescription: contractDescription?.trim() || null,
            contractFileUrl,
            contractStorageKey: contractStorageKey || null,
            sentById: userId!,
            status: "SENT",
          },
        },
      },
    }),
    db.partnerProject.update({
      where: { id: partnerProjectId },
      data: { status: "CONTRACT_SENT" },
    }),
    db.auditLog.create({
      data: {
        userId,
        action: "CONTRACT_SENT",
        resource: "PartnerContract",
        details: { projectId: partnerProjectId, contractName },
      },
    }),
  ];

  if (project.brokerProfile?.userId) {
    txOps.push(
      db.notification.create({
        data: {
          userId: project.brokerProfile.userId,
          type: "SYSTEM",
          title: "Contract Sent",
          message: `A contract "${contractName}" has been sent for project ${project.projectCode}. Please review and sign.`,
          link: `/broker/projects/${partnerProjectId}`,
        },
      }),
    );
  }

  const [contract] = await db.$transaction(txOps);

  if (project.brokerProfile?.user?.email) {
    const { dispatchEmailAfterResponse } = await import("@/lib/email/dispatch");
    dispatchEmailAfterResponse({
      to: project.brokerProfile.user.email,
      templateKey: "PARTNER_CONTRACT_UPDATE",
      eventKey: `partner_contract_sent:${contract.id}:v1`,
      variables: {
        name: project.brokerProfile.user.name,
        projectCode: project.projectCode,
        contractName: contractName.trim(),
        title: "New Partner Contract Ready for Signature",
        badgeText: "Contract Sent",
        variant: "amber",
        message: `A contract "${contractName.trim()}" has been uploaded for project ${project.projectCode}. Review the agreement and submit your signed copy in the Broker Portal.`,
        link: `/broker/projects/${partnerProjectId}`,
      },
      metadata: { partnerProjectId, contractId: contract.id },
    });
  }

  return Response.json({ data: contract }, { status: 201 });
}
