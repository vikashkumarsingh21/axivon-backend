import { computePartnerOnboardingState } from "../../lib/partners/onboarding";
import { Router, type Request } from "express";
import { requireAuth, requireRole } from "../../middleware/auth";
import { asyncHandler } from "../../middleware/error";
import { db } from "@/lib/db";
import { ApiError } from "@/lib/api-error";
import {
  createReferral,
  listPartnerCommissions,
  listPartnerReferrals,
} from "@/lib/partners/repository";
import { dispatchEmailAfterResponse } from "@/lib/email/dispatch";
import { z } from "zod";

export const partnerPortalRouter = Router();
partnerPortalRouter.use((_req, res, next) => {
  res.setHeader("Deprecation", "true");
  res.setHeader("X-Canonical-Path", "/api/v1/broker");
  next();
});
partnerPortalRouter.use(requireAuth, requireRole("BUSINESS_PARTNER"));

partnerPortalRouter.use(asyncHandler(async (req, _res, next) => {
  if (req.user!.role === "BUSINESS_PARTNER") {
    const profile = await db.brokerProfile.findUnique({ where: { userId: req.user!.id } });
    if (!profile || computePartnerOnboardingState(req.user!, profile).currentStep !== "COMPLETED") {
      throw new ApiError(403, "Complete mandatory partner onboarding first.");
    }
  }
  next();
}));

async function getOwnPartner(req: Request) {
  const { id, email } = req.user!;
  let partner = await db.partner.findUnique({ where: { userId: id } });
  if (!partner) {
    await db.partner.updateMany({
      where: { userId: null, email: email.toLowerCase() },
      data: { userId: id },
    });
    partner = await db.partner.findUnique({ where: { userId: id } });
  }
  if (!partner) throw new ApiError(404, "Partner account not found.");
  return partner;
}
partnerPortalRouter.get(
  "/me",
  asyncHandler(async (req, res) => {
    const partner = await getOwnPartner(req);
    const [referralCounts, commissions] = await Promise.all([
      db.referral.groupBy({
        by: ["status"],
        where: { partnerId: partner.id },
        _count: true,
      }),
      db.commission.findMany({
        where: { partnerId: partner.id },
        select: {
          amount: true,
          commissionAmount: true,
          status: true,
          currency: true,
        },
      }),
    ]);

    let totalReferrals = 0;
    let convertedReferrals = 0;
    let pendingReferrals = 0;

    for (const r of referralCounts) {
      totalReferrals += r._count;
      if (r.status === "CONVERTED") convertedReferrals += r._count;
      if (
        r.status === "SUBMITTED" ||
        r.status === "UNDER_REVIEW" ||
        r.status === "QUALIFIED"
      ) {
        pendingReferrals += r._count;
      }
    }

    let totalEarned = 0;
    let pendingPayout = 0;
    let paidOut = 0;

    for (const c of commissions) {
      const val = c.amount || c.commissionAmount || 0;
      totalEarned += val;
      if (c.status === "PAID") {
        paidOut += val;
      } else {
        pendingPayout += val;
      }
    }

    return res.json({
      success: true,
      data: {
        partner: {
          id: partner.id,
          fullName: partner.fullName,
          email: partner.email,
          phone: partner.phone,
          status: partner.status,
          appliedAt: partner.appliedAt,
          approvedAt: partner.approvedAt,
        },
        metrics: {
          totalReferrals,
          convertedReferrals,
          pendingReferrals,
          totalEarned,
          pendingPayout,
          paidOut,
          currency: commissions[0]?.currency || "INR",
        },
      },
    });
  }),
);

partnerPortalRouter.get(
  "/referrals",
  asyncHandler(async (req, res) => {
    const partner = await getOwnPartner(req);
    res.json({ success: true, data: await listPartnerReferrals(partner.id) });
  }),
);
partnerPortalRouter.get(
  "/commissions",
  asyncHandler(async (req, res) => {
    const partner = await getOwnPartner(req);
    res.json({ success: true, data: await listPartnerCommissions(partner.id) });
  }),
);
const referralSchema = z.object({
  prospectName: z.string().trim().min(2).max(250),
  prospectContact: z.string().trim().min(5).max(250),
  serviceNeeded: z
    .string()
    .trim()
    .min(1)
    .max(250)
    .optional()
    .default("Web & Custom Software Engineering"),
  notes: z.string().trim().max(5000).optional(),
});
partnerPortalRouter.post(
  "/referrals",
  asyncHandler(async (req, res) => {
    const partner = await getOwnPartner(req);
    if (partner.status !== "APPROVED")
      throw new ApiError(403, "Only approved partners can submit referrals.");
    const input = referralSchema.parse(req.body);
    const referral = await createReferral(partner.id, input);
    dispatchEmailAfterResponse({
      to: "info@axivontech.in",
      templateKey: "PARTNER_APPLICATION_RECEIVED",
      type: "INQUIRY_RECEIVED",
      variables: {
        name: partner.fullName,
        email: partner.email,
        phone: partner.phone,
        partnerId: partner.id,
        notificationType: `NEW_REFERRAL: ${input.prospectName} (${input.serviceNeeded})`,
      },
    });
    res
      .status(201)
      .json({
        success: true,
        message: "Referral submitted successfully.",
        data: referral,
      });
  }),
);
