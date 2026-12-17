import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createRequire } from "node:module";

process.env.NODE_ENV = "test";
process.env.STORAGE_PROVIDER = "r2";
process.env.R2_ACCOUNT_ID = "test-account";
process.env.R2_ACCESS_KEY_ID = "test-key";
process.env.R2_SECRET_ACCESS_KEY = "test-secret";
process.env.R2_BUCKET_NAME = "test-bucket";
process.env.EMAIL_MODE = "live";
process.env.EMAIL_PROVIDER = "resend";
process.env.RESEND_API_KEY = "re_test_123";
process.env.EMAIL_FROM = "hr@axivontech.in";

const offers = new Map<string, any>();
const objects = new Map<string, Buffer>();
let acceptedEmails = 0;
const certificates = new Map<string, any>();

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async ({ where }: any) => {
      if (where.email === "intern@example.com") {
        return { id: "intern-1", email: "intern@example.com" };
      }
      return null;
    },
  },
  offerLetterIssuance: {
    upsert: async ({ where, create }: any) => {
      if (!offers.has(where.reference)) offers.set(where.reference, { ...create, id: "offer-1", createdAt: new Date(), dispatchClaim: null, dispatchedAt: null, storedAt: null });
      return { ...offers.get(where.reference) };
    },
    findFirst: async ({ where }: any) => [...offers.values()].find(r => r.id === where.id && (!where.recipientId || r.recipientId === where.recipientId)) ?? null,
    update: async ({ where, data }: any) => Object.assign([...offers.values()].find(r => r.id === where.id), data),
    updateMany: async ({ where, data }: any) => {
      const row = [...offers.values()].find(r => Object.entries(where).every(([k,v]) => r[k] === v));
      if (!row) return { count: 0 };
      Object.assign(row, data); return { count: 1 };
    },
  },
  employeeCertificate: {
    upsert: async ({ where, create, update }: any) => {
      const key = where.certificateCode;
      certificates.set(key, certificates.has(key) ? { ...certificates.get(key), ...update } : create);
      return certificates.get(key);
    },
    findUnique: async ({ where }: any) => certificates.get(where.certificateCode) || null,
    create: async ({ data }: any) => {
      const row = { id: `cert-${certificates.size + 1}`, ...data };
      certificates.set(row.certificateCode, row);
      return row;
    },
    update: async ({ where, data }: any) => {
      for (const [k, v] of certificates.entries()) {
        if (v.id === where.id) {
          const updated = { ...v, ...data };
          certificates.set(k, updated);
          return updated;
        }
      }
      return null;
    },
  },
  emailLog: {
    findFirst: async () => null,
    create: async ({ data }: any) => data,
    update: async ({ data }: any) => data,
  },
  careerApplication: {
    update: async () => ({}),
  },
};

let storageShouldFail = false;
let emailShouldFail = false;

const originalFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.includes("r2.cloudflarestorage.com")) {
    if (storageShouldFail) {
      return new Response("R2 error", { status: 500 });
    }
    return new Response("", { status: 200 });
  }
  if (url.startsWith("https://api.resend.com/emails")) {
    if (emailShouldFail) {
      return new Response(JSON.stringify({ message: "Resend error" }), { status: 502 });
    }
    acceptedEmails++;
    return new Response(JSON.stringify({ id: "email-123" }), { status: 200 });
  }
  return originalFetch(input, init);
}) as typeof fetch;

import { runWithVaultBucket } from "../src/lib/storage/vault";
import { app } from "../src/app";

process.env.EMAIL_MODE = "live";
process.env.EMAIL_PROVIDER = "resend";
process.env.RESEND_API_KEY = "re_test_123";
process.env.EMAIL_FROM = "hr@axivontech.in";
process.env.EMAIL_TEST_MODE = "false";
process.env.STORAGE_PROVIDER = "r2";
process.env.R2_ACCOUNT_ID = "test-account";
process.env.R2_ACCESS_KEY_ID = "test-key";
process.env.R2_SECRET_ACCESS_KEY = "test-secret";
process.env.R2_BUCKET_NAME = "test-bucket";

async function startTestServer() {
  const bucket = {
    put: async (key: string, body: Uint8Array) => { if (storageShouldFail) throw new Error("offline"); objects.set(key, Buffer.from(body)); },
    get: async (key: string) => objects.has(key) ? { arrayBuffer: async () => Uint8Array.from(objects.get(key)!).buffer } : null,
  };
  const server = http.createServer((req, res) => { void runWithVaultBucket(bucket as any, async () => app(req, res)); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("ISS-06: tracks generated/stored/dispatched/failed separately and retries safely by referenceNumber", async () => {
  certificates.clear();
  const { server, baseUrl } = await startTestServer();
  const ref = "AXV-OFFER-2026-RETRY01";
  const payload = {
    items: [
      {
        candidateName: "Priya Nair",
        candidateEmail: "intern@example.com",
        designation: "Software Engineering Intern",
        startDate: "2026-06-01",
        endDate: "2026-08-31",
        duration: "3 Months",
        reportingTo: "Engineering Lead",
        workMode: "Remote",
        stipend: "INR 15,000/month",
        referenceNumber: ref,
      },
    ],
  };

  try {
    // 1. Storage fails AND email fails -> GENERATED, no empty certificate created, pdfUrl is null
    storageShouldFail = true;
    emailShouldFail = true;
    const r1 = await originalFetch(`${baseUrl}/api/v1/admin/internships/offer-letters/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": "admin-1",
        "x-user-role": "ADMIN",
      },
      body: JSON.stringify(payload),
    });
    assert.equal(r1.status, 200);
    const j1 = (await r1.json()) as any;
    assert.equal(j1.results[0].stage, "GENERATED");
    assert.deepEqual(j1.results[0].states, {
      generated: true,
      stored: false,
      dispatched: false,
      failed: true,
    });
    assert.equal(j1.results[0].pdfUrl, null);
    assert.equal(certificates.size, 0);

    // 2. Storage succeeds, email still fails -> STORED, certificate created with retrievable URL
    storageShouldFail = false;
    emailShouldFail = true;
    const r2 = await originalFetch(`${baseUrl}/api/v1/admin/internships/offer-letters/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": "admin-1",
        "x-user-role": "ADMIN",
      },
      body: JSON.stringify(payload),
    });
    const j2 = (await r2.json()) as any;
    assert.equal(j2.results[0].stage, "STORED");
    assert.deepEqual(j2.results[0].states, {
      generated: true,
      stored: true,
      dispatched: false,
      failed: true,
    });
    assert.ok(j2.results[0].pdfUrl);
    assert.equal(certificates.size, 1);

    // 3. Safe retry with same referenceNumber when email recovers -> DISPATCHED, still 1 certificate
    emailShouldFail = false;
    const r3 = await originalFetch(`${baseUrl}/api/v1/admin/internships/offer-letters/send`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": "admin-1",
        "x-user-role": "ADMIN",
      },
      body: JSON.stringify(payload),
    });
    const j3 = (await r3.json()) as any;
    assert.equal(j3.results[0].stage, "DISPATCHED");
    assert.deepEqual(j3.results[0].states, {
      generated: true,
      stored: true,
      dispatched: true,
      failed: false,
    });
    assert.equal(j3.results[0].status, "SENT");
    assert.equal(certificates.size, 1);
    const retry = await originalFetch(`${baseUrl}/api/v1/admin/internships/offer-letters/send`, {
      method: "POST", headers: { "Content-Type": "application/json", "x-user-id": "admin-1", "x-user-role": "ADMIN" }, body: JSON.stringify(payload),
    });
    assert.equal((await retry.json() as any).results[0].stage, "DISPATCHED");
    assert.equal(acceptedEmails, 1);
    const link = j3.results[0].pdfUrl;
    const download = () => originalFetch(baseUrl + link, { headers: { "x-user-id": "admin-1", "x-user-role": "ADMIN" } });
    assert.equal(Buffer.from(await (await download()).arrayBuffer()).subarray(0,5).toString(), "%PDF-");
    objects.clear();
    assert.equal((await download()).status, 404);
  } finally {
    server.close();
  }
});
