import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

interface DraftRow {
  id: string;
  brokerProfileId: string;
  draftType: string;
  title: string;
  data: Record<string, unknown>;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const drafts = new Map<string, DraftRow>();
let seq = 0;

function makeTx() {
  return {
    brokerDraft: {
      findMany: async ({ where }: any) => {
        return [...drafts.values()].filter(
          (d) =>
            d.brokerProfileId === where.brokerProfileId &&
            (!where.draftType || d.draftType === where.draftType),
        );
      },
      findUnique: async ({ where }: any) => {
        if (where.id) return drafts.get(where.id) || null;
        if (where.brokerProfileId_draftType) {
          const { brokerProfileId, draftType } = where.brokerProfileId_draftType;
          return (
            [...drafts.values()].find(
              (d) => d.brokerProfileId === brokerProfileId && d.draftType === draftType,
            ) || null
          );
        }
        return null;
      },
      findUniqueOrThrow: async ({ where }: any) => {
        const row = where.id ? drafts.get(where.id) : [...drafts.values()].find(d => d.brokerProfileId === where.brokerProfileId_draftType.brokerProfileId && d.draftType === where.brokerProfileId_draftType.draftType);
        if (!row) throw new Error("Not found");
        return row;
      },
      findFirst: async ({ where }: any) => {
        return (
          [...drafts.values()].find(
            (d) =>
              d.brokerProfileId === where.brokerProfileId &&
              (!where.id || d.id === where.id) &&
              (!where.draftType || d.draftType === where.draftType),
          ) || null
        );
      },
      createMany: async ({ data }: any) => {
        try { await makeTx().brokerDraft.create({ data }); return { count: 1 }; }
        catch (error) { if ((error as any).code === "P2002") return { count: 0 }; throw error; }
      },
      create: async ({ data }: any) => {
        const dup = [...drafts.values()].find(
          (d) => d.brokerProfileId === data.brokerProfileId && d.draftType === data.draftType,
        );
        if (dup) {
          const err: any = new Error("Unique constraint failed");
          err.code = "P2002";
          throw err;
        }
        const now = new Date();
        const row: DraftRow = {
          id: `draft-${++seq}`,
          brokerProfileId: data.brokerProfileId,
          draftType: data.draftType,
          title: data.title,
          data: data.data,
          version: data.version ?? 1,
          createdAt: now,
          updatedAt: now,
        };
        drafts.set(row.id, row);
        return row;
      },
      updateMany: async ({ where, data }: any) => {
        const row = drafts.get(where.id);
        if (row && row.version === where.version) {
          row.title = data.title;
          row.data = data.data;
          row.version += data.version?.increment ?? 1;
          row.updatedAt = new Date();
          return { count: 1 };
        }
        return { count: 0 };
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const [id, d] of drafts.entries()) {
          if (
            d.brokerProfileId === where.brokerProfileId &&
            (!where.id || d.id === where.id) &&
            (!where.draftType || d.draftType === where.draftType) &&
            (where.version === undefined || d.version === where.version)
          ) {
            drafts.delete(id);
            count++;
          }
        }
        return { count };
      },
    },
  };
}

const now = new Date();
const completedProfile = {
  id: "broker-prof-1",
  userId: "partner-iss08",
  kycStatus: "VERIFIED",
  passwordChangedAt: now,
  kycSubmittedAt: now,
  aadhaarImageUrl: "/api/v1/vault/a.png",
  agreementAcceptedAt: now,
  onboardingFeePaidAt: now,
  welcomePopupDismissedAt: now,
};

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async () => ({
      id: "partner-iss08",
      role: "BUSINESS_PARTNER",
      status: "ACTIVE",
      mustChangePassword: false,
      brokerProfile: completedProfile,
    }),
  },
  brokerProfile: {
    upsert: async () => completedProfile,
  },
  brokerDraft: makeTx().brokerDraft,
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

test("ISS-08: two-tab concurrent create/delete across types never clobbers, and stale version returns recoverable 409", async () => {
  drafts.clear();
  const { server, baseUrl } = await startTestServer();
  const headers = {
    "Content-Type": "application/json",
    "x-user-id": "partner-iss08",
    "x-user-role": "BUSINESS_PARTNER",
  };

  try {
    // Tab 1 creates LEAD draft (v1) and Tab 2 creates PROJECT draft (v1) concurrently
    const [tab1Lead, tab2Project] = await Promise.all([
      fetch(`${baseUrl}/api/v1/broker/drafts`, {
        method: "POST",
        headers,
        body: JSON.stringify({ draftType: "LEAD", title: "Lead A", data: { name: "Acme" } }),
      }),
      fetch(`${baseUrl}/api/v1/broker/drafts`, {
        method: "POST",
        headers,
        body: JSON.stringify({ draftType: "PROJECT", title: "Project B", data: { scope: "Web" } }),
      }),
    ]);
    assert.equal(tab1Lead.status, 200);
    assert.equal(tab2Project.status, 200);
    const leadJson = (await tab1Lead.json()) as any;
    assert.equal(leadJson.data.draft.version, 1);

    // Tab 2 deletes PROJECT draft while Tab 1 updates LEAD draft (v1 -> v2)
    const [delProj, updLead] = await Promise.all([
      fetch(`${baseUrl}/api/v1/broker/drafts?type=PROJECT&version=1`, {
        method: "DELETE",
        headers,
      }),
      fetch(`${baseUrl}/api/v1/broker/drafts`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          draftType: "LEAD",
          title: "Lead A v2",
          data: { name: "Acme Corp" },
          expectedVersion: 1,
        }),
      }),
    ]);
    assert.equal(delProj.status, 200);
    assert.equal(updLead.status, 200);
    const updLeadJson = (await updLead.json()) as any;
    assert.equal(updLeadJson.data.draft.version, 2);

    // Tab 2 still thinks LEAD is v1 and tries to save -> 409 DRAFT_VERSION_CONFLICT with currentVersion=2
    const staleSave = await fetch(`${baseUrl}/api/v1/broker/drafts`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        draftType: "LEAD",
        title: "Stale Tab 2",
        data: { name: "Stale" },
        expectedVersion: 1,
      }),
    });
    assert.equal(staleSave.status, 409);
    const staleJson = (await staleSave.json()) as any;
    assert.equal(staleJson.code ?? staleJson.error?.code, "DRAFT_VERSION_CONFLICT");
    assert.equal(staleJson.details?.currentVersion ?? staleJson.error?.details?.currentVersion, 2);

    // Tab 2 tries to delete LEAD with stale version=1 -> 409 DRAFT_VERSION_CONFLICT
    const staleDel = await fetch(`${baseUrl}/api/v1/broker/drafts?type=LEAD&version=1`, {
      method: "DELETE",
      headers,
    });
    assert.equal(staleDel.status, 409);

    // Verify LEAD draft survived intact
    const listRes = await fetch(`${baseUrl}/api/v1/broker/drafts`, { headers });
    const listJson = (await listRes.json()) as any;
    assert.equal(listJson.data.drafts.length, 1);
    assert.equal(listJson.data.drafts[0].draftType, "LEAD");
    assert.equal(listJson.data.drafts[0].version, 2);
  } finally {
    server.close();
  }
});
