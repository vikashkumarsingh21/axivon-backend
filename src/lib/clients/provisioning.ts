import { db } from "@/lib/db";
import { EmailService } from "@/lib/email/service";
import crypto from "crypto";

export interface ProvisionClientAccountParams {
  email: string;
  fullName: string;
  phone?: string | null;
  projectId?: string | null;
  partnerProjectId?: string | null;
  clientId?: string | null;
  crmClientId?: string | null;
  companyName?: string | null;
  projectName?: string | null;
  projectCode?: string | null;
  tx?: any;
}

export interface ProvisionClientAccountResult {
  userId: string;
  isNewUser: boolean;
  activationToken: string | null;
  emailDispatched: boolean;
  user: {
    id: string;
    email: string;
    name: string;
    status: string;
  };
}

/**
 * Idempotent Client Portal Provisioning Service.
 *
 * Ensures a single unified User account with role CLIENT exists for a client.
 * Generates single-use crypto-random activation token, links entity foreign keys
 * (Project.clientUserId, PartnerProject.clientUserId, Client.userId, CrmClient.userId),
 * and dispatches the /client/activate?token=... onboarding email only when required.
 */
export async function provisionClientPortalAccount(
  params: ProvisionClientAccountParams
): Promise<ProvisionClientAccountResult> {
  const prisma = params.tx || db;
  const normalizedEmail = params.email.trim().toLowerCase();
  const name = params.fullName.trim() || "Client";

  let clientUser = await prisma.user.findUnique({
    where: { email: normalizedEmail },
  });

  let isNewUser = false;
  let activationToken: string | null = null;

  if (!clientUser) {
    const token = crypto.randomBytes(32).toString("hex");
    activationToken = token;

    clientUser = await prisma.user.create({
      data: {
        email: normalizedEmail,
        name,
        phone: params.phone || null,
        passwordHash: "TEMPORARY_AWAITING_SETUP",
        mustChangePassword: true,
        activationToken: token,
        status: "PENDING_ACTIVATION",
      },
    });
    isNewUser = true;

    // Assign CLIENT role if role exists
    const clientRole = await prisma.role.findUnique({ where: { name: "CLIENT" } });
    if (clientRole) {
      await prisma.userRole
        .create({
          data: {
            userId: clientUser.id,
            roleId: clientRole.id,
          },
        })
        .catch(() => {});
    }

    // Auto-create or link CrmClient profile if not existing
    if (params.crmClientId) {
      await prisma.crmClient
        .update({
          where: { id: params.crmClientId },
          data: { userId: clientUser.id },
        })
        .catch(() => {});
    } else {
      const existingCrm = await prisma.crmClient.findFirst({
        where: { email: normalizedEmail },
      });
      if (existingCrm) {
        await prisma.crmClient
          .update({
            where: { id: existingCrm.id },
            data: { userId: clientUser.id },
          })
          .catch(() => {});
      } else if (params.partnerProjectId) {
        await prisma.crmClient
          .create({
            data: {
              clientCode: `CLI-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
              companyName: params.companyName || name,
              contactName: name,
              email: normalizedEmail,
              phone: params.phone || null,
              ownerId: clientUser.id,
              userId: clientUser.id,
              status: "ONBOARDING",
            },
          })
          .catch(() => {});
      }
    }
  } else {
    // Existing user: check if still pending activation
    if (clientUser.status === "PENDING_ACTIVATION") {
      if (clientUser.activationToken) {
        activationToken = clientUser.activationToken;
      } else {
        const token = crypto.randomBytes(32).toString("hex");
        await prisma.user.update({
          where: { id: clientUser.id },
          data: { activationToken: token },
        });
        activationToken = token;
      }
    } else {
      // User is already active; do not issue a duplicate invitation
      activationToken = null;
    }
  }

  // Link Direct Project
  if (params.projectId) {
    await prisma.project
      .update({
        where: { id: params.projectId },
        data: { clientUserId: clientUser.id },
      })
      .catch(() => {});
  }

  // Link Partner Project
  if (params.partnerProjectId) {
    await prisma.partnerProject
      .update({
        where: { id: params.partnerProjectId },
        data: { clientUserId: clientUser.id },
      })
      .catch(() => {});
  }

  // Link Core Client
  if (params.clientId && prisma.client?.update) {
    await prisma.client
      .update({
        where: { id: params.clientId },
        data: { userId: clientUser.id },
      })
      .catch(() => {});
  } else if (prisma.client?.findFirst) {
    const existingClient = await prisma.client.findFirst({
      where: { email: normalizedEmail },
    });
    if (existingClient && !existingClient.userId && prisma.client?.update) {
      await prisma.client
        .update({
          where: { id: existingClient.id },
          data: { userId: clientUser.id },
        })
        .catch(() => {});
    }
  }

  // Dispatch activation email asynchronously only if not already active
  let emailDispatched = false;
  if (activationToken && (isNewUser || clientUser.status === "PENDING_ACTIVATION")) {
    const baseUrl =
      process.env.FRONTEND_URL || process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL || "https://axivontech.in";
    const activationLink = `${baseUrl}/client/activate?token=${activationToken}`;

    try {
      await EmailService.send({
        to: normalizedEmail,
        templateKey: "CLIENT_ACCOUNT_ACTIVATION",
        eventKey: `client_activation_${clientUser.id}_${Date.now()}`,
        variables: {
          name,
          clientName: name,
          companyName: params.companyName || name,
          projectName: params.projectName || "Project Deliverables",
          projectCode: params.projectCode || "AXV-PRJ",
          activationLink,
          link: activationLink,
          activationToken,
          title: `Activate Your Axivon Client Portal — ${params.projectName || "Axivon Technologies"}`,
          message: `Your project ${
            params.projectCode ? `(${params.projectCode})` : ""
          } has officially commenced! Please activate your AXIVON ONE Client Portal account using the secure link below to review project deliverables, milestones, and sign-offs:\n\n${activationLink}`,
        },
      });
      emailDispatched = true;
    } catch (err) {
      console.error("[Provisioning] Failed to dispatch activation email:", err);
    }
  }

  return {
    userId: clientUser.id,
    isNewUser,
    activationToken,
    emailDispatched,
    user: {
      id: clientUser.id,
      email: clientUser.email,
      name: clientUser.name,
      status: clientUser.status,
    },
  };
}
