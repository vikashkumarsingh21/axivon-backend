import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

test("Rendered templates have zero street address, zero blue gloss, and fixed formatting", () => {
  const { renderEmailTemplate } = require("../src/lib/email/templates") as typeof import("../src/lib/email/templates");

  const cases: Array<[string, Record<string, any>]> = [
    ["DEPARTMENT_MANAGER_INVITATION", { name: "Riya", email: "riya@axivontech.in", departmentName: "Engineering", temporaryPassword: "TmpPass!123" }],
    ["PROPOSAL_SENT", { clientName: "Ankit", title: "Cloud ERP", proposalNumber: "PROP-0042", amount: "1,50,000" }],
    ["LEAD_STATUS_UPDATED", { name: "Sales Lead", leadCode: "LD-001", statusLabel: "QUALIFIED", link: "/admin/crm/leads/1" }],
    ["CAREER_APPLICATION_STATUS_UPDATED", { fullName: "Kiran", position: "Full Stack Engineer", status: "INTERVIEW", applicationId: "APP-101" }],
    ["CERTIFICATE_ISSUED", { employeeName: "Dev", title: "Internship Completion Certificate", certificateCode: "CERT-123", category: "INTERNSHIP" }],
    ["PAYMENT_REMINDER", { clientName: "Ankit", projectTitle: "Cloud ERP", amount: "50,000", currency: "INR", paymentLink: "https://rzp.io/i/sample123" }],
    ["BROKER_KYC_STATUS", { name: "Meera", partnerId: "BP-11", status: "VERIFIED" }],
    ["BROKER_WITHDRAWAL_STATUS", { name: "Meera", status: "COMPLETED", referenceCode: "WD-99", amount: "INR 12,000", transactionRef: "UTR7788" }],
    ["COMMISSION_PAYOUT_STATUS", { name: "Meera", status: "PAID", amount: "₹12,000", payoutReference: "UTR7788" }],
    ["PARTNER_CONTRACT_UPDATE", { name: "Meera", projectCode: "PRJ-09", title: "Contract Verified", message: "Verified." }],
    ["PASSWORD_RESET", { name: "User", resetLink: "https://axivontech.in/reset-password?token=abc", expiresIn: "30 minutes" }],
    ["GENERAL_NOTIFICATION", { title: "System Update", message: "Maintenance finished.", link: "/login" }],
  ];

  for (const [key, vars] of cases) {
    const rendered = renderEmailTemplate(key, vars);
    assert.ok(rendered.subject.length > 0, `${key} missing subject`);
    assert.ok(!/Repura|Vaishali|844121|Main Highway|Registered Address/i.test(rendered.html + rendered.text), `${key} leaked street address`);
    assert.ok(!/#3b82f6|backdrop-filter/i.test(rendered.html), `${key} contains forbidden blue/glass styles`);
    if (key === "CERTIFICATE_ISSUED") {
      assert.ok(!rendered.html.includes("**"), "CERTIFICATE_ISSUED still contains raw markdown bold");
      assert.ok(rendered.html.includes("<strong>Internship Completion Certificate</strong>"));
    }
    if (key === "PAYMENT_REMINDER") {
      assert.ok(rendered.html.includes("Pay Now via Razorpay"));
      assert.ok(rendered.html.includes("https://rzp.io/i/sample123"));
    }
    if (key === "PASSWORD_RESET") {
      assert.ok(rendered.html.includes("30 minutes"), "PASSWORD_RESET should honor expiresIn");
    }
  }
});

test("Every newly repaired backend email flow dispatches via Resend HTTP transport", async (t) => {
  const envSnapshot = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalPrisma = (globalThis as any).prismaGlobal;

  const resendRequests: Array<{ url: string; init: RequestInit | undefined; body: any }> = [];
  const emailLogs: any[] = [];
  const notifications: any[] = [];

  const users = new Map<string, any>([
    ["admin-1", { id: "admin-1", name: "Admin", email: "admin@axivontech.in", status: "ACTIVE", department: "Executive", userRoles: [{ role: { name: "ADMIN", rolePermissions: [] } }] }],
    ["emp-1", { id: "emp-1", name: "Rohan Verma", email: "rohan@axivontech.in", status: "ACTIVE", department: "Engineering", userRoles: [{ role: { name: "EMPLOYEE", rolePermissions: [] } }] }],
    ["mgr-1", { id: "mgr-1", name: "Neha Manager", email: "mgr@axivontech.in", status: "ACTIVE", department: "Engineering", userRoles: [{ role: { name: "DEPARTMENT_MANAGER", rolePermissions: [] } }] }],
    ["broker-user-1", { id: "broker-user-1", name: "Asha Partner", email: "asha@partner.example", status: "ACTIVE", department: null, userRoles: [{ role: { name: "BUSINESS_PARTNER", rolePermissions: [] } }] }],
  ]);

  let verifyAppRecord: any = {
    id: "bpa_1",
    applicationId: "BPA-2026-XYZ",
    verificationToken: "verify_tok_1234567890",
    emailVerifiedAt: null,
  };

  let createdManagerCount = 0;

  (globalThis as any).prismaGlobal = {
    $transaction: async (arg: any) => (typeof arg === "function" ? arg((globalThis as any).prismaGlobal) : Promise.all(arg)),
    $queryRaw: async () => [{ acquired: true }],
    organization: { findFirst: async () => ({ id: "org-1" }) },
    role: {
      findUnique: async ({ where }: any) => ({ id: `role-${where.name}`, name: where.name }),
      findFirst: async () => ({ id: "role-DEPARTMENT_MANAGER", name: "DEPARTMENT_MANAGER" }),
      create: async ({ data }: any) => ({ id: `role-${data.name}`, name: data.name }),
    },
    userRole: {
      create: async () => ({ id: "ur-1" }),
      upsert: async () => ({ id: "ur-1" }),
    },
    department: {
      findUnique: async () => ({ id: "dept-1", name: "Engineering", code: "ENG", managerId: "mgr-1" }),
      findFirst: async () => ({ id: "dept-1", name: "Engineering", code: "ENG", managerId: "mgr-1", managers: [{ userId: "mgr-1" }] }),
      update: async ({ data }: any) => ({ id: "dept-1", name: "Engineering", code: "ENG", ...data }),
    },
    user: {
      findUnique: async ({ where }: any) => {
        if (where.id) return users.get(where.id) || null;
        if (where.email) {
          for (const u of users.values()) if (u.email === where.email) return u;
        }
        return null;
      },
      findMany: async ({ where }: any) => {
        if (where?.id?.in) return where.id.in.map((id: string) => users.get(id)).filter(Boolean);
        return [users.get("admin-1")];
      },
      create: async ({ data }: any) => {
        createdManagerCount += 1;
        const created = { id: `new-mgr-${createdManagerCount}`, ...data, createdAt: new Date() };
        users.set(created.id, created);
        return created;
      },
      update: async ({ where, data }: any) => {
        const u = users.get(where.id) || { id: where.id };
        Object.assign(u, data);
        return u;
      },
    },
    session: { deleteMany: async () => ({ count: 0 }) },
    refreshToken: { deleteMany: async () => ({ count: 0 }) },
    auditLog: { create: async () => ({ id: "aud-1" }) },
    activity: { create: async () => ({ id: "act-1" }) },
    notification: { create: async ({ data }: any) => { notifications.push(data); return data; } },
    backgroundJob: { create: async () => ({}), count: async () => 0 },
    emailLog: {
      findFirst: async () => null,
      count: async ({ where }: any) => (where?.status === "SENT" ? 1 : 1),
      findMany: async () => [
        {
          id: "log-safe",
          toEmail: "bad@example.com",
          templateKey: "WELCOME_EMAIL",
          status: "FAILED",
          error: "HTTP 403: Domain restricted Bearer re_super_secret_token_999",
          metadata: { provider: "resend", isTestMode: false },
          sentAt: new Date(),
        },
        ...emailLogs,
      ],
      create: async ({ data }: any) => {
        const row = { id: `eml-${emailLogs.length + 1}`, sentAt: new Date(), ...data };
        emailLogs.push(row);
        return row;
      },
    },
    careerApplication: {
      findUnique: async () => ({ id: "car-1", status: "NEW", fullName: "Kavita Nair", email: "kavita@candidate.example", jobTitle: "Backend Engineer" }),
      update: async ({ data }: any) => ({ id: "car-1", fullName: "Kavita Nair", email: "kavita@candidate.example", jobTitle: "Backend Engineer", ...data }),
    },
    employeeCertificate: {
      create: async ({ data }: any) => ({ id: "cert-1", category: "INTERNSHIP", description: "Completed all sprints", ...data }),
    },
    leaveRequest: {
      create: async ({ data }: any) => ({ id: "leave-1", ...data }),
      update: async ({ data }: any) => ({
        id: "leave-1",
        leaveType: "CASUAL",
        startDate: new Date("2026-12-20"),
        endDate: new Date("2026-12-21"),
        user: { name: "Rohan Verma", email: "rohan@axivontech.in" },
        ...data,
      }),
    },
    lead: {
      findUnique: async () => ({ id: "lead-1", name: "Arjun Client", email: "arjun@client.example", leadCode: "LD-0077", serviceInterest: "Web Portal" }),
      update: async ({ data }: any) => ({ id: "lead-1", ...data }),
    },
    leadActivity: { create: async () => ({ id: "la-1" }) },
    proposal: {
      findUnique: async () => ({
        id: "prop-1",
        proposalNumber: "PROP-0077",
        title: "AI Portal Build",
        amount: 120000,
        opportunityId: "opp-1",
        validUntil: new Date("2026-12-30"),
        opportunity: { lead: { name: "Arjun Client", email: "arjun@client.example" }, client: null },
      }),
      update: async ({ data }: any) => ({
        id: "prop-1",
        proposalNumber: "PROP-0077",
        title: "AI Portal Build",
        amount: 120000,
        opportunityId: "opp-1",
        validUntil: new Date("2026-12-30"),
        ...data,
      }),
    },
    client: {
      findUnique: async () => ({ id: "cli-1", fullName: "Arjun Client", email: "arjun@client.example", phone: "+919999999999", companyName: "Acme" }),
    },
    project: {
      findUnique: async () => ({
        id: "prj-1",
        clientId: "cli-1",
        title: "Acme Web Platform",
        client: { fullName: "Arjun Client", email: "arjun@client.example", phone: "+919999999999", companyName: "Acme" },
      }),
    },
    paymentRequest: {
      create: async ({ data }: any) => ({ id: "pr-1", token: "tok_pay_123456", ...data }),
      update: async ({ data }: any) => ({ id: "pr-1", token: "tok_pay_123456", label: "Milestone 1", amount: 50000, currency: "INR", expiresAt: new Date("2026-12-30"), ...data }),
      findUnique: async () => ({
        id: "pr-1",
        token: "tok_pay_123456",
        label: "Milestone 1",
        amount: 50000,
        currency: "INR",
        status: "PENDING",
        expiresAt: new Date("2026-12-30"),
        gatewayLinkUrl: "https://rzp.io/i/mocklink",
        projectId: "prj-1",
        project: { clientId: "cli-1", title: "Acme Web Platform", client: { fullName: "Arjun Client", email: "arjun@client.example" } },
        partnerProject: null,
      }),
    },
    brokerProfile: {
      findUnique: async () => ({
        id: "bp-1",
        partnerId: "BP-777",
        referralCode: "AXV-777",
        designation: "Partner",
        userId: "broker-user-1",
        user: { id: "broker-user-1", name: "Asha Partner", email: "asha@partner.example", status: "ACTIVE" },
      }),
      findFirst: async () => ({
        id: "bp-1",
        partnerId: "BP-777",
        referralCode: "AXV-777",
        designation: "Partner",
        user: {
          id: "broker-user-1",
          name: "Asha Partner",
          email: "asha@partner.example",
          status: "ACTIVE",
          userRoles: [{ role: { name: "BUSINESS_PARTNER" } }],
        },
      }),
      update: async ({ data }: any) => ({ id: "bp-1", ...data }),
    },
    brokerWithdrawalRequest: {
      findUnique: async () => ({ id: "wd-1", referenceCode: "WD-2026-1", amount: 15000, brokerProfileId: "bp-1" }),
      update: async ({ data }: any) => ({
        id: "wd-1",
        referenceCode: "WD-2026-1",
        amount: 15000,
        brokerProfileId: "bp-1",
        ...data,
        brokerProfile: { userId: "broker-user-1", user: { email: "asha@partner.example", name: "Asha Partner" } },
      }),
    },
    businessPartnerApplication: {
      findFirst: async ({ where }: any) => (verifyAppRecord.verificationToken === where?.verificationToken ? verifyAppRecord : null),
      update: async ({ data }: any) => Object.assign(verifyAppRecord, data),
    },
  };

  process.env.RESEND_API_KEY = "  re_test_live_format_key_123  ";
  process.env.EMAIL_PROVIDER = "resend";
  process.env.EMAIL_MODE = "production";
  delete process.env.EMAIL_TEST_MODE;
  process.env.EMAIL_FROM = "info@axivontech.in";
  process.env.EMAIL_INTERNAL_NOTIFICATION_TO = "ops@axivontech.in";
  process.env.FRONTEND_URL = "https://axivontech.in";
  delete process.env.RAZORPAY_KEY_ID;
  delete process.env.RAZORPAY_KEY_SECRET;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://api.resend.com/emails") {
      resendRequests.push({ url, init, body: JSON.parse(String(init?.body || "{}")) });
      return Response.json({ id: `msg_${resendRequests.length}` }, { status: 200 });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  const { app } = await import("../src/app");
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  t.after(() => {
    server.close();
    process.env = envSnapshot;
    globalThis.fetch = originalFetch;
    (globalThis as any).prismaGlobal = originalPrisma;
  });

  const adminHeaders = { "Content-Type": "application/json", "x-user-id": "admin-1", "x-user-role": "ADMIN" };
  const empHeaders = { "Content-Type": "application/json", "x-user-id": "emp-1", "x-user-role": "EMPLOYEE" };

  // 1. Admin Email Settings surfaces safe HTTP error detail (no blind masking) + redacts Bearer secret
  const settingsRes = await originalFetch(`${baseUrl}/api/v1/admin/email/settings`, { headers: adminHeaders });
  assert.equal(settingsRes.status, 200);
  const settingsJson: any = await settingsRes.json();
  assert.match(settingsJson.recentLogs[0].error, /HTTP 403:/);
  assert.ok(!settingsJson.recentLogs[0].error.includes("re_super_secret_token_999"));

  // 2. Department Manager Provisioning sends DEPARTMENT_MANAGER_INVITATION
  const deptRes = await originalFetch(`${baseUrl}/api/v1/admin/departments/dept-1/manager`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ name: "Priya Lead", email: "priya.lead@axivontech.in", password: "StrongMgr!Password9" }),
  });
  assert.equal(deptRes.status, 200);
  const deptJson: any = await deptRes.json();
  assert.equal(deptJson.emailSent, true);

  // 3. Career Application status update emails candidate without leaking internal notes
  const careerRes = await originalFetch(`${baseUrl}/api/v1/admin/careers/applications/car-1`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ status: "INTERVIEW", adminNotes: "TOP_SECRET_INTERNAL_NOTE", rating: 5 }),
  });
  assert.equal(careerRes.status, 200);
  const careerJson: any = await careerRes.json();
  assert.equal(careerJson.emailSent, true);

  // 4. Admin Certificate Issuance emails CERTIFICATE_ISSUED
  const certRes = await originalFetch(`${baseUrl}/api/v1/admin/certificates`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ userId: "emp-1", title: "Cloud Architecture Award" }),
  });
  assert.equal(certRes.status, 201);
  assert.equal((await certRes.json() as any).emailSent, true);

  // 5. Leave submission + admin approve + reject
  const leaveSubmitRes = await originalFetch(`${baseUrl}/api/v1/employee/leave`, {
    method: "POST",
    headers: empHeaders,
    body: JSON.stringify({ leaveType: "CASUAL", startDate: "2026-12-20", endDate: "2026-12-21", reason: "Family event" }),
  });
  assert.equal(leaveSubmitRes.status, 201);

  const leaveApproveRes = await originalFetch(`${baseUrl}/api/v1/admin/leaves/leave-1/approve`, {
    method: "POST",
    headers: adminHeaders,
  });
  assert.equal(leaveApproveRes.status, 200);

  // 6. CRM lead assign + proposal send
  const assignRes = await originalFetch(`${baseUrl}/api/v1/crm/leads/lead-1/assign`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ targetUserId: "emp-1" }),
  });
  assert.equal(assignRes.status, 200);

  const proposalRes = await originalFetch(`${baseUrl}/api/v1/crm/proposals/prop-1/send`, {
    method: "POST",
    headers: adminHeaders,
  });
  assert.equal(proposalRes.status, 200);
  assert.equal((await proposalRes.json() as any).emailSent, true);

  // 7. Admin Payment Request creation + real Resend reminder on /payment-requests/:id/resend
  const clientPayRes = await originalFetch(`${baseUrl}/api/v1/admin/clients/cli-1/payment-requests`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ label: "Deposit", amount: 50000 }),
  });
  assert.equal(clientPayRes.status, 201);
  assert.equal((await clientPayRes.json() as any).emailSent, true);

  const resendPayRes = await originalFetch(`${baseUrl}/api/v1/admin/payment-requests/pr-1/resend`, {
    method: "POST",
    headers: adminHeaders,
  });
  assert.equal(resendPayRes.status, 200);
  assert.equal((await resendPayRes.json() as any).emailSent, true);

  // 8. Broker KYC + Withdrawal + Direct Password Reset email notifications
  const kycRes = await originalFetch(`${baseUrl}/api/v1/admin/brokers/bp-1/kyc`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ action: "VERIFY", remarks: "PAN & bank matched" }),
  });
  assert.equal(kycRes.status, 200);

  const wdRes = await originalFetch(`${baseUrl}/api/v1/admin/broker-withdrawals/wd-1`, {
    method: "PATCH",
    headers: adminHeaders,
    body: JSON.stringify({ action: "COMPLETE", transactionRef: "UTR-TEST-01" }),
  });
  assert.equal(wdRes.status, 200);

  const resetRes = await originalFetch(`${baseUrl}/api/v1/admin/brokers/bp-1/actions`, {
    method: "POST",
    headers: adminHeaders,
    body: JSON.stringify({ action: "reset_password", mode: "DIRECT_PASSWORD", newPassword: "NewBrokerPass!99" }),
  });
  assert.equal(resetRes.status, 200);
  assert.equal((await resetRes.json() as any).emailSent, true);

  // Allow any background dispatches (dispatchEmailAfterResponse) to flush
  for (let i = 0; i < 20 && resendRequests.length < 12; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }

  // Verify transport headers on every Resend call
  assert.ok(resendRequests.length >= 12, `Expected >= 12 Resend calls, got ${resendRequests.length}`);
  for (const call of resendRequests) {
    assert.equal(call.init?.redirect, "manual");
    const hdrs = new Headers(call.init?.headers);
    assert.equal(hdrs.get("Authorization"), "Bearer re_test_live_format_key_123");
    assert.equal(hdrs.get("User-Agent"), "axivon-worker/1.0");
    assert.ok(call.body.from.includes("info@axivontech.in"));
    assert.ok(!/TOP_SECRET_INTERNAL_NOTE/.test(call.body.html + call.body.text), "Career email leaked internal adminNotes");
    assert.ok(!/Repura|Vaishali|844121|Main Highway/i.test(call.body.html + call.body.text), "Email leaked company street address");
  }
  assert.ok(resendRequests.some((r) => r.body.to[0] === "priya.lead@axivontech.in" && r.body.html.includes("Leadership Invitation")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "kavita@candidate.example" && r.body.subject.includes("Interview Stage")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "rohan@axivontech.in" && r.body.subject.includes("Certificate Issued")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "mgr@axivontech.in" && r.body.subject.includes("Leave Request")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "rohan@axivontech.in" && r.body.subject.includes("Leave Request Has Been Approved")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "rohan@axivontech.in" && r.body.html.includes("LD-0077")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "arjun@client.example" && r.body.html.includes("PROP-0077")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "arjun@client.example" && r.body.html.includes("Pay Advance Now")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "arjun@client.example" && r.body.html.includes("Pay Now via Razorpay")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "asha@partner.example" && r.body.subject.includes("KYC Verified")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "asha@partner.example" && r.body.html.includes("UTR-TEST-01")));
  assert.ok(resendRequests.some((r) => r.body.to[0] === "asha@partner.example" && r.body.html.includes("NewBrokerPass!99")));
  assert.ok(!emailLogs.some((l) => JSON.stringify(l).includes("NewBrokerPass!99")), "EmailLog leaked plaintext password");
  assert.ok(!emailLogs.some((l) => JSON.stringify(l).includes("StrongMgr!Password9")), "EmailLog leaked manager temporary password");

  // 9. Partner Verification Link returns HTML for browser Accept and JSON for API callers
  const htmlVerify = await originalFetch(`${baseUrl}/api/v1/public/business-partner/applications/verify?token=verify_tok_1234567890`, {
    headers: { Accept: "text/html" },
  });
  assert.equal(htmlVerify.status, 200);
  assert.ok((htmlVerify.headers.get("content-type") || "").includes("text/html"));
  const htmlBody = await htmlVerify.text();
  assert.ok(htmlBody.includes("Email Verified Successfully"));

  verifyAppRecord.verificationToken = "verify_tok_api_987654";
  const jsonVerify = await originalFetch(`${baseUrl}/api/v1/public/business-partner/applications/verify?token=verify_tok_api_987654`, {
    headers: { Accept: "application/json" },
  });
  assert.equal(jsonVerify.status, 200);
  const verifiedPayload: any = await jsonVerify.json();
  assert.equal(verifiedPayload.success, true);
});
