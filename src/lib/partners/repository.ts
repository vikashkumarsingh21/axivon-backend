import { db } from "@/lib/db";
import {
  PartnerStatus,
  ReferralStatus,
  ClientSource,
  ClientStatus,
  ProjectStatus,
  ServiceType,
  Prisma,
} from "@prisma/client";

export type CommissionStatus = "PENDING" | "APPROVED" | "PAID";

/**
 * =============================================================================
 * PARTNER OPERATIONS (Strict Query Isolation)
 * =============================================================================
 */

export interface CreatePartnerInput {
  fullName: string;
  email: string;
  phone: string;
  userId?: string | null;
}

/**
 * Creates a new partner application record (Public Apply).
 */
export async function createPartnerApplication(data: CreatePartnerInput) {
  return db.partner.create({
    data: {
      fullName: data.fullName.trim(),
      email: data.email.toLowerCase().trim(),
      phone: data.phone.trim(),
      userId: data.userId || null,
      status: PartnerStatus.APPLIED,
    },
  });
}

/**
 * Resolves a partner by their linked User account ID.
 */
export async function getPartnerByUserId(userId: string) {
  return db.partner.findUnique({
    where: { userId },
  });
}

/**
 * Resolves a partner by their Partner ID.
 */
export async function getPartnerById(id: string) {
  return db.partner.findUnique({
    where: { id },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          status: true,
        },
      },
      _count: {
        select: {
          referrals: true,
          commissions: true,
          referredProjects: true,
        },
      },
    },
  });
}

/**
 * Lists partners for Admin review.
 */
export async function listPartners(filters?: {
  status?: PartnerStatus;
  search?: string;
  page?: number;
  limit?: number;
}) {
  const page = Math.max(1, filters?.page || 1);
  const limit = Math.min(100, Math.max(1, filters?.limit || 20));
  const skip = (page - 1) * limit;

  const where: Prisma.PartnerWhereInput = {};
  if (filters?.status) {
    where.status = filters.status;
  }
  if (filters?.search) {
    const q = filters.search.trim();
    where.OR = [
      { fullName: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      { phone: { contains: q, mode: "insensitive" } },
    ];
  }

  const [total, partners] = await Promise.all([
    db.partner.count({ where }),
    db.partner.findMany({
      where,
      skip,
      take: limit,
      orderBy: { appliedAt: "desc" },
      include: {
        user: {
          select: {
            id: true,
            name: true,
            email: true,
            status: true,
          },
        },
        _count: {
          select: {
            referrals: true,
            commissions: true,
            referredProjects: true,
          },
        },
      },
    }),
  ]);

  return {
    partners,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
}

/**
 * Admin updates partner application status (APPROVE, REJECT, SUSPEND).
 */
export async function updatePartnerStatus(
  partnerId: string,
  status: PartnerStatus,
  adminUserId?: string
) {
  const partner = await db.partner.findUnique({
    where: { id: partnerId },
  });
  if (!partner) throw new Error("Partner not found");

  const data: Prisma.PartnerUpdateInput = {
    status,
  };

  if (status === PartnerStatus.APPROVED && !partner.approvedAt) {
    data.approvedAt = new Date();
  }

  return db.partner.update({
    where: { id: partnerId },
    data,
  });
}

/**
 * Links a User authentication account to a Partner record.
 */
export async function linkUserToPartner(partnerId: string, userId: string) {
  return db.partner.update({
    where: { id: partnerId },
    data: { userId },
  });
}

/**
 * =============================================================================
 * REFERRAL OPERATIONS (Partner Portal Isolation: NEVER queries Client table)
 * =============================================================================
 */

export interface CreateReferralInput {
  prospectName: string;
  prospectContact: string;
  serviceNeeded: string;
  notes?: string;
}

/**
 * Partner submits a new business referral.
 */
export async function createReferral(partnerId: string, data: CreateReferralInput) {
  return db.referral.create({
    data: {
      partnerId,
      prospectName: data.prospectName.trim(),
      prospectContact: data.prospectContact.trim(),
      serviceNeeded: data.serviceNeeded.trim(),
      notes: data.notes?.trim() || null,
      status: ReferralStatus.SUBMITTED,
    },
  });
}

/**
 * Lists referrals for a SPECIFIC partner.
 * HARD ISOLATION RULE: Queries ONLY Referral & non-client project metadata.
 * Never touches Client table.
 */
export async function listPartnerReferrals(partnerId: string) {
  return db.referral.findMany({
    where: { partnerId },
    orderBy: { submittedAt: "desc" },
    select: {
      id: true,
      partnerId: true,
      prospectName: true,
      prospectContact: true,
      serviceNeeded: true,
      notes: true,
      status: true,
      submittedAt: true,
      convertedProjectId: true,
      convertedProject: {
        select: {
          id: true,
          title: true,
          status: true,
          serviceType: true,
        },
      },
      commissions: {
        select: {
          id: true,
          percentage: true,
          amount: true,
          status: true,
          paidAt: true,
        },
      },
    },
  });
}

/**
 * Admin: Lists all referrals across all partners.
 */
export async function listAllReferrals(filters?: {
  status?: ReferralStatus;
  partnerId?: string;
  search?: string;
  page?: number;
  limit?: number;
}) {
  const page = Math.max(1, filters?.page || 1);
  const limit = Math.min(100, Math.max(1, filters?.limit || 20));
  const skip = (page - 1) * limit;

  const where: Prisma.ReferralWhereInput = {};
  if (filters?.status) where.status = filters.status;
  if (filters?.partnerId) where.partnerId = filters.partnerId;
  if (filters?.search) {
    const q = filters.search.trim();
    where.OR = [
      { prospectName: { contains: q, mode: "insensitive" } },
      { prospectContact: { contains: q, mode: "insensitive" } },
      { serviceNeeded: { contains: q, mode: "insensitive" } },
      { partner: { fullName: { contains: q, mode: "insensitive" } } },
    ];
  }

  const [total, referrals] = await Promise.all([
    db.referral.count({ where }),
    db.referral.findMany({
      where,
      skip,
      take: limit,
      orderBy: { submittedAt: "desc" },
      include: {
        partner: {
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
          },
        },
        convertedProject: {
          select: {
            id: true,
            title: true,
            status: true,
            quotedAmount: true,
            currency: true,
          },
        },
        commissions: {
          select: {
            id: true,
            amount: true,
            percentage: true,
            status: true,
          },
        },
      },
    }),
  ]);

  return {
    referrals,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
}

/**
 * Admin updates referral status (UNDER_REVIEW, QUALIFIED, REJECTED).
 */
export async function updateReferralStatus(
  referralId: string,
  status: ReferralStatus,
  adminUserId?: string
) {
  return db.referral.update({
    where: { id: referralId },
    data: {
      status,
      reviewedByUserId: adminUserId || null,
    },
  });
}

/**
 * Helper to map arbitrary service string to ServiceType enum.
 */
function normalizeServiceType(raw: string): ServiceType {
  const upper = raw.toUpperCase().replace(/\s+/g, "_");
  if (upper.includes("MOBILE")) return ServiceType.MOBILE_APP;
  if (upper.includes("AI") || upper.includes("MACHINE")) return ServiceType.AI_SOLUTIONS;
  if (upper.includes("MARKETING")) return ServiceType.DIGITAL_MARKETING;
  if (upper.includes("SEO")) return ServiceType.SEO;
  if (upper.includes("WEB") || upper.includes("SITE")) return ServiceType.WEB_DEV;
  return ServiceType.CUSTOM_SOFTWARE;
}

/**
 * =============================================================================
 * REFERRAL CONVERSION (Converts Referral into real Client + Project)
 * =============================================================================
 * When marked CONVERTED by admin:
 * 1. Creates Client (source: PARTNER_REFERRAL, status: NEW)
 * 2. Creates Project (status: INQUIRY, referredByPartnerId: partner.id)
 * 3. Updates Referral (status: CONVERTED, convertedProjectId: project.id)
 * 4. Logs audit activity in ClientActivityLog
 * 5. Generates initial Commission record (status: PENDING)
 */
export async function convertReferralToProject(
  referralId: string,
  adminUserId: string,
  options?: {
    title?: string;
    quotedAmount?: number;
    currency?: string;
    serviceType?: ServiceType;
    commissionPercentage?: number;
  }
) {
  const referral = await db.referral.findUnique({
    where: { id: referralId },
    include: {
      partner: true,
    },
  });

  if (!referral) throw new Error("Referral not found");
  if (referral.status === ReferralStatus.CONVERTED && referral.convertedProjectId) {
    throw new Error("This referral has already been converted into a project");
  }

  // Parse contact details (can be email or phone or both)
  let contactEmail = "";
  let contactPhone = "";
  if (referral.prospectContact.includes("@")) {
    contactEmail = referral.prospectContact.trim().toLowerCase();
  } else {
    contactPhone = referral.prospectContact.trim();
  }

  if (!contactEmail) {
    const slug = referral.prospectName.toLowerCase().replace(/[^a-z0-9]/g, "");
    contactEmail = `${slug || "referral"}-${Date.now().toString().slice(-4)}@prospect.axivontech.in`;
  }
  if (!contactPhone) {
    contactPhone = "+91 00000 00000";
  }

  const sType = options?.serviceType || normalizeServiceType(referral.serviceNeeded);
  const qAmount = options?.quotedAmount || 0;
  const curr = options?.currency || "INR";
  const projTitle = options?.title?.trim() || `${referral.prospectName} - ${referral.serviceNeeded}`;
  const commPercent = options?.commissionPercentage ?? 10; // Default 10%

  return db.$transaction(async (tx) => {
    // 1. Create real Client
    const client = await tx.client.create({
      data: {
        fullName: referral.prospectName,
        email: contactEmail,
        phone: contactPhone,
        source: ClientSource.PARTNER_REFERRAL,
        status: ClientStatus.QUALIFIED,
        createdByUserId: adminUserId,
      },
    });

    // 2. Create real Project with single nullable link: referredByPartnerId
    const project = await tx.project.create({
      data: {
        clientId: client.id,
        title: projTitle,
        description: `Generated from partner referral submitted by ${referral.partner.fullName}. Original notes: ${referral.notes || "None"}`,
        serviceType: sType,
        status: ProjectStatus.INQUIRY,
        quotedAmount: qAmount,
        currency: curr,
        referredByPartnerId: referral.partnerId, // The ONE allowed link
      },
    });

    // 3. Update Referral
    const updatedReferral = await tx.referral.update({
      where: { id: referralId },
      data: {
        status: ReferralStatus.CONVERTED,
        convertedProjectId: project.id,
        reviewedByUserId: adminUserId,
      },
    });

    // 4. Record in ClientActivityLog
    await tx.clientActivityLog.create({
      data: {
        clientId: client.id,
        projectId: project.id,
        action: "CLIENT_CONVERTED_FROM_PARTNER_REFERRAL",
        meta: {
          referralId: referral.id,
          partnerId: referral.partnerId,
          partnerName: referral.partner.fullName,
          convertedBy: adminUserId,
          timestamp: new Date().toISOString(),
        },
      },
    });

    // 5. Create initial Commission tracking record (PENDING)
    const initialCommissionAmount = (qAmount * commPercent) / 100;
    const commission = await tx.commission.create({
      data: {
        partnerId: referral.partnerId,
        projectId: project.id,
        referralId: referral.id,
        percentage: commPercent,
        amount: initialCommissionAmount,
        commissionAmount: initialCommissionAmount,
        projectValue: qAmount,
        currency: curr,
        status: "PENDING",
      },
    });

    return {
      client,
      project,
      referral: updatedReferral,
      commission,
    };
  });
}

/**
 * =============================================================================
 * COMMISSION OPERATIONS (Partner Portal Isolation: NEVER queries Client table)
 * =============================================================================
 */

/**
 * Lists commissions for a SPECIFIC partner.
 * HARD ISOLATION RULE: Queries ONLY Commission & Project title. Never exposes Client.
 */
export async function listPartnerCommissions(partnerId: string) {
  return db.commission.findMany({
    where: { partnerId },
    orderBy: { calculatedAt: "desc" },
    select: {
      id: true,
      partnerId: true,
      projectId: true,
      referralId: true,
      percentage: true,
      flatAmount: true,
      amount: true,
      commissionAmount: true,
      currency: true,
      status: true,
      calculatedAt: true,
      paidAt: true,
      payoutReference: true,
      notes: true,
      project: {
        select: {
          id: true,
          title: true,
          serviceType: true,
          status: true,
        },
      },
      referral: {
        select: {
          id: true,
          prospectName: true,
          serviceNeeded: true,
        },
      },
    },
  });
}

/**
 * Admin: Lists all commissions across partners.
 */
export async function listAllCommissions(filters?: {
  status?: string;
  partnerId?: string;
  page?: number;
  limit?: number;
}) {
  const page = Math.max(1, filters?.page || 1);
  const limit = Math.min(100, Math.max(1, filters?.limit || 20));
  const skip = (page - 1) * limit;

  const where: Prisma.CommissionWhereInput = {
    partnerId: filters?.partnerId || { not: null },
  };
  if (filters?.status) {
    where.status = filters.status;
  }

  const [total, commissions] = await Promise.all([
    db.commission.count({ where }),
    db.commission.findMany({
      where,
      skip,
      take: limit,
      orderBy: { calculatedAt: "desc" },
      include: {
        partner: {
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
          },
        },
        project: {
          select: {
            id: true,
            title: true,
            status: true,
            quotedAmount: true,
            currency: true,
          },
        },
        referral: {
          select: {
            id: true,
            prospectName: true,
            serviceNeeded: true,
          },
        },
      },
    }),
  ]);

  return {
    commissions,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    },
  };
}

/**
 * Admin: Approves a commission record.
 */
export async function approveCommission(commissionId: string, adminUserId: string) {
  return db.commission.update({
    where: { id: commissionId },
    data: {
      status: "APPROVED",
      approvedAt: new Date(),
      approvedById: adminUserId,
    },
  });
}

/**
 * Admin: Marks a commission record as PAID with payout reference.
 */
export async function markCommissionPaid(
  commissionId: string,
  adminUserId: string,
  payoutData?: {
    payoutReference?: string;
    payoutNotes?: string;
  }
) {
  return db.commission.update({
    where: { id: commissionId },
    data: {
      status: "PAID",
      paidAt: new Date(),
      paidById: adminUserId,
      payoutReference: payoutData?.payoutReference || `PO-${Date.now().toString(36).toUpperCase()}`,
      payoutNotes: payoutData?.payoutNotes || null,
    },
  });
}

/**
 * =============================================================================
 * AUTO-COMMISSION HOOK (Triggered when PaymentRequest is marked PAID)
 * =============================================================================
 * When a Project's PaymentRequest is marked PAID in Phase 3, if project has
 * referredByPartnerId, auto-creates or updates the Commission record.
 */
export async function autoAttributeCommissionOnPayment(params: {
  projectId: string;
  amountPaid: number;
  currency: string;
  paymentRequestId: string;
}) {
  const project = await db.project.findUnique({
    where: { id: params.projectId },
    select: {
      id: true,
      title: true,
      referredByPartnerId: true,
    },
  });

  if (!project || !project.referredByPartnerId) {
    // Project is a direct client project, no partner attribution
    return null;
  }

  const partnerId = project.referredByPartnerId;

  // Check if commission record already exists for this project
  const existingCommission = await db.commission.findFirst({
    where: {
      projectId: project.id,
      partnerId,
    },
  });

  const percentage = existingCommission?.percentage || 10; // Default 10%
  const commissionAmount = (params.amountPaid * percentage) / 100;

  if (existingCommission) {
    // Update existing commission with newly collected amount and mark APPROVED
    const updated = await db.commission.update({
      where: { id: existingCommission.id },
      data: {
        amount: (existingCommission.amount || 0) + commissionAmount,
        commissionAmount: (existingCommission.commissionAmount || 0) + commissionAmount,
        status: "APPROVED",
        notes: `Updated from PaymentRequest ${params.paymentRequestId} (${params.currency} ${params.amountPaid.toLocaleString("en-IN")})`,
      },
    });
    return updated;
  } else {
    // Create new commission record
    const created = await db.commission.create({
      data: {
        partnerId,
        projectId: project.id,
        percentage,
        amount: commissionAmount,
        commissionAmount,
        currency: params.currency,
        status: "APPROVED",
        notes: `Auto-generated from PaymentRequest ${params.paymentRequestId} (${params.currency} ${params.amountPaid.toLocaleString("en-IN")})`,
      },
    });
    return created;
  }
}
