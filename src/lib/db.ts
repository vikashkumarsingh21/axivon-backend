import { AsyncLocalStorage } from "node:async_hooks";
import { createRequire } from "node:module";
import type { PrismaClient } from "@prisma/client";
import { DB_CONFIG } from "../config/runtime";

type DbInstance = {
  client: PrismaClient;
  close: () => Promise<void>;
};

export type PrismaClientFactory = (databaseUrl: string) => DbInstance;

type RequestDbContext = {
  instance: DbInstance | null;
  pendingTasks: Promise<unknown>[];
};

const requestDbStorage = new AsyncLocalStorage<RequestDbContext>();
let registeredFactory: PrismaClientFactory | null = null;

declare global {
  // eslint-disable-next-line no-var
  var prismaGlobal: PrismaClient | undefined;
}

/**
 * Registers the runtime-specific PrismaClient factory.
 * - Worker entrypoint (`src/worker.ts`) registers `@prisma/client/wasm` + `@prisma/adapter-neon`.
 * - Node entrypoint (`src/server.ts`) registers `@prisma/client`.
 */
export function registerPrismaClientFactory(factory: PrismaClientFactory): void {
  registeredFactory = factory;
}

function getRequiredDatabaseUrl(): string {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error(
      "DATABASE_URL is not configured. Add it to .env / .dev.vars for local dev or run `npx wrangler secret put DATABASE_URL` for production."
    );
  }
  return url;
}

function createNodeFallbackClient(): PrismaClient {
  if (globalThis.prismaGlobal) {
    return globalThis.prismaGlobal;
  }

  if (typeof __filename === "undefined" || !__filename) {
    throw new Error(
      "Worker PrismaClient factory has not been registered before accessing db."
    );
  }

  const nodeRequire = createRequire(__filename);
  const { PrismaClient: NodePrismaClient } = nodeRequire("@prisma/client") as {
    PrismaClient: new (options?: any) => PrismaClient;
  };

  const client = new NodePrismaClient({
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
  });

  if (process.env.NODE_ENV !== "production") {
    globalThis.prismaGlobal = client;
  }
  return client;
}

function getActivePrismaClient(): PrismaClient {
  const store = requestDbStorage.getStore();
  if (store) {
    if (!store.instance) {
      if (!registeredFactory) {
        throw new Error("Worker PrismaClient factory has not been registered.");
      }
      store.instance = registeredFactory(getRequiredDatabaseUrl());
    }
    return store.instance.client;
  }

  if (globalThis.prismaGlobal) {
    return globalThis.prismaGlobal;
  }

  if (registeredFactory) {
    const instance = registeredFactory(getRequiredDatabaseUrl());
    globalThis.prismaGlobal = instance.client;
    return instance.client;
  }

  return createNodeFallbackClient();
}

/**
 * Registers a fire-and-forget async task (such as view/click count increments)
 * so the Worker awaits it inside `ctx.waitUntil` before closing the Neon pool.
 */
export function registerBackgroundTask(task: Promise<unknown>): void {
  const store = requestDbStorage.getStore();
  if (store) {
    store.pendingTasks.push(task);
    return;
  }
  task.catch(() => {});
}

/**
 * Executes a Cloudflare Worker invocation with an isolated, lazily-created
 * Prisma + Neon connection pool that is closed cleanly after the request finishes.
 */
export async function runWithRequestDb<T>(
  ctx: ExecutionContext | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const holder: RequestDbContext = { instance: null, pendingTasks: [] };
  try {
    return await requestDbStorage.run(holder, fn);
  } finally {
    const hasBackgroundWork = holder.pendingTasks.length > 0;
    const cleanup = (async () => {
      if (holder.pendingTasks.length > 0) {
        let deadline: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            (async () => {
              while (holder.pendingTasks.length) await Promise.allSettled(holder.pendingTasks.splice(0));
            })(),
            new Promise<void>(resolve => {
              deadline = setTimeout(() => {
                console.warn("[Worker] Background task deadline exceeded.");
                resolve();
              }, DB_CONFIG.WAIT_UNTIL_TIMEOUT_MS);
            }),
          ]);
        } finally {
          if (deadline) clearTimeout(deadline);
        }
      }
      if (holder.instance) {
        await holder.instance.close().catch((err) => {
          console.warn("[DB Pool Cleanup Warning]:", err?.message || err);
        });
      }
    })();

    if (holder.instance || hasBackgroundWork) {
      if (ctx && typeof ctx.waitUntil === "function") {
        ctx.waitUntil(cleanup);
      } else {
        await cleanup;
      }
    }
  }
}

export const db: PrismaClient = new Proxy({} as PrismaClient, {
  get(_target, prop, receiver) {
    const client = getActivePrismaClient();
    const value = Reflect.get(client as object, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});

export const prisma = db;
export default db;
