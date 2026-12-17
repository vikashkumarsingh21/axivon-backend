import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

process.env.NODE_ENV = "test";

const deviceTokens = new Map<string, { id: string; userId: string; token: string; platform: string; isActive: boolean }>();

(globalThis as any).prismaGlobal = {
  deviceToken: {
    upsert: async ({ where, create, update }: any) => {
      const existing = deviceTokens.get(where.token);
      if (existing) {
        const updated = { ...existing, ...update };
        deviceTokens.set(where.token, updated);
        return updated;
      }
      const created = { id: `dev-${deviceTokens.size + 1}`, ...create };
      deviceTokens.set(where.token, created);
      return created;
    },
    updateMany: async ({ where, data }: any) => {
      let count = 0;
      for (const [k, v] of deviceTokens.entries()) {
        if ((!where.token || v.token === where.token) && (!where.userId || v.userId === where.userId)) {
          deviceTokens.set(k, { ...v, ...data });
          count++;
        }
      }
      return { count };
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

test("ISS-02: Android Retrofit interfaces match backend /api/v1/mobile/* contracts", () => {
  const androidRoot = path.resolve(__dirname, "../../mobile-application/android/core/network/src/main/java/com/axivon/core/network");
  const fcmKt = fs.readFileSync(path.join(androidRoot, "api/FcmDeviceApiService.kt"), "utf8");
  const uploadKt = fs.readFileSync(path.join(androidRoot, "upload/UploadApiService.kt"), "utf8");
  const dtoKt = fs.readFileSync(path.join(androidRoot, "upload/PresignedUploadDto.kt"), "utf8");

  const spec = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../docs/openapi.json"), "utf8"));
  const required = (endpoint: string) => spec.paths["/api/v1/mobile/" + endpoint].post.responses["200"]
    .content["application/json"].schema.properties.data.required;
  assert.deepEqual(required("device-token"), ["id", "platform", "isActive"]);
  assert.deepEqual(required("uploads/presign"), ["uploadUrl", "publicUrl", "key", "expiresIn"]);
  assert.match(fcmKt, /@POST\("api\/v1\/mobile\/device-token"\)/);
  assert.match(fcmKt, /@DELETE\("api\/v1\/mobile\/device-token"\)/);
  assert.match(fcmKt, /data class DeviceTokenResponse/);

  assert.match(uploadKt, /@POST\("api\/v1\/mobile\/uploads\/presign"\)/);
  assert.match(dtoKt, /val folder: String/);
  assert.match(dtoKt, /val data: PresignedUploadData\?/);
  assert.match(dtoKt, /val expiresIn: Long/);
});

test("ISS-02: register -> remove -> presign -> full upload against real local server", async () => {
  const { server, baseUrl } = await startTestServer();
  const headers = {
    "Content-Type": "application/json",
    "x-user-id": "mobile-user-1",
    "x-user-role": "EMPLOYEE",
  };

  try {
    // 1. Register device token
    const token = "fcm_token_1234567890_abcdef";
    const regRes = await fetch(`${baseUrl}/api/v1/mobile/device-token`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        token,
        installationId: "inst-001",
        platform: "ANDROID",
        appVersion: "1.0.1",
        role: "EMPLOYEE",
      }),
    });
    assert.equal(regRes.status, 200);
    const regJson = (await regRes.json()) as any;
    assert.equal(regJson.success, true);
    assert.equal(regJson.data.platform, "ANDROID");
    assert.equal(regJson.data.isActive, true);
    assert.equal(deviceTokens.get(token)?.isActive, true);

    // 2. Remove device token
    const delRes = await fetch(`${baseUrl}/api/v1/mobile/device-token?token=${encodeURIComponent(token)}`, {
      method: "DELETE",
      headers,
    });
    assert.equal(delRes.status, 200);
    const delJson = (await delRes.json()) as any;
    assert.equal(delJson.success, true);
    assert.equal(deviceTokens.get(token)?.isActive, false);

    // 3. Presign upload
    const presignRes = await fetch(`${baseUrl}/api/v1/mobile/uploads/presign`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        fileName: "test-receipt.png",
        contentType: "image/png",
        folder: "slips",
        fileSizeBytes: 128,
      }),
    });
    assert.equal(presignRes.status, 200);
    const presignJson = (await presignRes.json()) as any;
    assert.equal(presignJson.success, true);
    assert.ok(presignJson.data?.uploadUrl);
    assert.ok(presignJson.data?.key);
    assert.equal(typeof presignJson.data?.expiresIn, "number");

    // 4. Perform full upload to the returned local uploadUrl
    const uploadTarget = presignJson.data.uploadUrl.startsWith("http")
      ? presignJson.data.uploadUrl
      : `${baseUrl}${presignJson.data.uploadUrl}`;
    const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
    const putRes = await fetch(uploadTarget, {
      method: "PUT",
      headers: {
        "Content-Type": "image/png",
        "x-user-id": "mobile-user-1",
        "x-user-role": "EMPLOYEE",
      },
      body: pngBytes,
    });
    assert.equal(putRes.status, 200);
    const putJson = (await putRes.json()) as any;
    assert.equal(putJson.success, true);

    // Clean up local uploaded file if written to disk
    const localFile = path.resolve(process.cwd(), "public/uploads", presignJson.data.key);
    assert.deepEqual(fs.readFileSync(localFile), pngBytes);
    if (fs.existsSync(localFile)) {
      fs.rmSync(localFile, { force: true });
    }
  } finally {
    server.close();
  }
});
