import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "test_session_secret_for_partner_onboarding_123456";

const envSnapshot = { ...process.env };
const storedUsers = new Map<string, any>();
const storedProfiles = new Map<string, any>();
const auditLogs: any[] = [];
const emailLogs: any[] = [];
const sessions: any[] = [];
let applicationRecord: any;

function getPartnerRelations(user: any) {
  return {
    ...user,
    brokerProfile: storedProfiles.get(user.id) || null,
    userRoles: user.userRoles || [{ role: { name: "BUSINESS_PARTNER", rolePermissions: [] } }],
  };
}

function resetFixtures() {
  storedUsers.clear();
  storedProfiles.clear();
  auditLogs.length = 0;
  emailLogs.length = 0;
  sessions.length = 0;

  applicationRecord = {
    id: "app_db_1",
    applicationId: "AXV-BPA-2026-001",
    fullName: "Neha Sharma",
    email: "neha@partner.example",
    phone: "+919876543210",
    occupation: "Business Development Partner",
    city: "Ahmedabad",
    state: "Gujarat",
    country: "India",
    status: "SUBMITTED",
    onboardingMethod: null,
    loginCreatedAt: null,
    lastOnboardingEmailSentAt: null,
    onboardingEmailCount: 0,
    provisionedUserId: null,
    createdAt: new Date("2026-12-17T10:00:00Z"),
    updatedAt: new Date("2026-12-17T10:00:00Z"),
    statusHistory: [],
    meetings: [],
  };

  const adminUser = {
    id: "admin-1",
    email: "admin@axivontech.in",
    name: "Admin User",
    status: "ACTIVE",
    passwordHash: "hash",
    mustChangePassword: false,
    userRoles: [{ role: { name: "ADMIN", rolePermissions: [] } }],
  };
  storedUsers.set(adminUser.id, adminUser);
  storedUsers.set(`email:${adminUser.email}`, adminUser);
}

function findUser(where: any) {
  if (!where) return null;
  if (where.id) {
    const found = storedUsers.get(where.id);
    return found ? getPartnerRelations(found) : null;
  }
  if (where.email) {
    const norm = String(where.email).trim().toLowerCase();
    for (const u of storedUsers.values()) {
      if (u.email?.toLowerCase() === norm) return getPartnerRelations(u);
    }
  }
  return null;
}

const txMock = {
  $queryRaw: async () => [{ id: applicationRecord.id }],
  auditLog: {
    findFirst: async ({ where }: any) => {
      return (
        auditLogs.find(
          (l) =>
            l.action === where?.action &&
            (!where?.details?.equals || l.details?.applicationId === where.details.equals)
        ) || null
      );
    },
    create: async ({ data }: any) => {
      const entry = { id: `aud_${auditLogs.length + 1}`, createdAt: new Date(), ...data };
      auditLogs.push(entry);
      return entry;
    },
  },
  role: {
    upsert: async ({ where }: any) => ({ id: "role_bp", name: where.name }),
  },
  userRole: {
    upsert: async () => ({ id: "ur_1" }),
  },
  user: {
    create: async ({ data }: any) => {
      const user = {
        id: `usr_${storedUsers.size + 1}`,
        createdAt: new Date(),
        lastLoginAt: null,
        userRoles: [{ role: { name: "BUSINESS_PARTNER", rolePermissions: [] } }],
        ...data,
      };
      storedUsers.set(user.id, user);
      storedUsers.set(`email:${user.email.toLowerCase()}`, user);
      return user;
    },
    findFirst: async ({ where }: any) => {
      for (const u of storedUsers.values()) {
        if (where?.status && u.status !== where.status) continue;
        if (!u.activationToken) continue;
        const orList = where?.OR || [];
        for (const cond of orList) {
          if (cond.activationToken?.startsWith && u.activationToken.startsWith(cond.activationToken.startsWith)) {
            return getPartnerRelations(u);
          }
          if (typeof cond.activationToken === "string" && u.activationToken === cond.activationToken) {
            return getPartnerRelations(u);
          }
        }
      }
      return null;
    },
    update: async ({ where, data }: any) => {
      const u = findUser(where);
      if (!u) throw new Error("User not found");
      const raw = storedUsers.get(u.id);
      Object.assign(raw, data);
      return raw;
    },
    updateMany: async ({ where, data }: any) => {
      const u = storedUsers.get(where.id);
      if (!u || (where.status && u.status !== where.status) || u.activationToken !== where.activationToken) {
        return { count: 0 };
      }
      Object.assign(u, data);
      return { count: 1 };
    },
  },
  brokerProfile: {
    create: async ({ data }: any) => {
      const bp = { id: `bp_${storedProfiles.size + 1}`, passwordChangedAt: null, ...data };
      storedProfiles.set(data.userId, bp);
      return bp;
    },
    update: async ({ where, data }: any) => {
      for (const bp of storedProfiles.values()) {
        if (bp.id === where.id || bp.userId === where.userId) {
          Object.assign(bp, data);
          return bp;
        }
      }
      throw new Error("BrokerProfile not found");
    },
    upsert: async ({ where, update }: any) => {
      const bp = storedProfiles.get(where.userId);
      if (bp && update) Object.assign(bp, update);
      return bp;
    },
  },
  session: {
    create: async ({ data }: any) => {
      const row = { id: `sess_${sessions.length + 1}`, ...data };
      sessions.push(row);
      return row;
    },
    deleteMany: async () => ({ count: 0 }),
  },
  refreshToken: {
    deleteMany: async () => ({ count: 0 }),
  },
  businessPartnerApplication: {
    findUnique: async ({ where }: any) =>
      where?.id === applicationRecord.id ? { ...applicationRecord } : null,
    update: async ({ data }: any) => {
      Object.assign(applicationRecord, data);
      return { ...applicationRecord };
    },
  },
  applicationStatusHistory: { create: async () => ({ id: "hist_1" }) },
};

(globalThis as any).prismaGlobal = {
  businessPartnerApplication: {
    findFirst: async ({ where }: any) =>
      where?.OR?.some((c: any) => c.id === applicationRecord.id || c.applicationId === applicationRecord.applicationId)
        ? { ...applicationRecord }
        : null,
    findUnique: async ({ where }: any) =>
      where?.id === applicationRecord.id ? { ...applicationRecord } : null,
    findMany: async () => [{ ...applicationRecord }],
    update: async ({ data }: any) => {
      Object.assign(applicationRecord, data);
      return { ...applicationRecord };
    },
  },
  user: {
    findUnique: async ({ where }: any) => findUser(where),
    findMany: async ({ where }: any) => {
      const results: any[] = [];
      const seen = new Set<string>();
      for (const u of storedUsers.values()) {
        if (seen.has(u.id)) continue;
        seen.add(u.id);
        const orList = where?.OR || [];
        const matched =
          orList.length === 0 ||
          orList.some((clause: any) => {
            if (clause.id?.in) return clause.id.in.includes(u.id);
            if (clause.email?.in) return clause.email.in.map((e: string) => e.toLowerCase()).includes(u.email.toLowerCase());
            return false;
          });
        if (matched) results.push(getPartnerRelations(u));
      }
      return results;
    },
    update: async ({ where, data }: any) => txMock.user.update({ where, data }),
  },
  brokerProfile: txMock.brokerProfile,
  session: txMock.session,
  refreshToken: txMock.refreshToken,
  auditLog: {
    findFirst: txMock.auditLog.findFirst,
    findMany: async ({ where }: any) =>
      auditLogs.filter((l) => !where?.action || l.action === where.action),
    create: txMock.auditLog.create,
  },
  emailLog: {
    findFirst: async () => null,
    create: async ({ data }: any) => {
      emailLogs.push(data);
      return { id: `eml_${emailLogs.length}`, ...data };
    },
  },
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(txMock),
};

import { app } from "../src/app";

async function startServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Bind failed");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function extractActivationTokenFromEmail(body: { html?: string; text?: string }): string {
  const content = `${body.html || ""}\n${body.text || ""}`;
  const match = content.match(/\/business-partner\/activate\?token=([a-f0-9]+)/i);
  assert.ok(match && match[1], "Email body must include partner activation token URL");
  return match[1];
}

function extractTempPasswordFromEmail(body: { html?: string; text?: string }): string {
  const match = String(body.text || "").match(/Temporary Password:\s*([^\s(]+)/);
  assert.ok(match && match[1], "Plaintext reminder email must include Temporary Password");
  return match[1];
}

test("Create Once, Resend Same Mode workflow across ACTIVATION_LINK, MANUAL_PASSWORD, and GENERATED_PASSWORD", async (t) => {
  const originalFetch = globalThis.fetch;
  const resendCalls: Array<{ url: string; headers: Headers; body: any }> = [];
  let resendStatus = 200;

  t.after(() => {
    process.env = { ...envSnapshot };
    globalThis.fetch = originalFetch;
  });

  process.env.RESEND_API_KEY = "re_test_partner_key_12345";
  process.env.EMAIL_PROVIDER = "resend";
  process.env.EMAIL_MODE = "production";
  delete process.env.EMAIL_TEST_MODE;
  process.env.FRONTEND_URL = "https://axivontech.in";

  const adminHeaders = {
    "Content-Type": "application/json",
    "x-user-id": "admin-1",
    "x-user-role": "ADMIN",
  };

  const { server, baseUrl } = await startServer();
  try {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://api.resend.com/emails") {
        resendCalls.push({
          url,
          headers: new Headers(init?.headers),
          body: JSON.parse(String(init?.body || "{}")),
        });
        if (resendStatus >= 400) {
          return Response.json({ message: "Resend domain suspended" }, { status: resendStatus });
        }
        return Response.json({ id: `re_msg_${resendCalls.length}` }, { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    // ─── 1. ACTIVATION_LINK: Create once -> Block duplicate -> Resend same mode -> Complete activation -> Lock reminders ───
    resetFixtures();
    const actRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/create-account`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          email: "neha@partner.example",
          mode: "ACTIVATION_LINK",
          partnerType: "Business Development Partner",
        }),
      }
    );
    assert.equal(actRes.status, 200);
    const actJson: any = await actRes.json();
    assert.equal(actJson.data.emailSent, true);
    assert.equal(actJson.data.emailProvider, "resend");
    assert.equal(actJson.data.onboardingMethod, "ACTIVATION_LINK");
    assert.equal(actJson.data.onboardingEmailCount, 1);
    assert.equal(actJson.data.activationLink, undefined, "Raw activationLink must never be exposed in API response");

    const rawToken1 = extractActivationTokenFromEmail(resendCalls.at(-1)!.body);
    const createdPartner = findUser({ email: "neha@partner.example" })!;
    assert.ok(createdPartner.activationToken.startsWith("partner_act:"));
    assert.ok(!createdPartner.activationToken.includes(rawToken1), "DB must only store hashed activation token");
    assert.ok(!JSON.stringify(emailLogs).includes(rawToken1), "EmailLog must never store raw activation token");

    // Duplicate create-account is strictly blocked
    const dupActRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partner/applications/${applicationRecord.id}/create-account`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          email: "neha@partner.example",
          mode: "MANUAL_PASSWORD",
          password: "AnotherStrongPassword!22",
        }),
      }
    );
    assert.equal(dupActRes.status, 409);

    // Enriched applications list & detail report Login Created + Pending
    const listRes = await originalFetch(`${baseUrl}/api/v1/admin/business-partners/applications`, { headers: adminHeaders });
    assert.equal(listRes.status, 200);
    const listJson: any = await listRes.json();
    assert.equal(listJson.applications[0].loginCreated, true);
    assert.equal(listJson.applications[0].onboardingMethod, "ACTIVATION_LINK");
    assert.equal(listJson.applications[0].onboardingCompleted, false);
    assert.equal(listJson.applications[0].canResendOnboarding, true);
    assert.equal(listJson.applications[0].accountStatus, "CREATION_PENDING");

    // Resend reminder dispatches fresh single-use ACTIVATION_LINK email (never returning raw token)
    const resendActRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/resend-onboarding`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(resendActRes.status, 200);
    const resendActJson: any = await resendActRes.json();
    assert.equal(resendActJson.emailSent, true);
    assert.equal(resendActJson.onboardingMethod, "ACTIVATION_LINK");
    assert.equal(resendActJson.onboardingEmailCount, 2);
    assert.equal(resendActJson.activationLink, undefined);

    const reminderMail1 = resendCalls.at(-1)!;
    assert.equal(reminderMail1.headers.get("User-Agent"), "axivon-worker/1.0");
    assert.ok(reminderMail1.body.html.includes("Activate Account"));
    assert.ok(reminderMail1.body.html.includes("expires in 48 hours"));
    assert.ok(!/Repura|Vaishali|844121/i.test(reminderMail1.body.html + reminderMail1.body.text));

    const rawToken2 = extractActivationTokenFromEmail(reminderMail1.body);
    assert.notEqual(rawToken2, rawToken1);
    assert.ok(!JSON.stringify(emailLogs).includes(rawToken2), "EmailLog must not leak resent activation token");

    // Old token1 was invalidated; new token2 activates cleanly
    const staleActivateRes = await originalFetch(`${baseUrl}/api/v1/public/business-partner/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawToken1, password: "StrongPassword#2026" }),
    });
    assert.equal(staleActivateRes.status, 400);

    const activateRes = await originalFetch(`${baseUrl}/api/v1/public/business-partner/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawToken2, password: "StrongPassword#2026" }),
    });
    assert.equal(activateRes.status, 200);

    // Reusing token2 fails (single-use)
    const reuseRes = await originalFetch(`${baseUrl}/api/v1/public/business-partner/activate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: rawToken2, password: "StrongPassword#2026" }),
    });
    assert.equal(reuseRes.status, 400);

    // Once activated, application reports Onboarding Complete and blocks further reminders
    const detailAfterAct = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}`,
      { headers: adminHeaders }
    );
    const detailAfterActJson: any = await detailAfterAct.json();
    assert.equal(detailAfterActJson.onboardingCompleted, true);
    assert.equal(detailAfterActJson.canResendOnboarding, false);
    assert.equal(detailAfterActJson.accountStatus, "ACTIVE");

    const blockedAfterAct = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/resend-onboarding`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(blockedAfterAct.status, 409);

    // ─── 2. MANUAL_PASSWORD: Create once -> Resend rotates temp password & logs cleanly -> Login disables reminders ───
    resetFixtures();
    const manualPass = "ManualTempPass#2026";
    const manCreateRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/create-account`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          email: "neha@partner.example",
          mode: "MANUAL_PASSWORD",
          password: manualPass,
          partnerType: "Regional Agency Partner",
        }),
      }
    );
    assert.equal(manCreateRes.status, 200);
    const manCreateJson: any = await manCreateRes.json();
    assert.equal(manCreateJson.data.onboardingMethod, "MANUAL_PASSWORD");
    assert.equal(manCreateJson.data.emailSent, true);
    assert.ok(!JSON.stringify(manCreateJson).includes(manualPass), "API response must never leak password");
    assert.ok(!JSON.stringify(emailLogs).includes(manualPass), "EmailLog must never leak password");

    // Duplicate create rejected
    const dupManRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/create-account`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({ email: "neha@partner.example", mode: "ACTIVATION_LINK" }),
      }
    );
    assert.equal(dupManRes.status, 409);

    // Mode-matched resend reminder rotates temp password safely & dispatches same mode
    const manResendRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/resend-onboarding`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(manResendRes.status, 200);
    const manResendJson: any = await manResendRes.json();
    assert.equal(manResendJson.onboardingMethod, "MANUAL_PASSWORD");
    assert.equal(manResendJson.onboardingEmailCount, 2);

    const manReminderMail = resendCalls.at(-1)!;
    assert.ok(manReminderMail.body.html.includes("Open Broker Portal"));
    assert.ok(manReminderMail.body.html.includes("neha@partner.example"));
    const rotatedPass = extractTempPasswordFromEmail(manReminderMail.body);
    assert.notEqual(rotatedPass, manualPass);
    assert.ok(!JSON.stringify(manResendJson).includes(rotatedPass), "API response must not return rotated password");
    assert.ok(!JSON.stringify(emailLogs).includes(rotatedPass), "EmailLog must never store rotated plaintext password");

    // Partner completes first login using rotated temp password -> disables future reminders
    const loginRes = await originalFetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "neha@partner.example", password: rotatedPass }),
    });
    assert.equal(loginRes.status, 200);

    const afterLoginDetail = await (
      await originalFetch(`${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}`, {
        headers: adminHeaders,
      })
    ).json();
    assert.equal(afterLoginDetail.hasLoggedIn, true);
    assert.equal(afterLoginDetail.onboardingCompleted, true);
    assert.equal(afterLoginDetail.canResendOnboarding, false);

    const blockedAfterLogin = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/resend-onboarding`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(blockedAfterLogin.status, 409);

    // ─── 3. GENERATED_PASSWORD + Resend error surfacing & recovery ───
    resetFixtures();
    resendStatus = 403;
    const genFailRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partner/applications/${applicationRecord.id}/create-account`,
      {
        method: "POST",
        headers: adminHeaders,
        body: JSON.stringify({
          email: "neha@partner.example",
          mode: "DIRECT_PASSWORD",
          password: "TempPartnerPass#2026",
          partnerType: "Regional Agency Partner",
        }),
      }
    );
    assert.equal(genFailRes.status, 200);
    const genFailJson: any = await genFailRes.json();
    assert.equal(genFailJson.data.emailSent, false);
    assert.equal(genFailJson.data.onboardingMethod, "GENERATED_PASSWORD");
    assert.equal(genFailJson.data.onboardingEmailCount, 0);
    assert.ok(genFailJson.data.emailError.includes("403"));
    assert.ok(genFailJson.data.emailError.includes("Resend domain suspended"));

    // Failed resend surfaces 502 with exact error and keeps count unchanged
    const resendFailRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/resend-onboarding`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(resendFailRes.status, 502);
    const resendFailJson: any = await resendFailRes.json();
    assert.ok((resendFailJson.error || resendFailJson.message).includes("Resend domain suspended"));

    // Recover Resend and verify reminder completes in GENERATED_PASSWORD mode
    resendStatus = 200;
    const resendOkRes = await originalFetch(
      `${baseUrl}/api/v1/admin/business-partners/applications/${applicationRecord.id}/resend-onboarding`,
      { method: "POST", headers: adminHeaders }
    );
    assert.equal(resendOkRes.status, 200);
    const resendOkJson: any = await resendOkRes.json();
    assert.equal(resendOkJson.emailSent, true);
    assert.equal(resendOkJson.onboardingMethod, "GENERATED_PASSWORD");
    assert.equal(resendOkJson.onboardingEmailCount, 1);
    const recoveredMail = resendCalls.at(-1)!;
    assert.ok(recoveredMail.body.html.includes("Generated Password"));
    assert.ok(recoveredMail.body.html.includes("Open Broker Portal"));
    const genRotatedPass = extractTempPasswordFromEmail(recoveredMail.body);
    assert.ok(!JSON.stringify(resendOkJson).includes(genRotatedPass));
    assert.ok(!JSON.stringify(emailLogs).includes(genRotatedPass));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
