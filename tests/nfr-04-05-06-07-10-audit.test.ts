import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

process.env.NODE_ENV = "test";

(globalThis as any).prismaGlobal = {
  brokerProfile: {
    count: async () => 12,
  },
};

import { getPartnerOnboardingSummary } from "../src/lib/partners/onboarding";
import { generateCsv } from "../src/lib/bi/csv-export";

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

test("NFR-04 & NFR-05: CSV formula escaping and p50/p95 latency benchmarks", async () => {
  // NFR-04 / MOD-21: CSV formula injection escaping
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    name: i === 0 ? "=CMD|' /C calc'!A0" : i === 1 ? "+SUM(A1:A2)" : `User ${i}`,
    email: `user${i}@axivontech.in`,
  }));

  const csvTimings: number[] = [];
  let lastCsv = "";
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    lastCsv = generateCsv(rows, [
      { header: "Name", accessor: (r) => r.name },
      { header: "Email", accessor: (r) => r.email },
    ]);
    csvTimings.push(performance.now() - t0);
  }
  csvTimings.sort((a, b) => a - b);
  assert.ok(lastCsv.includes("'=CMD|' /C calc'!A0"));
  assert.ok(lastCsv.includes("'+SUM(A1:A2)"));
  assert.ok(percentile(csvTimings, 95) < 250, `CSV p95 too high: ${percentile(csvTimings, 95)}ms`);

  // NFR-05: Partner summary DB-side aggregate p50/p95
  const summaryTimings: number[] = [];
  for (let i = 0; i < 25; i++) {
    const t0 = performance.now();
    await getPartnerOnboardingSummary();
    summaryTimings.push(performance.now() - t0);
  }
  summaryTimings.sort((a, b) => a - b);
  assert.ok(
    percentile(summaryTimings, 95) < 100,
    `Summary p95 too high: ${percentile(summaryTimings, 95)}ms`,
  );
});

test("NFR-06 & NFR-07: accessibility attributes and matte neutral visual design rules", () => {
  const repoRoot = path.resolve(__dirname, "../..");

  // NFR-07: No glossy/glass/neon CSS rules; matte overrides present
  const cssFiles = [
    path.join(repoRoot, "axivon-frontend/src/app/globals.css"),
    path.join(repoRoot, "axivon-frontend/src/components/intern/workspace.module.css"),
    path.join(repoRoot, "axivon-app/src/styles/app.css"),
  ];
  for (const file of cssFiles) {
    const css = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(css, /backdrop-filter\s*:\s*blur/i, `${file} must not use blur glass`);
    assert.doesNotMatch(css, /\bneon\b|shimmer/i, `${file} must not use neon/shimmer`);
  }
  const globalsCss = fs.readFileSync(cssFiles[0], "utf8");
  assert.match(globalsCss, /backdrop-filter:\s*none;/);

  // NFR-06: Key portal components include aria/role semantics
  const a11yTargets = [
    path.join(repoRoot, "axivon-frontend/src/components/broker/PartnerOnboardingGate.tsx"),
    path.join(repoRoot, "axivon-frontend/src/components/mobile/MobileShell.tsx"),
    path.join(repoRoot, "axivon-frontend/src/components/intern/InternWorkspace.tsx"),
  ];
  for (const file of a11yTargets) {
    const src = fs.readFileSync(file, "utf8");
    assert.match(src, /aria-|role=/, `${file} should include ARIA/role accessibility attributes`);
  }
});
