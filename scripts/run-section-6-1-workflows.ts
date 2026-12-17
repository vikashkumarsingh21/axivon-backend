import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

/**
 * Section 6.1 End-to-End Acceptance Workflow Runner.
 * Runs all 5 acceptance workflows end-to-end:
 *  1. Partner lifecycle
 *  2. Payment lifecycle
 *  3. Internship lifecycle
 *  4. Android release
 *  5. Deployment and presentation
 */
const backendRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(backendRoot, "..");
const tsxBin = path.join(backendRoot, "node_modules/.bin/tsx.cmd");

function runStep(name: string, cmd: string, args: string[], cwd: string) {
  const t0 = performance.now();
  execFileSync(cmd, args, { cwd, stdio: "inherit", shell: true });
  const ms = Math.round(performance.now() - t0);
  console.log(`[6.1 PASS] ${name} (${ms}ms)`);
}

console.log("=== Section 6.1 End-to-End Acceptance Workflows ===");

// 1. Partner lifecycle: application -> reapplication -> onboarding gates -> completed broker drafts/routes
runStep(
  "Workflow 1: Partner lifecycle",
  tsxBin,
  [
    "--test",
    "tests/iss-05-partner-reapplication.test.ts",
    "tests/iss-01-partner-onboarding-gate.test.ts",
    "tests/iss-08-broker-drafts-concurrency.test.ts",
  ],
  backendRoot,
);

// 2. Payment lifecycle: onboarding fee concurrency + Worker webhook raw bytes + duplicate/delayed/out-of-order
runStep(
  "Workflow 2: Payment lifecycle",
  tsxBin,
  [
    "--test",
    "tests/iss-03-payment-concurrency.test.ts",
    "tests/rsk-04-webhook-raw-bytes.test.ts",
  ],
  backendRoot,
);

// 3. Internship lifecycle: Unicode offer PDF -> delivery/storage states -> COMPLETED recovery -> blocked writes
runStep(
  "Workflow 3: Internship lifecycle",
  tsxBin,
  [
    "--test",
    "tests/iss-07-unicode-offer-pdf.test.ts",
    "tests/iss-06-offer-letter-states.test.ts",
    "tests/iss-09-completed-intern-recovery.test.ts",
  ],
  backendRoot,
);

// 4. Android release: production entry & applicationId separation + mobile device/upload/integrity contracts
runStep(
  "Workflow 4: Android release",
  tsxBin,
  [
    "--test",
    "tests/iss-02-mobile-contract.test.ts",
    "tests/iss-04-integrity-nonce.test.ts",
  ],
  backendRoot,
);
runStep(
  "Workflow 4b: Capacitor production entry & applicationId check",
  "node",
  ["scripts/verify-prod-entry.mjs"],
  path.join(repoRoot, "axivon-app"),
);

// 5. Deployment and presentation: cookies, RBAC, rate limit, scheduler idempotency, loud content fallback, NFR-06/07
runStep(
  "Workflow 5: Deployment & presentation (backend NFRs)",
  tsxBin,
  [
    "--test",
    "tests/nfr-01-session-cookies.test.ts",
    "tests/nfr-02-rbac-matrix.test.ts",
    "tests/nfr-04-05-06-07-10-audit.test.ts",
    "tests/rsk-06-distributed-rate-limit.test.ts",
    "tests/rsk-10-scheduled-idempotency.test.ts",
  ],
  backendRoot,
);
runStep(
  "Workflow 5b: Frontend build content-fallback guard",
  tsxBin,
  ["--test", "tests/rsk-09-content-fallback.test.ts"],
  path.join(repoRoot, "axivon-frontend"),
);

assert.ok(fs.existsSync(path.join(repoRoot, "docs/architecture/CANONICAL_PATHS_AND_DEPRECATIONS.md")));
console.log("=== ALL 5 SECTION 6.1 ACCEPTANCE WORKFLOWS PASSED ===");
