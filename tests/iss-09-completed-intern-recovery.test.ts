import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import bcrypt from "bcryptjs";

process.env.NODE_ENV = "test";
process.env.AUTH_SECRET = "test-secret-iss09-at-least-32-chars-long";
process.env.JWT_SECRET = "test-secret-iss09-at-least-32-chars-long";

let userRow: any;
let sessions: any[] = [];
let refreshTokens: any[] = [];

function resetUser() {
  userRow = {
    id: "intern-completed-1",
    email: "completed.intern@example.com",
    name: "Completed Intern",
    status: "COMPLETED",
    passwordHash: bcrypt.hashSync("OldPassword@123", 4),
    mustChangePassword: false,
    activationToken: null as string | null,
    avatarUrl: null,
    department: "Engineering",
    designation: "Intern",
    organizationId: null,
    userRoles: [{ role: { name: "INTERN" } }],
  };
  sessions = [{ id: "old-session-1", userId: userRow.id, expiresAt: new Date(Date.now() + 3600_000) }];
  refreshTokens = [{ id: "old-rt-1", userId: userRow.id }];
}

test("COMPLETED recovery requires an intern role", async () => {
  resetUser();
  userRow.userRoles = [{ role: { name: "EMPLOYEE" } }];
  const { server, baseUrl } = await startTestServer();
  try {
    const res = await fetch(baseUrl + "/api/v1/auth/forgot-password", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: userRow.email }),
    });
    assert.equal(res.status, 200);
    assert.equal(userRow.activationToken, null);
  } finally { server.close(); }
});

function makeTx() {
  return {
    user: {
      update: async ({ where, data }: any) => {
        if (where.id === userRow.id) {
          Object.assign(userRow, data);
          return userRow;
        }
        return null;
      },
    },
    refreshToken: {
      deleteMany: async ({ where }: any) => {
        const before = refreshTokens.length;
        refreshTokens = refreshTokens.filter((r) => r.userId !== where.userId);
        return { count: before - refreshTokens.length };
      },
    },
    brokerProfile: {
      updateMany: async () => ({ count: 0 }),
    },
    session: {
      deleteMany: async ({ where }: any) => {
        const before = sessions.length;
        sessions = sessions.filter((s) => s.userId !== where.userId);
        return { count: before - sessions.length };
      },
    },
    auditLog: {
      create: async ({ data }: any) => data,
    },
  };
}

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async ({ where }: any) => {
      if (where.email === userRow.email || where.id === userRow.id) {
        return { ...userRow };
      }
      return null;
    },
    findFirst: async ({ where }: any) => {
      const tokenPart =
        where.activationToken?.startsWith ||
        where.activationToken?.contains ||
        where.OR?.[0]?.activationToken?.contains;
      if (tokenPart && userRow.activationToken?.includes(tokenPart)) {
        return { ...userRow };
      }
      return null;
    },
    update: async ({ where, data }: any) => {
      if (where.id === userRow.id) {
        Object.assign(userRow, data);
        return { ...userRow };
      }
      return null;
    },
  },
  session: {
    create: async ({ data }: any) => {
      const s = { id: `sess-${sessions.length + 1}`, ...data };
      sessions.push(s);
      return s;
    },
    findUnique: async ({ where }: any) => sessions.find((s) => s.id === where.id) || null,
    findFirst: async ({ where }: any) =>
      sessions.find(
        (s) =>
          (!where.id || s.id === where.id) &&
          (!where.token || s.token === where.token) &&
          (!where.userId || s.userId === where.userId),
      ) || null,
    deleteMany: makeTx().session.deleteMany,
  },
  refreshToken: {
    create: async ({ data }: any) => {
      const rt = { id: `rt-${refreshTokens.length + 1}`, ...data };
      refreshTokens.push(rt);
      return rt;
    },
    deleteMany: makeTx().refreshToken.deleteMany,
  },
  employeeCertificate: {
    findMany: async () => [],
  },
  auditLog: {
    create: async ({ data }: any) => data,
  },
  emailLog: {
    findFirst: async () => null,
    create: async ({ data }: any) => data,
    update: async ({ data }: any) => data,
  },
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(makeTx()),
};

import { app } from "../src/app";

async function startTestServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("ISS-09: COMPLETED intern can recover password, get a read-only session, and remains blocked on workspace mutations", async () => {
  resetUser();
  const { server, baseUrl } = await startTestServer();

  try {
    // 1. Initiate forgot-password for COMPLETED intern
    const forgotRes = await fetch(`${baseUrl}/api/v1/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: userRow.email }),
    });
    assert.equal(forgotRes.status, 200);
    assert.ok(userRow.activationToken?.startsWith("pwd_reset:"));

    // Issue a known rawToken matching the stored hash format to exercise validate + reset-password
    const crypto = await import("node:crypto");
    const rawToken = crypto.randomBytes(32).toString("hex");
    const hashed = crypto.createHash("sha256").update(rawToken).digest("hex");
    userRow.activationToken = `pwd_reset:${hashed}:${Date.now() + 600_000}`;

    // 2. Validate token
    const valRes = await fetch(`${baseUrl}/api/v1/auth/reset-password/validate?token=${rawToken}`);
    assert.equal(valRes.status, 200);
    const valJson = (await valRes.json()) as any;
    assert.equal(valJson.valid, true);

    // 3. Complete password reset (must revoke old sessions)
    const resetRes = await fetch(`${baseUrl}/api/v1/auth/reset-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: rawToken,
        newPassword: "NewStrongPassword@123",
        confirmPassword: "NewStrongPassword@123",
      }),
    });
    assert.equal(resetRes.status, 200);
    assert.equal(sessions.length, 0);
    assert.equal(refreshTokens.length, 0);

    // 4. Login with new password -> session issued with internshipCompleted=true
    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-client-type": "mobile",
      },
      body: JSON.stringify({ email: userRow.email, password: "NewStrongPassword@123" }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = (await loginRes.json()) as any;
    assert.equal(loginJson.user?.status, "COMPLETED", JSON.stringify(loginJson));
    assert.equal(loginJson.user?.internshipCompleted, true, JSON.stringify(loginJson));
    const accessToken = loginJson.token as string;
    assert.ok(accessToken);

    // 5. Read-only GET /api/v1/intern/certificates succeeds
    const certsRes = await fetch(`${baseUrl}/api/v1/intern/certificates`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert.equal(certsRes.status, 200);

    // 6. Workspace mutation POST /api/v1/intern/work-reports is blocked with 403 INTERNSHIP_COMPLETED
    const mutateRes = await fetch(`${baseUrl}/api/v1/intern/work-reports`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ date: "2026-06-01", summary: "Attempted write" }),
    });
    assert.equal(mutateRes.status, 403);
    const mutateJson = (await mutateRes.json()) as any;
    assert.equal(mutateJson.code ?? mutateJson.error?.code, "INTERNSHIP_COMPLETED");
  } finally {
    server.close();
  }
});
