// Candidate locks (#280 §4): schema, hash-keyed atomic files, the monotonic floor, and the effective
// lock built from shipped Python plus candidate wheels. These are pure file/derivation tests: no
// installer, no network.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  aboveFloor,
  activeCandidate,
  candidateDir,
  candidateFile,
  CANDIDATE_SCHEMA_VERSION,
  effectiveFromCandidate,
  listCandidateHashes,
  parseCandidate,
  pruneCandidates,
  readCandidateFile,
  writeCandidate,
  type CandidateLock,
} from "../../src/components/candidate.js";
import { lockHash, type GraphifyLock, type LockFile } from "../../src/components/lock.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nema-candidate-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sha = (char: string) => char.repeat(64);
const wheel = (file: string, char = "a"): LockFile => ({ file, url: `https://files.example/${file}`, sha256: sha(char), size: 1000 });
const python = { file: "cpython.tar.gz", url: "https://python.example/cpython.tar.gz", sha256: sha("b"), size: 9_000, format: "tar.gz" as const };
const platform = { platform: process.platform, arch: process.arch, musl: false };
const key = `${platform.platform}-${platform.arch}`;

function shippedLock(): GraphifyLock {
  return {
    schemaVersion: 1,
    graphifyy: "0.9.95",
    python: "3.14.10",
    cpythonRelease: "20261123",
    targets: { [key]: { python, wheels: [wheel("graphifyy-0.9.95-py3-none-any.whl", "c"), wheel("networkx-3.6.1-py3-none-any.whl", "d")] } },
  };
}

function candidate(overrides: Partial<CandidateLock> = {}): CandidateLock {
  return {
    schemaVersion: CANDIDATE_SCHEMA_VERSION,
    component: "graphify",
    graphifyy: "0.9.118",
    resolvedAt: "2026-12-04T00:00:00.000Z",
    source: "https://pypi.org/pypi/graphifyy/json",
    python: "3.14.10",
    targets: { [key]: { wheels: [wheel("graphifyy-0.9.118-py3-none-any.whl", "e"), wheel("networkx-3.7.0-py3-none-any.whl", "f")] } },
    ...overrides,
  };
}

const effectiveHash = (value: CandidateLock) => {
  const effective = effectiveFromCandidate(shippedLock(), value, platform)!;
  return effective.lockHash;
};

describe("candidate schema", () => {
  test("round-trips a valid candidate and normalizes wheel entries", () => {
    const parsed = parseCandidate(JSON.stringify(candidate()));
    expect(parsed).toMatchObject({ component: "graphify", graphifyy: "0.9.118", python: "3.14.10" });
    expect(parsed.targets[key]!.wheels.map((entry) => entry.file)).toEqual(["graphifyy-0.9.118-py3-none-any.whl", "networkx-3.7.0-py3-none-any.whl"]);
  });

  test("rejects an unknown schema or component, malformed wheels and unsafe target keys", () => {
    expect(() => parseCandidate(JSON.stringify(candidate({ schemaVersion: 2 as 1 })))).toThrow(/schemaVersion/);
    expect(() => parseCandidate(JSON.stringify(candidate({ component: "other" as "graphify" })))).toThrow(/another component/);
    expect(() => parseCandidate(JSON.stringify({ ...candidate(), targets: { "../x": { wheels: [wheel("a.whl")] } } }))).toThrow(/unsafe target key/);
    expect(() => parseCandidate(JSON.stringify({ ...candidate(), targets: { [key]: { wheels: [{ ...wheel("a.txt") }] } } }))).toThrow(/not a \.whl/);
    expect(() => parseCandidate("null")).toThrow();
  });

  test("a malformed file reads as absent instead of bricking the component", () => {
    const file = candidateFile(root, sha("1"));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{not json");
    expect(readCandidateFile(file)).toBeNull();
    expect(activeCandidate({ root, shipped: shippedLock(), platform, activeHash: sha("1") })).toBeNull();
  });
});

describe("candidate files", () => {
  test("are named by effective lock hash and written atomically", async () => {
    const value = candidate();
    const hash = effectiveHash(value);
    const file = await writeCandidate(root, value, hash);
    expect(file).toBe(path.join(candidateDir(root), `${hash}.json`));
    expect(readFileSync(file, "utf8")).toContain('"graphifyy": "0.9.118"');
    expect(readdirSync(candidateDir(root)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(listCandidateHashes(root)).toEqual([hash]);
  });

  test("pruning keeps only the hashes named and never fails on an absent directory", async () => {
    const one = effectiveHash(candidate());
    const other = effectiveHash(candidate({ graphifyy: "0.9.119" }));
    await writeCandidate(root, candidate(), one);
    await writeCandidate(root, candidate({ graphifyy: "0.9.119" }), other);
    await pruneCandidates(root, [other]);
    expect(listCandidateHashes(root)).toEqual([other]);
    await pruneCandidates(path.join(root, "missing"), []);
  });
});

describe("effective lock", () => {
  test("substitutes the candidate's wheels and keeps the shipped Python", () => {
    const effective = effectiveFromCandidate(shippedLock(), candidate(), platform)!;
    expect(effective.target.python).toEqual(python);
    expect(effective.target.wheels.map((entry) => entry.file)).toEqual(["graphifyy-0.9.118-py3-none-any.whl", "networkx-3.7.0-py3-none-any.whl"]);
    expect(effective.lock.graphifyy).toBe("0.9.118");
    expect(effective.lock.python).toBe("3.14.10");
    expect(effective.lockHash).toBe(lockHash(effective.target));
    expect(effective.candidate?.graphifyy).toBe("0.9.118");
  });

  test("does not apply when the Python binding or the platform target differs", () => {
    expect(effectiveFromCandidate(shippedLock(), candidate({ python: "3.11.18" }), platform)).toBeNull();
    expect(effectiveFromCandidate(shippedLock(), candidate({ targets: {} }), platform)).toBeNull();
  });
});

describe("active candidate and floor", () => {
  test("only a candidate whose hash is the active tree's, and above the pin, is in effect", async () => {
    const value = candidate();
    const hash = effectiveHash(value);
    await writeCandidate(root, value, hash);
    expect(activeCandidate({ root, shipped: shippedLock(), platform, activeHash: hash })).toMatchObject({ lockHash: hash, graphifyy: "0.9.118" });
    expect(activeCandidate({ root, shipped: shippedLock(), platform, activeHash: sha("0") })).toBeNull();
    // A later Nema pin that catches up makes the file inert.
    expect(activeCandidate({ root, shipped: { ...shippedLock(), graphifyy: "0.9.118" }, platform, activeHash: hash })).toBeNull();
  });

  test("the floor compares strictly with the shipped pin, so a retry of the same version is allowed", () => {
    expect(aboveFloor("0.9.118", shippedLock())).toBe(true);
    expect(aboveFloor("0.9.95", shippedLock())).toBe(false);
    expect(aboveFloor("0.9.94", shippedLock())).toBe(false);
    // The same version can be resolved again after a failed attempt: nothing remembers the failure.
    expect(effectiveHash(candidate({ graphifyy: "0.9.118" }))).toBe(effectiveHash(candidate({ graphifyy: "0.9.118" })));
  });

  test("a candidate whose file name no longer matches its wheels is not in effect", async () => {
    const value = candidate();
    const wrongHash = effectiveHash(candidate({ graphifyy: "0.9.119", targets: { [key]: { wheels: [wheel("graphifyy-0.9.119-py3-none-any.whl", "9")] } } }));
    await writeCandidate(root, value, wrongHash);
    expect(activeCandidate({ root, shipped: shippedLock(), platform, activeHash: wrongHash })).toBeNull();
  });
});
