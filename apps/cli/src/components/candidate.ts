// Candidate locks: the user-level record of one upgrade resolution (#280). A candidate is written as
// `<effective lock hash>.json` before any component download, but it is never *in effect* by itself:
// which candidate is in effect is derived from the component store's pointer (the active tree's lock
// hash). Activation is the commit point, so a candidate file cannot disturb the working tree, and a
// crashed or cancelled attempt leaves at most an orphan file.
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  lockHash,
  lockTarget,
  parseLockFile,
  totalBytes,
  type GraphifyLock,
  type LockFile,
  type LockTarget,
  type PlatformInfo,
} from "./lock.js";
import { compareVersions, releaseVersion } from "./version.js";

const LOCK_HASH = /^[a-f0-9]{64}$/;

export const CANDIDATE_SCHEMA_VERSION = 1;

export type CandidateTarget = { wheels: LockFile[] };

export type CandidateLock = {
  schemaVersion: typeof CANDIDATE_SCHEMA_VERSION;
  component: "graphify";
  graphifyy: string;
  resolvedAt: string;
  /** The exact metadata URL the hashes came from. */
  source: string;
  /** The bundled Python the resolution was made against; a candidate is inert when it no longer matches. */
  python: string;
  targets: Record<string, CandidateTarget>;
};

/** `<runtimeRoot>/graphify/update-locks/`. */
export function candidateDir(root: string): string {
  return path.join(root, "update-locks");
}

export function candidateFile(root: string, hash: string): string {
  if (!LOCK_HASH.test(hash)) throw new Error(`Not a lock-hash: ${hash}`);
  return path.join(candidateDir(root), `${hash}.json`);
}

function isSafeTargetKey(key: string): boolean {
  return /^[a-z0-9]+-[a-z0-9_]+$/.test(key);
}

/** Parse and validate a candidate. Throws on anything the installer could not act on. */
export function parseCandidate(text: string): CandidateLock {
  const raw = JSON.parse(text) as Partial<CandidateLock> | null;
  if (!raw || typeof raw !== "object") throw new Error("Candidate lock is not an object");
  if (raw.schemaVersion !== CANDIDATE_SCHEMA_VERSION) throw new Error("Candidate lock has an unknown schemaVersion");
  if (raw.component !== "graphify") throw new Error("Candidate lock names another component");
  if (typeof raw.graphifyy !== "string" || raw.graphifyy.trim() === "") throw new Error("Candidate lock has no graphifyy version");
  if (releaseVersion(raw.graphifyy) === null) throw new Error("Candidate lock has an unparseable graphifyy version");
  if (typeof raw.python !== "string" || raw.python.trim() === "") throw new Error("Candidate lock has no python version");
  if (typeof raw.source !== "string" || !/^https?:\/\//.test(raw.source)) throw new Error("Candidate lock has no source URL");
  if (typeof raw.resolvedAt !== "string" || Number.isNaN(Date.parse(raw.resolvedAt))) throw new Error("Candidate lock has no resolvedAt timestamp");
  if (!raw.targets || typeof raw.targets !== "object" || Array.isArray(raw.targets)) throw new Error("Candidate lock has no targets");
  const targets: Record<string, CandidateTarget> = {};
  for (const [key, value] of Object.entries(raw.targets)) {
    if (!isSafeTargetKey(key)) throw new Error(`Candidate lock has an unsafe target key: ${key}`);
    const wheels = (value as { wheels?: unknown } | null)?.wheels;
    if (!Array.isArray(wheels) || wheels.length === 0) throw new Error(`Candidate target ${key} has no wheels`);
    const parsed = wheels.map((wheel, index) => parseLockFile(wheel, `${key} wheel ${index}`));
    if (!parsed.every((wheel) => wheel.file.endsWith(".whl"))) throw new Error(`Candidate target ${key} lists a file that is not a .whl`);
    const names = parsed.map((wheel) => wheel.file);
    if (new Set(names).size !== names.length) throw new Error(`Candidate target ${key} repeats a file name`);
    targets[key] = { wheels: parsed };
  }
  return {
    schemaVersion: CANDIDATE_SCHEMA_VERSION,
    component: "graphify",
    graphifyy: raw.graphifyy,
    resolvedAt: raw.resolvedAt,
    source: raw.source,
    python: raw.python,
    targets,
  };
}

/** A candidate file, or null when it is missing, unreadable or invalid. User state never bricks the component. */
export function readCandidateFile(file: string): CandidateLock | null {
  try {
    return parseCandidate(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** A candidate takes effect only while it is above the shipped pin: the baseline only moves up. */
export function aboveFloor(version: string, shipped: GraphifyLock): boolean {
  return compareVersions(version, shipped.graphifyy) > 0;
}

export function candidateAboveFloor(candidate: CandidateLock, shipped: GraphifyLock): boolean {
  return aboveFloor(candidate.graphifyy, shipped);
}

export type EffectiveLock = {
  /** The shipped lock with the candidate's wheels substituted for this platform. */
  lock: GraphifyLock;
  target: LockTarget;
  lockHash: string;
  totalBytes: number;
  graphifyy: string;
  candidate?: CandidateLock;
  candidatePath?: string;
};

/**
 * The effective lock a candidate would install: shipped Python and shipped lock metadata, with the
 * current platform's wheels replaced by the candidate's. Null when the candidate cannot apply here
 * (another Python line, no target for this platform, or a hash that does not match its file name).
 */
export function effectiveFromCandidate(shipped: GraphifyLock, candidate: CandidateLock, platform: PlatformInfo): EffectiveLock | null {
  if (candidate.python !== shipped.python) return null;
  const key = `${platform.platform}-${platform.arch}`;
  const shippedTarget = lockTarget(shipped, key);
  if (!shippedTarget) return null;
  const candidateTarget = candidate.targets[key];
  if (!candidateTarget) return null;
  const target: LockTarget = { python: shippedTarget.python, wheels: candidateTarget.wheels };
  const lock: GraphifyLock = {
    ...shipped,
    graphifyy: candidate.graphifyy,
    targets: { ...shipped.targets, [key]: { python: target.python, wheels: target.wheels } },
  };
  return {
    lock,
    target,
    lockHash: lockHash(target),
    totalBytes: totalBytes(target),
    graphifyy: candidate.graphifyy,
    candidate,
  };
}

export type ActiveEffective = EffectiveLock & { candidate: CandidateLock; candidatePath: string };

/**
 * The candidate that is actually in effect: the one whose effective hash equals the active tree's
 * lock hash, is valid for this platform/Python, and is still above the shipped pin. Derived from the
 * store, never from a candidate file alone.
 */
export function activeCandidate(args: { root: string; shipped: GraphifyLock; platform: PlatformInfo; activeHash: string | null }): ActiveEffective | null {
  const { root, shipped, platform, activeHash } = args;
  if (!activeHash || !LOCK_HASH.test(activeHash)) return null;
  const file = candidateFile(root, activeHash);
  const candidate = readCandidateFile(file);
  if (!candidate || !candidateAboveFloor(candidate, shipped)) return null;
  const effective = effectiveFromCandidate(shipped, candidate, platform);
  // The file name is the lock hash; a candidate whose wheels no longer hash to it is not the tree
  // the pointer names.
  if (!effective || effective.lockHash !== activeHash) return null;
  return { ...effective, candidate, candidatePath: file };
}

/** Write a candidate atomically (write-then-rename). Returns the path written. */
export async function writeCandidate(root: string, candidate: CandidateLock, expectedHash: string): Promise<string> {
  if (!LOCK_HASH.test(expectedHash)) throw new Error(`Not a lock-hash: ${expectedHash}`);
  const dir = candidateDir(root);
  await mkdir(dir, { recursive: true });
  const file = candidateFile(root, expectedHash);
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(candidate, null, 2)}\n`, { flag: "wx" });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
  return file;
}

/** Whether a candidate file with this hash exists at all (valid, inert or malformed). */
export function candidateFileExists(root: string, hash: string): boolean {
  if (!LOCK_HASH.test(hash)) return false;
  try {
    return statSync(candidateFile(root, hash)).isFile();
  } catch {
    return false;
  }
}

/** Every candidate file name (hash) in the store. */
export function listCandidateHashes(root: string): string[] {
  try {
    return readdirSync(candidateDir(root))
      .map((name) => /^([a-f0-9]{64})\.json$/.exec(name)?.[1])
      .filter((hash): hash is string => hash !== undefined);
  } catch {
    return [];
  }
}

/**
 * Whether a candidate can take effect on this machine: above the shipped pin, bound to the shipped
 * Python line, and carrying a target for this platform (§4).
 */
export function candidateApplies(candidate: CandidateLock, shipped: GraphifyLock, platform: PlatformInfo): boolean {
  if (candidate.python !== shipped.python) return false;
  if (!candidateAboveFloor(candidate, shipped)) return false;
  return effectiveFromCandidate(shipped, candidate, platform) !== null;
}

export type StaleCandidate = { lockHash: string; graphifyy: string; python: string };

/**
 * Candidate files this Nema build can no longer use: a shipped pin that caught up (or passed), a
 * changed bundled Python line, or no target for this platform. §6 leaves deleting them to the user
 * (the next check display offers it), so housekeeping must keep them until that choice is made.
 */
export function staleCandidates(root: string, shipped: GraphifyLock, platform: PlatformInfo): StaleCandidate[] {
  const stale: StaleCandidate[] = [];
  for (const hash of listCandidateHashes(root)) {
    const candidate = readCandidateFile(candidateFile(root, hash));
    if (!candidate || candidateApplies(candidate, shipped, platform)) continue;
    stale.push({ lockHash: hash, graphifyy: candidate.graphifyy, python: candidate.python });
  }
  return stale;
}

/**
 * Housekeeping: remove candidate files that are neither the active candidate nor a retained previous
 * one. Deleting a candidate file is never a prerequisite for revert (the bundled tree is retained),
 * so a failure here is not fatal.
 */
export async function pruneCandidates(root: string, keepHashes: readonly string[]): Promise<void> {
  const keep = new Set(keepHashes);
  for (const hash of listCandidateHashes(root)) {
    if (keep.has(hash)) continue;
    await rm(candidateFile(root, hash), { force: true });
  }
}
