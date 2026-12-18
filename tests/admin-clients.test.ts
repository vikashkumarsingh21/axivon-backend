import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.NODE_ENV = "test";
process.env.SESSION_SECRET = "test_session_secret_for_admin_clients_123456";

const adminUserRecord = {
  id: "admin-1",
  name: "Admin Profile",
  email: "admin@axivontech.in",
  status: "ACTIVE",
  createdAt: new Date("2026-12-01T00:00:00Z"),
  userRoles: [{ role: { name: "ADMIN", rolePermissions: [] } }],
};

const storedClients: any[] = [
  {
    id: "cli_1",
    fullName: "Aarav Tech Lead",
    companyName: "Aarav Systems",
    email: "aarav@client.example",
    phone: "+919876543210",
    source: "MANUAL_ADMIN",
    status: "ACTIVE",
    createdAt: new Date("2026-12-17T10:00:00Z"),
    updatedAt: new Date("2026-12-17T10:00:00Z"),
    createdByUser: { id: "admin-1", name: "Admin Profile", email: "admin@axivontech.in", avatarUrl: null },
    projects: [
      {
        id: "prj_1",
        title: "Aarav SaaS Build",
        serviceType: "WEB_DEV",
        status: "IN_PROGRESS",
        quotedAmount: 150000,
        currency: "INR",
        createdAt: new Date("2026-12-17T10:05:00Z"),
        milestones: [],
        paymentRequests: [],
        contracts: [],
      },
    ],
    notes: [],
    activityLogs: [],
    emailLogs: [],
    _count: {
      projects: 1,
      notes: 0,
      activityLogs: 0,
    },
  },
];

const txHandlers = {
  client: {
    create: async ({ data }: any) => {
      const created = {
        id: `cli_${storedClients.length + 1}`,
        ...data,
        createdAt: new Date(),
        updatedAt: new Date(),
        createdByUser: adminUserRecord,
        projects: [],
        notes: [],
        activityLogs: [],
        emailLogs: [],
        _count: { projects: 0, notes: 0, activityLogs: 0 },
      };
      storedClients.unshift(created);
      return created;
    },
  },
  project: {
    create: async ({ data }: any) => {
      const proj = { id: `prj_${Date.now()}`, ...data, createdAt: new Date(), milestones: [], paymentRequests: [], contracts: [] };
      const client = storedClients.find((c) => c.id === data.clientId);
      if (client) {
        client.projects.push(proj);
        client._count.projects = client.projects.length;
      }
      return proj;
    },
  },
  clientNote: {
    create: async ({ data }: any) => {
      const note = { id: `cnote_${Date.now()}`, ...data, createdAt: new Date(), author: adminUserRecord };
      const client = storedClients.find((c) => c.id === data.clientId);
      if (client) {
        client.notes.push(note);
        client._count.notes = client.notes.length;
      }
      return note;
    },
  },
  clientActivityLog: {
    create: async ({ data }: any) => ({ id: `clog_${Date.now()}`, ...data, createdAt: new Date() }),
  },
};

(globalThis as any).prismaGlobal = {
  user: {
    findUnique: async ({ where }: any) => (where?.id === adminUserRecord.id ? adminUserRecord : null),
  },
  client: {
    findMany: async () => storedClients,
    count: async ({ where }: any = {}) => {
      if (!where) return storedClients.length;
      if (where.source?.in) return storedClients.filter((c) => where.source.in.includes(c.source)).length;
      if (typeof where.source === "string") return storedClients.filter((c) => c.source === where.source).length;
      return storedClients.length;
    },
    findUnique: async ({ where }: any) => storedClients.find((c) => c.id === where?.id) || null,
  },
  $transaction: async <T>(fn: (tx: typeof txHandlers) => Promise<T>): Promise<T> => fn(txHandlers),
};

import { app } from "../src/app";

async function startServer() {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Server failed to bind");
  return { server, baseUrl: `http://127.0.0.1:${addr.port}` };
}

test("Admin /clients list, creation with initial project/note, and detail dossier return expected _count and pagination", async () => {
  const { server, baseUrl } = await startServer();
  const headers = {
    "Content-Type": "application/json",
    "x-user-id": "admin-1",
    "x-user-role": "ADMIN",
  };

  try {
    const listRes = await fetch(`${baseUrl}/api/v1/admin/clients?page=1&limit=15&source=DIRECT`, { headers });
    assert.equal(listRes.status, 200);
    const listJson: any = await listRes.json();
    assert.equal(listJson.success, true);
    assert.equal(listJson.data.length, 1);
    assert.equal(listJson.data[0]._count.projects, 1);
    assert.equal(listJson.pagination.sourceCounts.all, 1);
    assert.equal(listJson.pagination.sourceCounts.direct, 1);

    const createRes = await fetch(`${baseUrl}/api/v1/admin/clients`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        fullName: "Meera Kapoor",
        email: "meera@kapoor.example",
        phone: "+919988776655",
        companyName: "Kapoor Retail",
        source: "MANUAL_ADMIN",
        status: "QUALIFIED",
        createProject: true,
        serviceType: "MOBILE_APP",
        projectTitle: "Kapoor Store App",
        quotedAmount: 200000,
        notes: "Initial discovery completed",
      }),
    });
    assert.equal(createRes.status, 201);
    const createJson: any = await createRes.json();
    assert.equal(createJson.success, true);
    assert.equal(createJson.data.projects.length, 1);
    assert.equal(createJson.data.notes.length, 1);

    const detailRes = await fetch(`${baseUrl}/api/v1/admin/clients/${createJson.data.id}`, { headers });
    assert.equal(detailRes.status, 200);
    const detailJson: any = await detailRes.json();
    assert.equal(detailJson.success, true);
    assert.equal(detailJson.data.projects.length, 1);
    assert.ok(Array.isArray(detailJson.data.emailLogs));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
