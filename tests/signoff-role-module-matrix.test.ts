import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

const now = new Date();
const defaultStub = {
  findMany: async () => [],
  findUnique: async () => null,
  findFirst: async () => null,
  count: async () => 0,
  groupBy: async () => [],
  aggregate: async () => ({ _sum: { amount: 0 }, _count: 0 }),
  create: async ({ data }: any) => ({ id: "created-1", ...data }),
  update: async ({ data }: any) => ({ id: "updated-1", ...data }),
  upsert: async ({ create }: any) => ({ id: "upserted-1", ...create }),
  deleteMany: async () => ({ count: 0 }),
};

const prismaProxy: any = new Proxy(
  {
    $queryRaw: async () => [{ count: 1, expiresAt: new Date(Date.now() + 60_000) }],
    $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(prismaProxy),
    user: {
      findUnique: async ({ where }: any) => {
        if (where.email === "missing@example.com") return null;
        const id = String(where.id || "u-1");
        const role = id.replace(/^user-/, "").toUpperCase();
        return {
          id,
          email: `${id}@axivontech.in`,
          name: `Test ${role}`,
          role,
          status: "ACTIVE",
          mustChangePassword: false,
          executiveProfile:
            role === "EXECUTIVE"
              ? { id: "ep-1", responsibilityProfile: "FULL", allowedDepartments: null, allowedProjects: null }
              : null,
          brokerProfile:
            role === "BUSINESS_PARTNER"
              ? {
                  id: "bp-1",
                  userId: id,
                  kycStatus: "VERIFIED",
                  passwordChangedAt: now,
                  kycSubmittedAt: now,
                  aadhaarImageUrl: "/api/v1/vault/a.png",
                  agreementAcceptedAt: now,
                  onboardingFeePaidAt: now,
                  welcomePopupDismissedAt: now,
                }
              : null,
          userRoles: [
            {
              role: {
                name: role,
                rolePermissions:
                  role === "EXECUTIVE"
                    ? [{ permission: { name: "attendance.company.view" } }]
                    : [],
              },
            },
          ],
        };
      },
      findMany: async () => [],
      count: async () => 0,
      groupBy: async () => [],
    },
    brokerProfile: {
      upsert: async ({ where }: any) => ({
        id: "bp-1",
        userId: where.userId,
        kycStatus: "VERIFIED",
        passwordChangedAt: now,
        kycSubmittedAt: now,
        aadhaarImageUrl: "/api/v1/vault/a.png",
        agreementAcceptedAt: now,
        onboardingFeePaidAt: now,
        welcomePopupDismissedAt: now,
      }),
      findUnique: async () => ({
        id: "bp-1",
        userId: "user-business_partner",
        kycStatus: "VERIFIED",
        passwordChangedAt: now,
        kycSubmittedAt: now,
        aadhaarImageUrl: "/api/v1/vault/a.png",
        agreementAcceptedAt: now,
        onboardingFeePaidAt: now,
        welcomePopupDismissedAt: now,
      }),
      count: async () => 0,
    },
    department: {
      findFirst: async ({ where }: any) =>
        where?.managerId && where.managerId !== "user-department_manager"
          ? null
          : { id: "dept-1", name: "Engineering", code: "ENG", managerId: "user-department_manager", status: "ACTIVE", createdAt: now, updatedAt: now },
      findMany: async () => [
        { id: "dept-1", name: "Engineering", code: "ENG", description: null, status: "ACTIVE", managerId: "user-department_manager", createdAt: now, updatedAt: now },
      ],
    },
    lead: {
      findMany: async () => [],
      findFirst: async () => null,
      count: async () => 0,
      groupBy: async () => [],
      create: async ({ data }: any) => ({ id: "lead-1", leadCode: "LD-001", ...data }),
    },
    client: {
      findUnique: async () => ({ id: "client-1", userId: "user-client", name: "Client One" }),
      findFirst: async () => ({ id: "client-1", userId: "user-client", name: "Client One" }),
      findMany: async () => [],
      count: async () => 0,
    },
    consentRecord: {
      create: async ({ data }: any) => ({ id: "consent-1", ...data }),
    },
    deviceToken: {
      upsert: async ({ create }: any) => ({ id: "dev-1", ...create }),
    },
    brokerDraft: {
      findMany: async () => [],
      findUnique: async () => null,
      findUniqueOrThrow: async () => ({ id: "dft-1", version: 1, updatedAt: now }),
      create: async ({ data }: any) => ({ id: "dft-1", version: 1, updatedAt: now, ...data }),
      createMany: async ({ data }: any) => ({ count: Array.isArray(data) ? data.length : 1 }),
      deleteMany: async () => ({ count: 0 }),
      updateMany: async () => ({ count: 1 }),
    },
  } as Record<string, any>,
  {
    get(target, prop: string) {
      if (!(prop in target)) return defaultStub;
      const val = target[prop];
      if (typeof val === "function" || val === null || typeof val !== "object") return val;
      return new Proxy(val, {
        get(m, k: string) {
          return k in m ? m[k] : (defaultStub as any)[k];
        },
      });
    },
  },
);
(globalThis as any).prismaGlobal = prismaProxy;

import { app } from "../src/app";

interface MatrixCase {
  module: string;
  role: string;
  action: string;
  method: string;
  path: string;
  body?: unknown;
  expectedHappyStatuses: number[];
  invalidBody?: unknown;
  invalidPath?: string;
  wrongRole?: string;
  expectedWrongRoleStatuses?: number[];
}

const MATRIX_CASES: MatrixCase[] = [
  {
    module: "MOD-01 Public Services",
    role: "ANONYMOUS",
    action: "Read services",
    method: "GET",
    path: "/api/v1/public/services",
    expectedHappyStatuses: [200],
  },
  {
    module: "MOD-01 Public Leads",
    role: "ANONYMOUS",
    action: "Create lead",
    method: "POST",
    path: "/api/v1/public/leads",
    body: { name: "Visitor", email: "visitor@example.com", phone: "+919876543210", message: "Need quote" },
    expectedHappyStatuses: [200, 201],
    invalidBody: { name: "" },
  },
  {
    module: "MOD-02 Auth",
    role: "EMPLOYEE",
    action: "Login validation",
    method: "POST",
    path: "/api/v1/auth/login",
    body: { email: "missing@example.com", password: "WrongPassword123" },
    expectedHappyStatuses: [401], // non-existent user cleanly rejected with 401
    invalidBody: {},
  },
  {
    module: "MOD-03 Admin Console",
    role: "ADMIN",
    action: "Read summary",
    method: "GET",
    path: "/api/v1/admin/dashboard/summary",
    expectedHappyStatuses: [200],
    wrongRole: "EMPLOYEE",
  },
  {
    module: "MOD-04 Partner App",
    role: "ANONYMOUS",
    action: "Submit application",
    method: "POST",
    path: "/api/v1/public/business-partner/applications",
    body: {
      fullName: "Matrix Partner",
      email: "matrix.partner@example.com",
      phone: "+919876543210",
      country: "India",
      city: "Delhi",
      occupation: "Advisor",
      education10th: { board: "CBSE", percentage: "88" },
    },
    expectedHappyStatuses: [201],
    invalidBody: { fullName: "X" },
  },
  {
    module: "MOD-05/06 Broker",
    role: "BUSINESS_PARTNER",
    action: "Read/Save drafts",
    method: "POST",
    path: "/api/v1/broker/drafts",
    body: { draftType: "LEAD", title: "Draft 1", data: { company: "Acme" } },
    expectedHappyStatuses: [200],
    invalidBody: { draftType: "INVALID_TYPE", data: {} },
    wrongRole: "CLIENT",
  },
  {
    module: "MOD-07 Careers",
    role: "ANONYMOUS",
    action: "List jobs",
    method: "GET",
    path: "/api/v1/public/careers/jobs",
    expectedHappyStatuses: [200],
  },
  {
    module: "MOD-08/09 Intern",
    role: "INTERN",
    action: "Read certificates",
    method: "GET",
    path: "/api/v1/intern/certificates",
    expectedHappyStatuses: [200],
    wrongRole: "ANONYMOUS",
    expectedWrongRoleStatuses: [401],
  },
  {
    module: "MOD-10 Employee",
    role: "EMPLOYEE",
    action: "Read dashboard",
    method: "GET",
    path: "/api/v1/employee/dashboard",
    expectedHappyStatuses: [200],
    wrongRole: "CLIENT",
  },
  {
    module: "MOD-11 Manager",
    role: "DEPARTMENT_MANAGER",
    action: "Read dept attendance",
    method: "GET",
    path: "/api/v1/manager/attendance",
    expectedHappyStatuses: [200],
    wrongRole: "EMPLOYEE",
  },
  {
    module: "MOD-12 Executive",
    role: "EXECUTIVE",
    action: "Read company attendance",
    method: "GET",
    path: "/api/v1/executive/attendance",
    expectedHappyStatuses: [200],
    wrongRole: "EMPLOYEE",
  },
  {
    module: "MOD-13 CRM",
    role: "EMPLOYEE",
    action: "Read CRM leads",
    method: "GET",
    path: "/api/v1/crm/leads",
    expectedHappyStatuses: [200],
    wrongRole: "CLIENT",
  },
  {
    module: "MOD-14/16 Client",
    role: "CLIENT",
    action: "Read client dashboard",
    method: "GET",
    path: "/api/v1/client/dashboard",
    expectedHappyStatuses: [200],
    wrongRole: "BUSINESS_PARTNER",
  },
  {
    module: "MOD-17 Content/Blog",
    role: "ANONYMOUS",
    action: "Read public blog",
    method: "GET",
    path: "/api/v1/public/blog",
    expectedHappyStatuses: [200],
  },
  {
    module: "MOD-18 Privacy",
    role: "ANONYMOUS",
    action: "Record consent",
    method: "POST",
    path: "/api/v1/public/consent",
    body: {
      consentType: "cookie_banner",
      preferences: { analytics: true, marketing: false },
    },
    expectedHappyStatuses: [200, 201],
    invalidBody: { consentType: "" },
  },
  {
    module: "MOD-19 Vault",
    role: "EMPLOYEE",
    action: "Missing file returns 404",
    method: "GET",
    path: "/api/v1/vault/nonexistent-key.png",
    expectedHappyStatuses: [404],
    wrongRole: "ANONYMOUS",
    expectedWrongRoleStatuses: [401],
  },
  {
    module: "MOD-20 Notifications",
    role: "EMPLOYEE",
    action: "Read notifications",
    method: "GET",
    path: "/api/v1/notifications",
    expectedHappyStatuses: [200],
    wrongRole: "ANONYMOUS",
    expectedWrongRoleStatuses: [401],
  },
  {
    module: "MOD-21 Analytics Export",
    role: "ADMIN",
    action: "Export leads CSV",
    method: "GET",
    path: "/api/v1/analytics/export?reportType=leads",
    expectedHappyStatuses: [200],
    invalidPath: "/api/v1/analytics/export?reportType=unsupported_type",
    wrongRole: "EMPLOYEE",
  },
  {
    module: "MOD-23 Automations",
    role: "ADMIN",
    action: "Scheduler tick validation",
    method: "POST",
    path: "/api/v1/automations/scheduler/tick?batchSize=5",
    expectedHappyStatuses: [200],
    invalidPath: "/api/v1/automations/scheduler/tick?batchSize=0",
    wrongRole: "EMPLOYEE",
  },
  {
    module: "MOD-24 Mobile API",
    role: "EMPLOYEE",
    action: "Register device token",
    method: "POST",
    path: "/api/v1/mobile/device-token",
    body: { token: "fcm_matrix_token_123456", platform: "ANDROID" },
    expectedHappyStatuses: [200],
    invalidBody: { token: "short" },
    wrongRole: "ANONYMOUS",
    expectedWrongRoleStatuses: [401],
  },
];

function authHeaders(role: string): Record<string, string> {
  if (role === "ANONYMOUS") {
    return { "Content-Type": "application/json" };
  }
  return {
    "Content-Type": "application/json",
    "x-user-id": `user-${role.toLowerCase()}`,
    "x-user-role": role,
  };
}

test("Sign-Off Matrix: Role x Module x Action (happy path, invalid input -> 4xx, wrong role -> 401/403)", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    for (const c of MATRIX_CASES) {
      // 1. Happy path
      const happyRes = await fetch(`${baseUrl}${c.path}`, {
        method: c.method,
        headers: authHeaders(c.role),
        body: c.body !== undefined ? JSON.stringify(c.body) : undefined,
      });
      assert.ok(
        c.expectedHappyStatuses.includes(happyRes.status),
        `[${c.module} | ${c.role} | ${c.action}] Happy path expected ${c.expectedHappyStatuses}, got ${happyRes.status}`,
      );

      // 2. Invalid input -> clean 4xx (never 500)
      if (c.invalidBody !== undefined || c.invalidPath !== undefined) {
        const badRes = await fetch(`${baseUrl}${c.invalidPath || c.path}`, {
          method: c.method,
          headers: authHeaders(c.role),
          body: c.invalidBody !== undefined ? JSON.stringify(c.invalidBody) : undefined,
        });
        assert.ok(
          badRes.status >= 400 && badRes.status < 500,
          `[${c.module} | ${c.role}] Invalid input expected 4xx, got ${badRes.status}`,
        );
      }

      // 3. Wrong-role attempt -> 401/403
      if (c.wrongRole) {
        const wrongRes = await fetch(`${baseUrl}${c.path}`, {
          method: c.method,
          headers: authHeaders(c.wrongRole),
          body: c.body !== undefined ? JSON.stringify(c.body) : undefined,
        });
        const expectedWrong = c.expectedWrongRoleStatuses || [403];
        assert.ok(
          expectedWrong.includes(wrongRes.status),
          `[${c.module} | wrongRole=${c.wrongRole}] Expected ${expectedWrong}, got ${wrongRes.status}`,
        );
      }
    }
  } finally {
    server.close();
  }
});
