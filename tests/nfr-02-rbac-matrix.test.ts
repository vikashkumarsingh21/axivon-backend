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
};

(globalThis as any).prismaGlobal = new Proxy(
  {
    user: {
      findUnique: async ({ where }: any) => {
        const id = String(where.id || "user-business_partner");
        const rawRole = id.replace(/^user-/, "").toUpperCase();
        return {
          id,
          role: rawRole,
          status: "ACTIVE",
          mustChangePassword: false,
          executiveProfile:
            rawRole === "EXECUTIVE"
              ? {
                  id: "ep-1",
                  responsibilityProfile: "FULL",
                  allowedDepartments: null,
                  allowedProjects: null,
                }
              : null,
          userRoles: [
            {
              role: {
                name: rawRole,
                rolePermissions:
                  rawRole === "EXECUTIVE"
                    ? [{ permission: { name: "attendance.company.view" } }]
                    : [],
              },
            },
          ],
        };
      },
      count: async () => 0,
      findMany: async () => [
        {
          id: "dept-1",
          name: "Engineering",
          code: "ENG",
          description: null,
          status: "ACTIVE",
          managerId: "user-department_manager",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "dept-2",
          name: "Operations",
          code: "OPS",
          description: null,
          status: "ACTIVE",
          managerId: "user-manager",
          createdAt: now,
          updatedAt: now,
        },
      ],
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
      count: async () => 0,
      findMany: async () => [
        {
          id: "dept-1",
          name: "Engineering",
          code: "ENG",
          description: null,
          status: "ACTIVE",
          managerId: "user-department_manager",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "dept-2",
          name: "Operations",
          code: "OPS",
          description: null,
          status: "ACTIVE",
          managerId: "user-manager",
          createdAt: now,
          updatedAt: now,
        },
      ],
      groupBy: async () => [],
    },
    department: {
      findFirst: async ({ where }: any) => {
        if (
          where?.managerId &&
          !["user-department_manager", "user-manager"].includes(where.managerId)
        ) {
          return null;
        }
        return {
          id: "dept-1",
          name: "Engineering",
          code: "ENG",
          managerId: "user-department_manager",
        };
      },
      findMany: async () => [
        {
          id: "dept-1",
          name: "Engineering",
          code: "ENG",
          description: null,
          status: "ACTIVE",
          managerId: "user-department_manager",
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "dept-2",
          name: "Operations",
          code: "OPS",
          description: null,
          status: "ACTIVE",
          managerId: "user-manager",
          createdAt: now,
          updatedAt: now,
        },
      ],
    },
  } as Record<string, any>,
  {
    get(target, prop: string) {
      return prop in target ? target[prop] : defaultStub;
    },
  },
);

import { app } from "../src/app";

const ROLES = [
  "ADMIN",
  "EXECUTIVE",
  "DEPARTMENT_MANAGER",
  "MANAGER",
  "EMPLOYEE",
  "INTERN",
  "CLIENT",
  "BUSINESS_PARTNER",
  "BROKER",
] as const;

const ENDPOINTS: Array<{ path: string; allowed: string[] }> = [
  {
    path: "/api/v1/admin/dashboard/summary",
    allowed: ["ADMIN", "EXECUTIVE"],
  },
  {
    path: "/api/v1/executive/attendance",
    allowed: ["ADMIN", "EXECUTIVE"],
  },
  {
    path: "/api/v1/manager/attendance",
    allowed: ["DEPARTMENT_MANAGER", "MANAGER"],
  },
  {
    path: "/api/v1/broker/drafts",
    allowed: ["ADMIN", "BUSINESS_PARTNER", "BROKER"],
  },
];

test("NFR-02: role-by-resource matrix enforces server-side RBAC across roles and aliases", async () => {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    for (const ep of ENDPOINTS) {
      for (const role of ROLES) {
        const res = await fetch(`${baseUrl}${ep.path}`, {
          headers: {
            "x-user-id": `user-${role.toLowerCase()}`,
            "x-user-role": role,
          },
        });
        const shouldAllow = ep.allowed.includes(role);
        if (shouldAllow) {
          assert.notEqual(
            res.status,
            403,
            `Expected ${role} to be allowed on ${ep.path}, got 403: ${await res.text()}`,
          );
        } else {
          assert.equal(
            res.status,
            403,
            `Expected ${role} to be blocked (403) on ${ep.path}, got ${res.status}`,
          );
        }
      }
    }
  } finally {
    server.close();
  }
});
