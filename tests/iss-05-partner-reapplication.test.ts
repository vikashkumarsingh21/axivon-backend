import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

interface AppRow {
  id: string;
  applicationId: string;
  fullName: string;
  email: string;
  status: string;
  createdAt: Date;
}

const applications: AppRow[] = [];

function makeTx() {
  return {
    $queryRaw: async () => [{ "?column?": 1 }],
    businessPartnerApplication: {
      findFirst: async ({ where }: any) => {
        const statuses: string[] = where.status?.in || [];
        const matches = applications.filter(
          (a) => a.email.toLowerCase() === (where.email.equals ?? where.email).toLowerCase() && (statuses.length === 0 || statuses.includes(a.status)),
        );
        matches.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
        return matches[0] || null;
      },
      create: async ({ data }: any) => {
        // Enforce the partial unique index in test mock: SUBMITTED/UNDER_REVIEW/APPROVED
        if (["SUBMITTED", "UNDER_REVIEW", "APPROVED"].includes(data.status)) {
          const dup = applications.find(
            (a) => a.email === data.email && ["SUBMITTED", "UNDER_REVIEW", "APPROVED"].includes(a.status),
          );
          if (dup) {
            throw new Error("Unique constraint failed on active email");
          }
        }
        const row: AppRow = {
          id: `app-${applications.length + 1}`,
          applicationId: data.applicationId,
          fullName: data.fullName,
          email: data.email,
          status: data.status,
          createdAt: new Date(Date.now() + applications.length),
        };
        applications.push(row);
        return row;
      },
    },
  };
}

(globalThis as any).prismaGlobal = {
  $transaction: async <T>(fn: (tx: any) => Promise<T>): Promise<T> => fn(makeTx()),
  businessPartnerApplication: makeTx().businessPartnerApplication,
};

import { app } from "../src/app";

async function startTestServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

function validPayload(email: string) {
  return {
    fullName: "Aarav Sharma",
    email,
    phone: "+919876543210",
    country: "India",
    city: "Bengaluru",
    occupation: "Consultant",
    education10th: { board: "CBSE", percentage: "90" },
  };
}

test("ISS-05: allows resubmission after REJECTED or deletion, blocks active SUBMITTED/APPROVED", async () => {
  applications.length = 0;
  const { server, baseUrl } = await startTestServer();
  const email = "Partner.Reapply@example.com";

  try {
    // 1. Initial submission succeeds (201)
    const r1 = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload(email)),
    });
    assert.equal(r1.status, 201);
    applications[0].email = email; // historical mixed-case row

    // 2. Duplicate while SUBMITTED fails with 409 APPLICATION_ALREADY_ACTIVE
    const rDup = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload(email)),
    });
    assert.equal(rDup.status, 409);
    const jDup = (await rDup.json()) as any;
    assert.equal(jDup.code ?? jDup.error?.code, "APPLICATION_ALREADY_ACTIVE");

    // 3. Reject the application -> resubmission succeeds (201)
    applications[0].status = "REJECTED";
    const rAfterReject = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload(email)),
    });
    assert.equal(rAfterReject.status, 201);
    assert.equal(applications.length, 2);

    // 4. Approve the new application -> resubmission fails with 409 APPLICATION_ALREADY_APPROVED
    applications[1].status = "APPROVED";
    const rAfterApprove = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload(email)),
    });
    assert.equal(rAfterApprove.status, 409);
    const jApprove = (await rAfterApprove.json()) as any;
    assert.equal(jApprove.code ?? jApprove.error?.code, "APPLICATION_ALREADY_APPROVED");

    // 5. Delete the approved application -> resubmission succeeds (201)
    applications.splice(1, 1);
    const rAfterDelete = await fetch(`${baseUrl}/api/v1/public/business-partner/applications`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(validPayload(email)),
    });
    assert.equal(rAfterDelete.status, 201);
  } finally {
    server.close();
  }
});
