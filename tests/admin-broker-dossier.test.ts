import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "test_session_secret_for_broker_dossier_123456";

let currentUserStatus = "ACTIVE";
let currentKycStatus = "SUBMITTED";
let currentKycRemarks: string | null = null;
let sessionsCleared = 0;
let refreshTokensCleared = 0;
const auditEntries: any[] = [];

const brokerUserRecord = {
  id: "usr_broker_1",
  name: "Lipi Verma",
  email: "lipi@partner.example",
  phone: "+919876543210",
  get status() {
    return currentUserStatus;
  },
  createdAt: new Date("2026-12-17T10:00:00Z"),
  userRoles: [{ role: { name: "BUSINESS_PARTNER", rolePermissions: [] } }],
};

const adminUserRecord = {
  id: "admin-1",
  name: "Admin Profile",
  email: "admin@axivontech.in",
  status: "ACTIVE",
  createdAt: new Date("2026-12-01T00:00:00Z"),
  userRoles: [{ role: { name: "ADMIN", rolePermissions: [] } }],
};

const baseProfile = {
  id: "bp_broker_1",
  userId: "usr_broker_1",
  partnerId: "AXP-2026-XYZ",
  referralCode: "AXP-LIPI-01",
  companyName: "Lipi Consultancy",
  designation: "Senior Partner",
  whatsapp: "+919876543210",
  city: "Delhi",
  state: "Delhi",
  country: "India",
  website: "https://partner.example",
  aadhaarNumber: "123456789012",
  aadhaarImageUrl: "vault/aadhaar/bp_broker_1.jpg",
  agreementAcceptedAt: new Date("2026-12-17T12:00:00Z"),
  kycVerifiedAt: null as Date | null,
  createdAt: new Date("2026-12-17T10:00:00Z"),
  updatedAt: new Date("2026-12-17T12:00:00Z"),
  payoutMethods: [
    {
      id: "pm_1",
      brokerProfileId: "bp_broker_1",
      type: "BANK",
      isActive: true,
      accountHolderName: "Lipi Verma",
      bankName: "HDFC Bank",
      accountNumber: "50100123456789",
      ifscCode: "HDFC0001234",
      upiId: null,
    },
  ],
  withdrawalRequests: [],
  leads: [],
  partnerProjects: [
    {
      id: "proj_1",
      projectCode: "PRJ-001",
      projectName: "ERP Portal",
      clientName: "Acme India",
      clientEmail: "client@acme.example",
      requiredService: "Web Platform",
      projectBudget: "INR 2,50,000",
      status: "CONTRACT_SIGNED",
      createdAt: new Date("2026-12-17T11:00:00Z"),
      contract: {
        id: "ctr_1",
        status: "SIGNED",
        updatedAt: new Date("2026-12-17T12:00:00Z"),
        versions: [{ contractName: "Master Services Agreement v1" }],
      },
    },
  ],
  directProjects: [],
  commissions: [
    {
      id: "com_1",
      commissionAmount: 25000,
      commissionRate: 10,
      projectValue: 250000,
      status: "ELIGIBLE",
      createdAt: new Date("2026-12-17T13:00:00Z"),
      partnerProject: { id: "proj_1", projectName: "ERP Portal", projectCode: "PRJ-001" },
    },
  ],
};

function matchesIdentifier(where: any): boolean {
  const clauses = where?.OR || [where];
  return clauses.some(
    (c: any) =>
      c?.id === baseProfile.id ||
      c?.userId === baseProfile.userId ||
      c?.partnerId === baseProfile.partnerId
  );
}

const txHandlers = {
  user: {
    update: async ({ where, data }: any) => {
      assert.equal(where.id, brokerUserRecord.id);
      if (data.status) currentUserStatus = data.status;
      return { ...brokerUserRecord, status: currentUserStatus };
    },
  },
  session: {
    deleteMany: async () => {
      sessionsCleared += 1;
      return { count: 1 };
    },
  },
  refreshToken: {
    deleteMany: async () => {
      refreshTokensCleared += 1;
      return { count: 1 };
    },
  },
  auditLog: {
    create: async ({ data }: any) => {
      const entry = { id: `aud_${auditEntries.length + 1}`, createdAt: new Date(), ...data };
      auditEntries.push(entry);
      return entry;
    },
  },
};

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async ({ where }: any) => {
      if (where?.id === adminUserRecord.id) return adminUserRecord;
      if (where?.id === brokerUserRecord.id) return brokerUserRecord;
      return null;
    },
    update: txHandlers.user.update,
  },
  brokerProfile: {
    findFirst: async ({ where }: any) => {
      if (!matchesIdentifier(where)) return null;
      return {
        ...baseProfile,
        kycStatus: currentKycStatus,
        kycRemarks: currentKycRemarks,
        user: {
          ...brokerUserRecord,
          status: currentUserStatus,
        },
      };
    },
    update: async ({ where, data }: any) => {
      assert.equal(where.id, baseProfile.id);
      if (data.kycStatus !== undefined) currentKycStatus = data.kycStatus;
      if (data.kycRemarks !== undefined) currentKycRemarks = data.kycRemarks;
      if (data.kycVerifiedAt !== undefined) baseProfile.kycVerifiedAt = data.kycVerifiedAt;
      return {
        ...baseProfile,
        kycStatus: currentKycStatus,
        kycRemarks: currentKycRemarks,
      };
    },
  },
  lead: {
    findMany: async () => [
      {
        id: "lead_1",
        leadCode: "LD-101",
        name: "Rohan Mehta",
        email: "rohan@lead.example",
        serviceInterest: "Cloud Migration",
        status: "QUALIFIED",
        createdAt: new Date("2026-12-17T09:00:00Z"),
      },
    ],
  },
  organizationSetting: {
    findUnique: async ({ where }: any) => {
      if (where?.key === "broker_ext:bp_broker_1") {
        return { key: where.key, value: { panNumber: "ABCDE1234F", customCommissionRate: 12 } };
      }
      if (where?.key === "broker_notes:usr_broker_1") {
        return {
          key: where.key,
          value: [{ id: "n1", note: "Verified agency", authorName: "Admin Profile", createdAt: "2026-12-17T10:30:00Z" }],
        };
      }
      return null;
    },
  },
  auditLog: {
    create: txHandlers.auditLog.create,
    findMany: async () => [
      { id: "aud_seed_1", action: "PARTNER_LOGIN_PROVISIONED", resource: "User:usr_broker_1", createdAt: new Date("2026-12-17T10:00:00Z") },
      ...auditEntries,
    ],
  },
  session: txHandlers.session,
  refreshToken: txHandlers.refreshToken,
  entityActivity: {
    create: async ({ data }: any) => ({ id: "act_1", ...data }),
  },
  notification: {
    create: async ({ data }: any) => ({ id: "notif_1", ...data }),
  },
  $transaction: async (opsOrFn: any) => {
    if (typeof opsOrFn === "function") return opsOrFn(txHandlers);
    return Promise.all(opsOrFn);
  },
};

import { app } from "../src/app";

async function startServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Server failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("Admin broker dossier endpoint supports profileId, userId, partnerId and returns complete nested shape", async () => {
  const { server, baseUrl } = await startServer();
  const headers = {
    "Content-Type": "application/json",
    "x-user-id": "admin-1",
    "x-user-role": "ADMIN",
  };

  try {
    for (const identifier of ["bp_broker_1", "usr_broker_1", "AXP-2026-XYZ"]) {
      const res = await fetch(`${baseUrl}/api/v1/admin/brokers/${identifier}`, { headers });
      assert.equal(res.status, 200, `Expected 200 for identifier ${identifier}`);
      const json: any = await res.json();
      assert.equal(json.success, true);

      // Flat fields expected by AdminBrokerKycCard
      assert.equal(json.data.id, "bp_broker_1");
      assert.equal(json.data.kycStatus, "SUBMITTED");
      assert.equal(json.data.hasAadhaar, true);
      assert.equal(json.data.payoutMethods.length, 1);

      // Nested dossier fields expected by /admin/crm/brokers/[id]
      assert.equal(json.data.user.id, "usr_broker_1");
      assert.equal(json.data.user.status, "ACTIVE");
      assert.equal(json.data.profile.partnerId, "AXP-2026-XYZ");
      assert.equal(json.data.kyc.status, "SUBMITTED");
      assert.equal(json.data.kyc.panNumber, "ABCDE1234F");
      assert.equal(json.data.kyc.payoutMethod, "BANK_TRANSFER");
      assert.equal(json.data.kyc.payoutDetails.bankName, "HDFC Bank");
      assert.equal(json.data.stats.totalEarned, 25000);
      assert.equal(json.data.stats.eligibleCommission, 25000);
      assert.equal(json.data.stats.totalLeads, 1);
      assert.equal(json.data.stats.totalProjects, 1);
      assert.equal(json.data.stats.totalContracts, 1);
      assert.equal(json.data.contracts[0].title, "Master Services Agreement v1");
      assert.equal(json.data.internalNotes.length, 1);
      assert.equal(json.data.commissionConfig.customRate, 12);
      assert.ok(json.data.auditLogs.length >= 1);
    }

    // Verify KYC via PATCH (canonical) and POST (backwards-compat)
    const patchKycRes = await fetch(`${baseUrl}/api/v1/admin/brokers/bp_broker_1/kyc`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ action: "VERIFY", remarks: "PAN verified" }),
    });
    assert.equal(patchKycRes.status, 200);
    assert.equal(currentKycStatus, "VERIFIED");

    const postKycRes = await fetch(`${baseUrl}/api/v1/admin/brokers/usr_broker_1/kyc`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "reject", reason: "Re-upload blurred image" }),
    });
    assert.equal(postKycRes.status, 200);
    assert.equal(currentKycStatus, "REJECTED");
    assert.equal(currentKycRemarks, "Re-upload blurred image");

    // Verify suspend & reactivate actions
    const suspendRes = await fetch(`${baseUrl}/api/v1/admin/brokers/bp_broker_1/actions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "suspend", reason: "Audit hold" }),
    });
    assert.equal(suspendRes.status, 200);
    assert.equal(currentUserStatus, "SUSPENDED");
    assert.ok(sessionsCleared >= 1);
    assert.ok(refreshTokensCleared >= 1);

    const reactivateRes = await fetch(`${baseUrl}/api/v1/admin/brokers/usr_broker_1/actions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "reactivate", reason: "Hold lifted" }),
    });
    assert.equal(reactivateRes.status, 200);
    assert.equal(currentUserStatus, "ACTIVE");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
