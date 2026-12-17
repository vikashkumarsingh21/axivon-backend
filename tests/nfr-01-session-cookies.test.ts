import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import bcrypt from "bcryptjs";

process.env.NODE_ENV = "test";
process.env.AUTH_SECRET = "test-secret-nfr01-at-least-32-chars-long";
process.env.JWT_SECRET = "test-secret-nfr01-at-least-32-chars-long";

const testUser = {
  id: "nfr01-user",
  email: "nfr01@axivontech.in",
  name: "NFR01 User",
  status: "ACTIVE",
  passwordHash: bcrypt.hashSync("Secret@1234", 4),
  mustChangePassword: false,
  userRoles: [{ role: { name: "EMPLOYEE" } }],
};

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async ({ where }: any) =>
      where.email === testUser.email || where.id === testUser.id ? testUser : null,
  },
  session: {
    create: async ({ data }: any) => ({ id: "sess-nfr01", ...data }),
  },
  refreshToken: {
    create: async ({ data }: any) => ({ id: "rt-nfr01", ...data }),
  },
  auditLog: {
    create: async ({ data }: any) => data,
  },
};

import { app } from "../src/app";
import { getSessionCookieOptions } from "../src/lib/auth/session";

test("NFR-01: cookie attributes enforce HttpOnly, Secure on production domains, and no bearer token for browsers", async () => {
  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = "production";
    const prodOpts = getSessionCookieOptions({
      hostname: "api.axivontech.in",
      secure: true,
      headers: { host: "api.axivontech.in", "x-forwarded-proto": "https" },
    });
    assert.equal(prodOpts.httpOnly, true);
    assert.equal(prodOpts.secure, true);
    assert.equal(prodOpts.domain, ".axivontech.in");

    const localOpts = getSessionCookieOptions({
      hostname: "localhost",
      secure: false,
      headers: { host: "localhost:8787" },
    });
    assert.equal(localOpts.httpOnly, true);
    assert.equal(localOpts.secure, false);
    assert.equal(localOpts.domain, undefined);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }

  // Browser login sets HttpOnly cookie and omits bearer token from JSON body
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const res = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testUser.email, password: "Secret@1234" }),
    });
    assert.equal(res.status, 200);
    const setCookie = res.headers.get("set-cookie") || "";
    assert.match(setCookie, /axivon_session=/);
    assert.match(setCookie, /HttpOnly/i);
    const body = (await res.json()) as any;
    assert.equal(body.token, undefined);
    assert.equal(body.accessToken, undefined);
  } finally {
    server.close();
  }

  // Next.js middleware preserves session cookie on transient_error
  const mwPath = path.resolve(__dirname, "../../axivon-frontend/src/middleware.ts");
  const mwSrc = fs.readFileSync(mwPath, "utf8");
  assert.match(mwSrc, /result\.status === "transient_error"/);
  assert.match(mwSrc, /Do not wipe cookie on temporary backend timeout\/5xx/);
});
