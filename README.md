# Axivon Backend

Express + Prisma (Neon PostgreSQL) API running on Cloudflare Workers (`https://api.axivontech.in`).

## Scripts
- `npm run dev` — Start local Cloudflare Worker (`http://127.0.0.1:8787`) via `wrangler dev`.
- `npm run dev:node` — Start Node.js dev server (`tsx watch src/server.ts`).
- `npm run deploy` — Deploy to Cloudflare Workers (`wrangler deploy`).
- `npx wrangler deploy --dry-run` — Build the deployed Worker bundle locally without uploading it.
- `npm run typecheck` — Run `npx tsc --noEmit`.
- `npx prisma generate` — Regenerate Prisma client.
- `npx prisma migrate deploy` — Apply pending migrations to Neon PostgreSQL.

## Key Config & Runtime Modules
- `src/config/runtime.ts` — Centralized auth, rate-limit, DB `waitUntil` timeout, and CORS defaults.
- `src/lib/http/request.ts` — Shared request IP extraction (`getClientIp`).
- `src/lib/db.ts` — Per-request Neon/Prisma lifecycle with bounded `ctx.waitUntil` cleanup.
- `src/middleware/rateLimit.ts` & `src/lib/rate-limit.ts` — Worker-safe lazy-GC rate limiters (no global `setInterval`).
- `wrangler.toml` — Worker bindings, production variables, and cron triggers. Cloudflare applies CPU and request limits from the account's Workers plan.

See [../docs/DEVELOPMENT_AND_DEPLOYMENT.md](../docs/DEVELOPMENT_AND_DEPLOYMENT.md) for full setup, environment variable names, and deployment steps.
