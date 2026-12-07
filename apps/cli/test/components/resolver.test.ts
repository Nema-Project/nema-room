// The pinned-pip upgrade resolver (#280 §5). Every external effect — PyPI metadata, the pip wheel,
// the pip process — is a fake, so these tests exercise report validation and abort behavior without
// pip, downloads or the network.
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { lockHash, type GraphifyLock, type LockFile } from "../../src/components/lock.js";
import { parsePipReport, resolveCandidate, type PipReport, type PipRunInput, type ResolveInput } from "../../src/components/resolver.js";
import { zip } from "./fixtures.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nema-resolver-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const sha = (char: string) => char.repeat(64);
const pylock = (file: string, char: string): LockFile => ({ file, url: `https://python.example/${file}`, sha256: sha(char), size: 9_000 });
const wheel = (file: string, char: string): LockFile => ({ file, url: `https://files.example/${file}`, sha256: sha(char), size: 1_000 });
const platform = { platform: process.platform, arch: process.arch, musl: false };
const key = `${platform.platform}-${platform.arch}`;

const pipPkg = zip([{ name: "pip/__init__.py", body: "# pip\n" }]);
const pipHash = createHash("sha256").update(pipPkg).digest("hex");
const pipLock: LockFile = { file: "pip-26.3-py3-none-any.whl", url: "https://files.example/pip-26.3-py3-none-any.whl", sha256: pipHash, size: pipPkg.length };

function shippedLock(pip: LockFile | null = pipLock): GraphifyLock {
  return {
    schemaVersion: 1,
    graphifyy: "0.9.95",
    python: "3.14.10",
    cpythonRelease: "20261123",
    targets: { [key]: { python: { ...pylock("cpython.tar.gz", "b"), format: "tar.gz" }, wheels: [wheel("graphifyy-0.9.95-py3-none-any.whl", "c")] } },
    ...(pip ? { resolver: { pip } } : {}),
  };
}

const pypiFile = (file: string, sha256 = sha("e"), extra: Record<string, unknown> = {}) => ({
  filename: file,
  url: `https://files.pythonhosted.org/packages/aa/bb/${file}`,
  digests: { sha256 },
  size: 1_000,
  packagetype: "bdist_wheel",
  ...extra,
});

function projectDocs(): Record<string, unknown> {
  return {
    "https://pypi.example/pypi/graphifyy/json": {
      info: { name: "graphifyy", version: "0.9.118", requires_dist: ["networkx==3.7.0"] },
      urls: [pypiFile("graphifyy-0.9.118-py3-none-any.whl")],
    },
    "https://pypi.example/pypi/networkx/3.7.0/json": {
      info: { name: "networkx", version: "3.7.0" },
      urls: [pypiFile("networkx-3.7.0-py3-none-any.whl", sha("f"))],
    },
  };
}

const report = (entries: PipReport["install"]): PipReport => ({ install: entries });
const graphifyyEntry = (overrides: Partial<NonNullable<PipReport["install"]>[number]> = {}) => ({
  download_info: {
    url: "https://files.pythonhosted.org/packages/aa/bb/graphifyy-0.9.118-py3-none-any.whl",
    archive_info: { hashes: { sha256: sha("e") } },
  },
  metadata: { name: "graphifyy", version: "0.9.118" },
  ...overrides,
});
const depEntry = () => ({
  download_info: {
    url: "https://files.pythonhosted.org/packages/aa/bb/networkx-3.7.0-py3-none-any.whl",
    archive_info: { hashes: { sha256: sha("f") } },
  },
  metadata: { name: "networkx", version: "3.7.0" },
});

function input(overrides: Partial<ResolveInput> = {}): ResolveInput {
  return {
    shipped: shippedLock(),
    platform,
    targetVersion: "0.9.118",
    pypiBase: "https://pypi.example",
    env: {},
    activeTree: path.join(root, "active"),
    scratchRoot: root,
    now: () => new Date("2026-12-04T00:00:00.000Z"),
    ...overrides,
  };
}

function deps(overrides: { body?: PipReport; docs?: Record<string, unknown>; pip?: { sha256: string; size: number } } = {}) {
  const fetchJson = vi.fn(async (url: string) => {
    const docs = overrides.docs ?? projectDocs();
    if (!(url in docs)) throw new Error(`unexpected metadata request: ${url}`);
    return docs[url];
  });
  const downloadPip = vi.fn(async (_entry: LockFile, dest: string) => {
    writeFileSync(dest, pipPkg);
    return overrides.pip ?? { sha256: pipHash, size: pipPkg.length };
  });
  const runPip = vi.fn(async ({ reportPath }: PipRunInput) => {
    writeFileSync(reportPath, JSON.stringify(overrides.body ?? report([graphifyyEntry(), depEntry()])));
  });
  return { deps: { fetchJson, downloadPip, runPip, copyDir: vi.fn() }, fetchJson, downloadPip, runPip };
}

describe("parsePipReport", () => {
  test("requires at least one install entry", () => {
    expect(parsePipReport({ install: [graphifyyEntry()] })).toHaveLength(1);
    expect(() => parsePipReport({})).toThrow(/resolved nothing/);
    expect(() => parsePipReport(null)).toThrow(/not an object/);
  });
});

describe("resolveCandidate", () => {
  test("records the validated closure as a candidate and builds the effective lock", async () => {
    const fake = deps();
    const result = await resolveCandidate(input({ deps: fake.deps }));
    expect(fake.runPip).toHaveBeenCalledTimes(1);
    expect(fake.downloadPip).toHaveBeenCalledTimes(1);
    const { candidate, effective } = result;
    expect(candidate).toMatchObject({
      schemaVersion: 1,
      component: "graphify",
      graphifyy: "0.9.118",
      python: "3.14.10",
      source: "https://pypi.example/pypi/graphifyy/json",
      resolvedAt: "2026-12-04T00:00:00.000Z",
    });
    // The graphifyy wheel sorts first; every other wheel by file name.
    expect(candidate.targets[key]!.wheels.map((entry) => entry.file)).toEqual(["graphifyy-0.9.118-py3-none-any.whl", "networkx-3.7.0-py3-none-any.whl"]);
    expect(effective.lock.graphifyy).toBe("0.9.118");
    expect(effective.lock.python).toBe("3.14.10");
    expect(effective.lockHash).toBe(lockHash(effective.target));
    expect(effective.lock.targets[key]).toEqual(effective.target);
  });

  test("passes a single explicit index and a wheel-only dry run to pip", async () => {
    const fake = deps();
    await resolveCandidate(input({ deps: fake.deps }));
    const args = fake.runPip.mock.calls[0]![0].args;
    expect(args).toEqual(expect.arrayContaining(["--dry-run", "--ignore-installed", "--only-binary=:all:", "--report", "graphifyy==0.9.118"]));
    expect(args[args.indexOf("--index-url") + 1]).toBe("https://pypi.example/simple");
  });

  test("aborts when the source metadata states no sha256 for a selected file", async () => {
    const docs = projectDocs() as Record<string, { urls: Array<Record<string, unknown>> }>;
    delete docs["https://pypi.example/pypi/networkx/3.7.0/json"]!.urls[0]!.digests;
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/no sha256/);
  });

  test("aborts when the source now offers a different version than the one confirmed", async () => {
    const docs = projectDocs() as Record<string, { info: { version: string } }>;
    docs["https://pypi.example/pypi/graphifyy/json"]!.info.version = "0.9.120";
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/now offers 0.9.120/);
    expect(fake.runPip).not.toHaveBeenCalled();
  });

  test("refuses a direct URL dependency in the offered metadata before pip can fetch it", async () => {
    const docs = projectDocs() as Record<string, { info: Record<string, unknown> }>;
    docs["https://pypi.example/pypi/graphifyy/json"]!.info.requires_dist = ["evil @ https://evil.example/evil-1.0.tar.gz"];
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/direct URL dependency/);
    // The guard runs before pip: nothing was resolved, downloaded or built.
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("refuses a direct URL dependency a selected dependency's metadata declares", async () => {
    const body = report([graphifyyEntry(), depEntry()]);
    body.install![1]!.metadata = { name: "networkx", version: "3.7.0", requires_dist: ["evil @ https://evil.example/evil-1.0.tar.gz"] };
    await expect(resolveCandidate(input({ deps: deps({ body }).deps }))).rejects.toThrow(/direct URL dependency/);
  });

  test("refuses a transitive direct URL before pip is invoked", async () => {
    const docs = projectDocs() as Record<string, { info: Record<string, unknown> }>;
    docs["https://pypi.example/pypi/networkx/3.7.0/json"]!.info.requires_dist = ["evil @ https://evil.example/evil-1.0.tar.gz"];
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/direct URL dependency/);
    // The pre-pip walk reaches the transitive node's metadata and refuses the graph; pip and its
    // wheel were never fetched or run.
    expect(fake.fetchJson.mock.calls.map(([url]) => url)).toContain("https://pypi.example/pypi/networkx/3.7.0/json");
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("refuses a transitive sdist-only dependency before pip is invoked", async () => {
    const docs = projectDocs() as Record<string, { urls: Array<Record<string, unknown>> }>;
    docs["https://pypi.example/pypi/networkx/3.7.0/json"]!.urls = [pypiFile("networkx-3.7.0.tar.gz", sha("f"), { packagetype: "sdist" })];
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/no wheel|source distribution/);
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("walks a clean all-wheel transitive graph before pip resolves it", async () => {
    const fake = deps();
    const result = await resolveCandidate(input({ deps: fake.deps }));
    expect(fake.fetchJson.mock.calls.map(([url]) => url)).toContain("https://pypi.example/pypi/networkx/3.7.0/json");
    expect(fake.runPip).toHaveBeenCalledTimes(1);
    expect(result.candidate.graphifyy).toBe("0.9.118");
  });

  test("fails closed when a transitive dependency's metadata cannot be fetched", async () => {
    const docs = projectDocs() as Record<string, unknown>;
    delete docs["https://pypi.example/pypi/networkx/3.7.0/json"];
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/unexpected metadata request/);
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("refuses a direct URL behind an `in` marker that applies to this platform before pip is invoked", async () => {
    const docs = projectDocs() as Record<string, { info: Record<string, unknown> }>;
    docs["https://pypi.example/pypi/networkx/3.7.0/json"]!.info.requires_dist = [`evil @ https://evil.example/evil-1.0.tar.gz ; sys_platform in "${process.platform},plan9"`];
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/direct URL dependency/);
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("refuses a transitive sdist behind an `in` marker that applies to this platform before pip is invoked", async () => {
    // PEP 508 `in` containment: sys_platform (left) must be sought INSIDE the literal (right).
    // A reversed test reads this marker as inapplicable, skips the node, and lets pip build the sdist.
    const docs = projectDocs() as Record<string, unknown>;
    const networkx = docs["https://pypi.example/pypi/networkx/3.7.0/json"] as { info: Record<string, unknown> };
    networkx.info.requires_dist = [`extras==1.2.0 ; sys_platform in "${process.platform},plan9"`];
    docs["https://pypi.example/pypi/extras/1.2.0/json"] = {
      info: { name: "extras", version: "1.2.0" },
      urls: [pypiFile("extras-1.2.0.tar.gz", sha("d"), { packagetype: "sdist" })],
    };
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/no wheel|source distribution/);
    // The walk reached the gated node and refused the graph; pip and its wheel never ran.
    expect(fake.fetchJson.mock.calls.map(([url]) => url)).toContain("https://pypi.example/pypi/extras/1.2.0/json");
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("an `in` marker that excludes this platform skips the dependency, and `not in` keeps walking it", async () => {
    const docs = projectDocs() as Record<string, { info: Record<string, unknown> }>;
    docs["https://pypi.example/pypi/graphifyy/json"]!.info.requires_dist = [`networkx==3.7.0 ; sys_platform not in "plan9"`, `skipped==1.0 ; sys_platform in "plan9"`];
    const fake = deps({ docs });
    const result = await resolveCandidate(input({ deps: fake.deps }));
    expect(result.candidate.graphifyy).toBe("0.9.118");
    const urls = fake.fetchJson.mock.calls.map(([url]) => url);
    expect(urls).toContain("https://pypi.example/pypi/networkx/3.7.0/json");
    // `skipped` has no fixture metadata: a walk that wrongly included it would fail closed instead.
    expect(urls.some((url) => url.includes("skipped"))).toBe(false);
  });

  test("refuses an sdist-only dependency behind a requested extra before pip is invoked", async () => {
    // graphifyy asks for networkx[unsafe]; networkx gates a further dependency on that extra. pip
    // resolves the gated node, so the walk must reach it too: without extras propagation it is
    // invisible to the preflight, and pip would fetch (and, but for --only-binary, build) it
    // before Nema ever saw its metadata.
    const docs = projectDocs() as Record<string, unknown>;
    const graphifyy = docs["https://pypi.example/pypi/graphifyy/json"] as { info: Record<string, unknown> };
    graphifyy.info.requires_dist = ["networkx[unsafe]==3.7.0"];
    const networkx = docs["https://pypi.example/pypi/networkx/3.7.0/json"] as { info: Record<string, unknown> };
    networkx.info.requires_dist = [`evilpkg==1.0 ; extra == "unsafe"`];
    docs["https://pypi.example/pypi/evilpkg/1.0/json"] = {
      info: { name: "evilpkg", version: "1.0" },
      urls: [pypiFile("evilpkg-1.0.tar.gz", sha("d"), { packagetype: "sdist" })],
    };
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/no wheel|source distribution/);
    expect(fake.fetchJson.mock.calls.map(([url]) => url)).toContain("https://pypi.example/pypi/evilpkg/1.0/json");
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("refuses a direct URL declared by a dependency behind a requested extra before pip is invoked", async () => {
    const docs = projectDocs() as Record<string, unknown>;
    const graphifyy = docs["https://pypi.example/pypi/graphifyy/json"] as { info: Record<string, unknown> };
    graphifyy.info.requires_dist = ["networkx[unsafe]==3.7.0"];
    const networkx = docs["https://pypi.example/pypi/networkx/3.7.0/json"] as { info: Record<string, unknown> };
    networkx.info.requires_dist = [`evilpkg==1.0 ; extra == "unsafe"`];
    docs["https://pypi.example/pypi/evilpkg/1.0/json"] = {
      info: { name: "evilpkg", version: "1.0", requires_dist: ["evil @ https://evil.example/evil-1.0.tar.gz"] },
      urls: [pypiFile("evilpkg-1.0-py3-none-any.whl", sha("d"))],
    };
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/direct URL dependency/);
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("skips a dependency gated on an extra nobody requested", async () => {
    // The mirror image: an extra that was not requested must not pull its subtree into the walk.
    // evilpkg has no fixture metadata, so a walk that wrongly included it would fail closed.
    const docs = projectDocs() as Record<string, { info: Record<string, unknown> }>;
    docs["https://pypi.example/pypi/networkx/3.7.0/json"]!.info.requires_dist = [`evilpkg==1.0 ; extra == "unsafe"`];
    const fake = deps({ docs });
    const result = await resolveCandidate(input({ deps: fake.deps }));
    expect(result.candidate.graphifyy).toBe("0.9.118");
    expect(fake.fetchJson.mock.calls.map(([url]) => url).some((url) => url.includes("evilpkg"))).toBe(false);
    expect(fake.runPip).toHaveBeenCalledTimes(1);
  });

  test("accepts a quoted string on the left of a marker comparison", async () => {
    // `"linux" == sys_platform` is valid PEP 508; only one side needs to be a variable.
    const docs = projectDocs() as Record<string, { info: Record<string, unknown> }>;
    docs["https://pypi.example/pypi/graphifyy/json"]!.info.requires_dist = [`networkx==3.7.0 ; "${process.platform}" == sys_platform`, `skipped==1.0 ; "plan9" in sys_platform`];
    const fake = deps({ docs });
    const result = await resolveCandidate(input({ deps: fake.deps }));
    expect(result.candidate.graphifyy).toBe("0.9.118");
    const urls = fake.fetchJson.mock.calls.map(([url]) => url);
    expect(urls).toContain("https://pypi.example/pypi/networkx/3.7.0/json");
    expect(urls.some((url) => url.includes("skipped"))).toBe(false);
  });

  test("filters a range by each release's own requires_python, not the latest release's", async () => {
    const docs = projectDocs() as Record<string, unknown>;
    (docs["https://pypi.example/pypi/graphifyy/json"] as { info: Record<string, unknown> }).info.requires_dist = ["somepkg>=1.0"];
    const newest = pypiFile("somepkg-2.0.0-py3-none-any.whl", sha("a"), { requires_python: ">=99.0" });
    const older = pypiFile("somepkg-1.5.0-py3-none-any.whl", sha("d"), { requires_python: ">=3.0" });
    docs["https://pypi.example/pypi/somepkg/json"] = {
      info: { name: "somepkg", version: "2.0.0", requires_python: ">=99.0" },
      urls: [newest],
      releases: { "2.0.0": [newest], "1.5.0": [older] },
    };
    docs["https://pypi.example/pypi/somepkg/1.5.0/json"] = {
      info: { name: "somepkg", version: "1.5.0", requires_python: ">=3.0" },
      urls: [older],
    };
    const body = report([
      graphifyyEntry(),
      {
        download_info: { url: "https://files.pythonhosted.org/packages/aa/bb/somepkg-1.5.0-py3-none-any.whl", archive_info: { hashes: { sha256: sha("d") } } },
        metadata: { name: "somepkg", version: "1.5.0" },
      },
    ]);
    const fake = deps({ docs, body });
    const result = await resolveCandidate(input({ deps: fake.deps }));
    const urls = fake.fetchJson.mock.calls.map(([url]) => url);
    expect(urls).toContain("https://pypi.example/pypi/somepkg/1.5.0/json");
    expect(urls).not.toContain("https://pypi.example/pypi/somepkg/2.0.0/json");
    expect(result.candidate.targets[key]!.wheels.map((entry) => entry.file)).toContain("somepkg-1.5.0-py3-none-any.whl");
    // The older release must come from preflight, before pip runs. Deleting the per-release filter
    // would select 2.0.0 (the project endpoint's own version, returned without fetching
    // `/2.0.0/json`); pip would then report 1.5.0 and `/1.5.0/json` would be fetched only by the
    // postflight cross-check — after `runPip` — so this ordering is what guards the fix.
    const olderFetch = fake.fetchJson.mock.calls.findIndex(([url]) => url === "https://pypi.example/pypi/somepkg/1.5.0/json");
    expect(olderFetch).toBeGreaterThanOrEqual(0);
    expect(fake.fetchJson.mock.invocationCallOrder[olderFetch]!).toBeLessThan(fake.runPip.mock.invocationCallOrder[0]!);
  });

  test("keeps a release whose wheel fits this Python even when its sdist states a stricter one", async () => {
    // The per-release `requires_python` must come from the wheels — the only files pip may
    // resolve under `--only-binary`. An sdist listed first with a stricter constraint must not
    // discard the release before its wheel is ever considered.
    const docs = projectDocs() as Record<string, unknown>;
    (docs["https://pypi.example/pypi/graphifyy/json"] as { info: Record<string, unknown> }).info.requires_dist = ["somepkg>=1.0"];
    const sdist = pypiFile("somepkg-2.0.0.tar.gz", sha("a"), { packagetype: "sdist", requires_python: ">=99.0" });
    const newest = pypiFile("somepkg-2.0.0-py3-none-any.whl", sha("b"), { requires_python: ">=3.0" });
    docs["https://pypi.example/pypi/somepkg/json"] = {
      info: { name: "somepkg", version: "2.0.0", requires_python: ">=99.0" },
      urls: [sdist, newest],
      releases: { "2.0.0": [sdist, newest] },
    };
    docs["https://pypi.example/pypi/somepkg/2.0.0/json"] = {
      info: { name: "somepkg", version: "2.0.0", requires_python: ">=99.0" },
      urls: [sdist, newest],
    };
    const body = report([
      graphifyyEntry(),
      {
        download_info: { url: "https://files.pythonhosted.org/packages/aa/bb/somepkg-2.0.0-py3-none-any.whl", archive_info: { hashes: { sha256: sha("b") } } },
        metadata: { name: "somepkg", version: "2.0.0" },
      },
    ]);
    const fake = deps({ docs, body });
    const result = await resolveCandidate(input({ deps: fake.deps }));
    // The wheel-compatible release was selected: the walk kept it and pip's pick of its wheel is
    // recorded. Under a first-file `requires_python` the sdist's `>=99.0` would discard the
    // release and the resolution would be refused with no compatible release.
    expect(result.candidate.targets[key]!.wheels.map((entry) => entry.file)).toContain("somepkg-2.0.0-py3-none-any.whl");
  });

  test("falls back to the newest release with a wheel when the newest release is sdist-only", async () => {
    const docs = projectDocs() as Record<string, unknown>;
    (docs["https://pypi.example/pypi/graphifyy/json"] as { info: Record<string, unknown> }).info.requires_dist = ["somepkg>=1.0"];
    const sdist = pypiFile("somepkg-2.0.0.tar.gz", sha("a"), { packagetype: "sdist" });
    const older = pypiFile("somepkg-1.5.0-py3-none-any.whl", sha("d"));
    docs["https://pypi.example/pypi/somepkg/json"] = {
      info: { name: "somepkg", version: "2.0.0" },
      urls: [sdist],
      releases: { "2.0.0": [sdist], "1.5.0": [older] },
    };
    docs["https://pypi.example/pypi/somepkg/1.5.0/json"] = { info: { name: "somepkg", version: "1.5.0" }, urls: [older] };
    const body = report([
      graphifyyEntry(),
      {
        download_info: { url: "https://files.pythonhosted.org/packages/aa/bb/somepkg-1.5.0-py3-none-any.whl", archive_info: { hashes: { sha256: sha("d") } } },
        metadata: { name: "somepkg", version: "1.5.0" },
      },
    ]);
    const fake = deps({ docs, body });
    const result = await resolveCandidate(input({ deps: fake.deps }));
    const urls = fake.fetchJson.mock.calls.map(([url]) => url);
    expect(urls).toContain("https://pypi.example/pypi/somepkg/1.5.0/json");
    expect(urls).not.toContain("https://pypi.example/pypi/somepkg/2.0.0/json");
    expect(result.candidate.targets[key]!.wheels.map((entry) => entry.file)).toContain("somepkg-1.5.0-py3-none-any.whl");
  });

  test("refuses a range whose every release is sdist-only before pip is invoked", async () => {
    const docs = projectDocs() as Record<string, unknown>;
    (docs["https://pypi.example/pypi/graphifyy/json"] as { info: Record<string, unknown> }).info.requires_dist = ["somepkg>=1.0"];
    docs["https://pypi.example/pypi/somepkg/json"] = {
      info: { name: "somepkg", version: "2.0.0" },
      urls: [pypiFile("somepkg-2.0.0.tar.gz", sha("a"), { packagetype: "sdist" })],
      releases: {
        "2.0.0": [pypiFile("somepkg-2.0.0.tar.gz", sha("a"), { packagetype: "sdist" })],
        "1.5.0": [pypiFile("somepkg-1.5.0.tar.gz", sha("d"), { packagetype: "sdist" })],
      },
    };
    const fake = deps({ docs });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/no compatible release/);
    expect(fake.runPip).not.toHaveBeenCalled();
    expect(fake.downloadPip).not.toHaveBeenCalled();
  });

  test("aborts when pip resolves a different graphifyy version", async () => {
    const body = report([
      graphifyyEntry({ metadata: { name: "graphifyy", version: "0.9.117" } }),
      depEntry(),
    ]);
    const docs = {
      ...(projectDocs() as Record<string, unknown>),
      "https://pypi.example/pypi/graphifyy/0.9.117/json": { info: { name: "graphifyy", version: "0.9.117" }, urls: [pypiFile("graphifyy-0.9.118-py3-none-any.whl")] },
    };
    await expect(resolveCandidate(input({ deps: deps({ body, docs }).deps }))).rejects.toThrow(/resolved 0.9.117, not 0.9.118/);
  });

  test("verifies the pinned pip wheel against the shipped lock before running it", async () => {
    const fake = deps({ pip: { sha256: sha("0"), size: pipPkg.length } });
    await expect(resolveCandidate(input({ deps: fake.deps }))).rejects.toThrow(/does not match the shipped lock/);
    expect(fake.runPip).not.toHaveBeenCalled();
  });

  test("a shipped lock without a pinned pip wheel fails cleanly", async () => {
    await expect(resolveCandidate(input({ shipped: shippedLock(null), deps: deps().deps }))).rejects.toThrow(/no pinned pip wheel/);
  });

  test("refuses a target at or below the shipped pin", async () => {
    await expect(resolveCandidate(input({ targetVersion: "0.9.95", deps: deps().deps }))).rejects.toThrow(/not above the bundled/);
  });

  test("cleans its scratch area even when resolution fails", async () => {
    const docs = projectDocs() as Record<string, { urls: Array<Record<string, unknown>> }>;
    delete docs["https://pypi.example/pypi/networkx/3.7.0/json"]!.urls[0]!.digests;
    await expect(resolveCandidate(input({ deps: deps({ docs }).deps }))).rejects.toThrow();
    expect(readdirSync(root).filter((name) => name.startsWith("nema-graphify-resolve-"))).toEqual([]);
  });
});
