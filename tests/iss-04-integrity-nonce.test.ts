import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";

interface ChallengeRow {
  id: string;
  nonce: string;
  bindingKey: string;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

const challenges = new Map<string, ChallengeRow>();

(globalThis as any).prismaGlobal = {
  playIntegrityChallenge: {
    create: async ({ data }: any) => {
      const row: ChallengeRow = {
        id: `chal-${challenges.size + 1}`,
        nonce: data.nonce,
        bindingKey: data.bindingKey,
        expiresAt: data.expiresAt,
        consumedAt: null,
        createdAt: new Date(),
      };
      challenges.set(row.nonce, row);
      return row;
    },
    findUnique: async ({ where }: any) => {
      return challenges.get(where.nonce) || null;
    },
    updateMany: async ({ where, data }: any) => {
      const row = challenges.get(where.nonce);
      if (
        row &&
        row.bindingKey === where.bindingKey &&
        row.consumedAt === null &&
        row.expiresAt > where.expiresAt.gt
      ) {
        row.consumedAt = data.consumedAt;
        return { count: 1 };
      }
      return { count: 0 };
    },
  },
};

import { app } from "../src/app";

async function startTestServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("ISS-04: integrity nonce is bound to install/session, single-use, and rejects expired/reused/mismatched", async () => {
  challenges.clear();
  const { server, baseUrl } = await startTestServer();
  const dummyToken = "integrity_token_valid_length_1234567890";

  try {
    // 1. Issue nonce bound to inst-A
    const issueRes = await fetch(`${baseUrl}/api/v1/mobile/integrity/nonce`, {
      headers: { "x-installation-id": "inst-A" },
    });
    assert.equal(issueRes.status, 200);
    const issueJson = (await issueRes.json()) as any;
    const nonceA = issueJson.data.nonce as string;
    assert.ok(nonceA);
    assert.ok(issueJson.data.expiresAt);

    // 2. Mismatched installation (inst-B) must be rejected without consuming nonceA
    const mismatchRes = await fetch(`${baseUrl}/api/v1/mobile/integrity/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-installation-id": "inst-B",
      },
      body: JSON.stringify({ integrityToken: dummyToken, nonce: nonceA }),
    });
    assert.equal(mismatchRes.status, 403);
    const mismatchJson = (await mismatchRes.json()) as any;
    assert.equal(mismatchJson.code ?? mismatchJson.error?.code, "NONCE_MISMATCH");

    // 3. Matching installation (inst-A) succeeds once
    const okRes = await fetch(`${baseUrl}/api/v1/mobile/integrity/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-installation-id": "inst-A",
      },
      body: JSON.stringify({ integrityToken: dummyToken, nonce: nonceA }),
    });
    assert.equal(okRes.status, 200);

    // 4. Reusing nonceA must fail with NONCE_REUSED
    const reuseRes = await fetch(`${baseUrl}/api/v1/mobile/integrity/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-installation-id": "inst-A",
      },
      body: JSON.stringify({ integrityToken: dummyToken, nonce: nonceA }),
    });
    assert.equal(reuseRes.status, 403);
    const reuseJson = (await reuseRes.json()) as any;
    assert.equal(reuseJson.code ?? reuseJson.error?.code, "NONCE_REUSED");

    // 5. Expired nonce must fail with NONCE_EXPIRED
    const issueExpRes = await fetch(`${baseUrl}/api/v1/mobile/integrity/nonce`, {
      headers: { "x-installation-id": "inst-A" },
    });
    const expNonce = ((await issueExpRes.json()) as any).data.nonce as string;
    challenges.get(expNonce)!.expiresAt = new Date(Date.now() - 1000);

    const expRes = await fetch(`${baseUrl}/api/v1/mobile/integrity/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-installation-id": "inst-A",
      },
      body: JSON.stringify({ integrityToken: dummyToken, nonce: expNonce }),
    });
    assert.equal(expRes.status, 403);
    const expJson = (await expRes.json()) as any;
    assert.equal(expJson.code ?? expJson.error?.code, "NONCE_EXPIRED");
  } finally {
    server.close();
  }
});
