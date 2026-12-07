// Child process used by the components upgrade tests:
//   node --import tsx component-upgrade-worker.mjs <job.json>
//
// Installs one candidate in its own process, computing the effective lock from the shipped
// lock and the candidate in the job. The parent uses it to commit a higher version while
// another upgrade is paused between resolution and its install lock (the two-daemon race).
// The outcome is written as JSON to the job's result file.
import { readFileSync, writeFileSync } from "node:fs";

const job = JSON.parse(readFileSync(process.argv[2], "utf8"));

const { installComponent } = await import("../../src/components/install.ts");
const { readLock } = await import("../../src/components/lock.ts");
const { effectiveFromCandidate } = await import("../../src/components/candidate.ts");

const platform = { platform: process.platform, arch: process.arch, musl: false };
const env = { env: job.envVars, runtimeRoot: job.runtimeRoot, lockPath: job.lockPath, platform };
const shipped = readLock(job.lockPath);
const effective = effectiveFromCandidate(shipped, job.candidate, platform);
if (!effective) throw new Error("the child candidate does not apply to this platform");

const status = await installComponent("graphify", {
  env,
  lock: effective.lock,
  candidate: job.candidate,
  expectedLockHash: effective.lockHash,
  hooks: {
    retryDelaysMs: [0, 0, 0],
    timeoutMs: 2_000,
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
  },
});
writeFileSync(job.resultFile, `${JSON.stringify(status)}\n`);
