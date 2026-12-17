import test from "node:test";
import assert from "node:assert/strict";

process.env.NODE_ENV = "test";

const now = new Date();
const sampleProfiles = [
  // 1. Fully completed, ACTIVE
  {
    id: "bp-1",
    kycStatus: "VERIFIED",
    passwordChangedAt: now,
    kycSubmittedAt: now,
    aadhaarImageUrl: "/api/v1/vault/1.png",
    agreementAcceptedAt: now,
    onboardingFeePaidAt: now,
    user: { mustChangePassword: false, status: "ACTIVE" },
  },
  // 2. Rejected KYC (all dates present, but kycStatus === REJECTED)
  {
    id: "bp-2",
    kycStatus: "REJECTED",
    passwordChangedAt: now,
    kycSubmittedAt: now,
    aadhaarImageUrl: "/api/v1/vault/2.png",
    agreementAcceptedAt: now,
    onboardingFeePaidAt: now,
    user: { mustChangePassword: false, status: "ACTIVE" },
  },
  // 3. Missing payment receipt (onboardingFeePaidAt === null)
  {
    id: "bp-3",
    kycStatus: "PENDING",
    passwordChangedAt: now,
    kycSubmittedAt: now,
    aadhaarImageUrl: "/api/v1/vault/3.png",
    agreementAcceptedAt: now,
    onboardingFeePaidAt: null,
    user: { mustChangePassword: false, status: "ACTIVE" },
  },
  // 4. Inactive user (onboarding complete, but user.status === INACTIVE)
  {
    id: "bp-4",
    kycStatus: "VERIFIED",
    passwordChangedAt: now,
    kycSubmittedAt: now,
    aadhaarImageUrl: "/api/v1/vault/4.png",
    agreementAcceptedAt: now,
    onboardingFeePaidAt: now,
    user: { mustChangePassword: false, status: "INACTIVE" },
  },
  // 5. Empty aadhaarImageUrl string
  {
    id: "bp-5",
    kycStatus: "PENDING",
    passwordChangedAt: now,
    kycSubmittedAt: now,
    aadhaarImageUrl: "",
    agreementAcceptedAt: now,
    onboardingFeePaidAt: null,
    user: { mustChangePassword: false, status: "ACTIVE" },
  },
  // 6. Password not changed (mustChangePassword === true)
  {
    id: "bp-6",
    kycStatus: "PENDING",
    passwordChangedAt: null,
    kycSubmittedAt: null,
    aadhaarImageUrl: null,
    agreementAcceptedAt: null,
    onboardingFeePaidAt: null,
    user: { mustChangePassword: true, status: "ACTIVE" },
  },
];

function matchesWhere(row: any, where: any): boolean {
  if (!where) return true;
  if (where.AND) {
    for (const clause of where.AND) {
      if (!matchesWhere(row, clause)) return false;
    }
  }
  for (const [k, cond] of Object.entries(where)) {
    if (k === "AND") continue;
    if (k === "user") {
      if (!matchesWhere(row.user, cond)) return false;
      continue;
    }
    const val = row[k];
    if (cond && typeof cond === "object" && !Array.isArray(cond)) {
      if ("not" in cond) {
        if (cond.not === null && val === null) return false;
        if (cond.not !== null && val === cond.not) return false;
      }
    } else if (val !== cond) {
      return false;
    }
  }
  return true;
}

let findManyCalled = false;

(globalThis as any).prismaGlobal = {
  brokerProfile: {
    findMany: async () => {
      findManyCalled = true;
      return sampleProfiles;
    },
    count: async (args?: { where?: any }) => {
      if (!args?.where) return sampleProfiles.length;
      return sampleProfiles.filter((row) => matchesWhere(row, args.where)).length;
    },
  },
};

import {
  computePartnerOnboardingState,
  getPartnerOnboardingSummary,
} from "../src/lib/partners/onboarding";

test("ISS-10: DB-side aggregate counts match legacy JS loop for rejected KYC, missing receipts, and inactive users", async () => {
  // Legacy JS loop computation
  let passwordChangedCount = 0;
  let kycSubmittedCount = 0;
  let feePaidCount = 0;
  let activeAccountsCount = 0;
  for (const bp of sampleProfiles) {
    const { step1PasswordDone, step2KycDone, step3PaymentDone } =
      computePartnerOnboardingState(bp.user, bp);
    if (step1PasswordDone) passwordChangedCount += 1;
    if (step2KycDone) kycSubmittedCount += 1;
    if (step3PaymentDone) feePaidCount += 1;
    if (bp.user.status === "ACTIVE" && step1PasswordDone && step2KycDone && step3PaymentDone) {
      activeAccountsCount += 1;
    }
  }
  const legacySummary = {
    totalPartners: sampleProfiles.length,
    passwordChangedCount,
    pendingPasswordCount: sampleProfiles.length - passwordChangedCount,
    kycSubmittedCount,
    pendingKycCount: sampleProfiles.length - kycSubmittedCount,
    feePaidCount,
    pendingFeeCount: sampleProfiles.length - feePaidCount,
    activeAccountsCount,
    onboardingPendingCount: sampleProfiles.length - activeAccountsCount,
  };

  findManyCalled = false;
  const dbSummary = await getPartnerOnboardingSummary();

  assert.equal(findManyCalled, false, "getPartnerOnboardingSummary must not call brokerProfile.findMany");
  assert.deepEqual(dbSummary, legacySummary);
  assert.equal(dbSummary.totalPartners, 6);
  assert.equal(dbSummary.kycSubmittedCount, 3); // bp-1, bp-3, bp-4 (excludes bp-2 REJECTED, bp-5 empty aadhaar, bp-6 null)
  assert.equal(dbSummary.feePaidCount, 3); // bp-1, bp-2, bp-4 (excludes missing receipts bp-3, bp-5, bp-6)
  assert.equal(dbSummary.activeAccountsCount, 1); // only bp-1 (excludes bp-4 INACTIVE)
});
