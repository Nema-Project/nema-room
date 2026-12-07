// The pinned-pip upgrade resolver (#280 §5, O1 decided: pip as an isolated, wheel-only resolver).
//
// Resolution never installs anything into the active tree. It runs a copy of the shipped interpreter
// with a maintainer-pinned pip wheel, asks pip for a dry-run wheel-only closure of the exact offered
// version from one explicit index, then cross-checks every selected file's sha256 and size against the
// same source's metadata before a candidate lock is written. A file whose hash the source does not
// state aborts the resolution: the lock records what the source said at resolution time, not a hash
// computed from a download.
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { windowsRuntimeEnv } from "../platform.js";
import { extractZip } from "./archive.js";
import { aboveFloor, effectiveFromCandidate, type CandidateLock, type EffectiveLock } from "./candidate.js";
import { downloadWithRetry, fetchJson as defaultFetchJson, sourceUrl } from "./download.js";
import { pythonInterpreterName, resolverPip, type GraphifyLock, type LockFile, type PlatformInfo } from "./lock.js";
import { pypiBaseUrl, pypiProjectUrl, PYPI_PROJECT } from "./updateCheck.js";

const PIP_TIMEOUT_MS = 5 * 60 * 1000;
const SAFE_WHEEL = /^[A-Za-z0-9][A-Za-z0-9._+-]*\.whl$/;
const SHA256 = /^[a-f0-9]{64}$/;

export type PyPiFile = {
  filename?: unknown;
  url?: unknown;
  packagetype?: unknown;
  digests?: { sha256?: unknown } | null;
  size?: unknown;
  yanked?: unknown;
};

export type PyPiProject = {
  info?: { name?: unknown; version?: unknown; requires_dist?: unknown };
  urls?: PyPiFile[];
  releases?: Record<string, PyPiFile[]>;
};

export type PipReportEntry = {
  download_info?: { url?: unknown; archive_info?: { hashes?: { sha256?: unknown } } | null } | null;
  metadata?: { name?: unknown; version?: unknown; requires_dist?: unknown } | null;
  is_yanked?: unknown;
};

export type PipReport = { install?: PipReportEntry[] };

export function normalizeProjectName(name: string): string {
  return name.trim().toLowerCase().replace(/[-_.]+/g, "-");
}

/** The source's project JSON for one exact version. Same configured source as the check. */
export function pypiVersionUrl(base: string, name: string, version: string): string {
  return `${pypiBaseUrl(base)}/pypi/${encodeURIComponent(normalizeProjectName(name))}/${encodeURIComponent(version)}/json`;
}

function asProject(raw: unknown, where: string): PyPiProject {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${where} is not a PyPI project document`);
  const project = raw as PyPiProject;
  if (project.urls !== undefined && !Array.isArray(project.urls)) throw new Error(`${where} has malformed urls`);
  if (project.releases !== undefined && (typeof project.releases !== "object" || project.releases === null)) throw new Error(`${where} has malformed releases`);
  return project;
}

function pickFile(files: PyPiFile[] | undefined, filename: string): PyPiFile | null {
  return files?.find((file) => file.filename === filename) ?? null;
}

/**
 * A PEP 508 direct reference (`name @ https://host/file`) makes pip fetch that URL itself, and for a
 * source archive it prepares metadata (running its build backend) before any report exists. That
 * path is outside the configured source and outside the `--only-binary` guard, which pip applies
 * only to index links. Reject it from the metadata we already trust, before pip runs.
 */
const DIRECT_URL_REQUIREMENT = /@\s*[A-Za-z][A-Za-z0-9+.-]*:/;

function assertNoDirectUrlRequirements(list: unknown, where: string): void {
  if (list === undefined || list === null) return;
  if (!Array.isArray(list)) throw new Error(`${where} has malformed requires_dist`);
  for (const requirement of list) {
    if (typeof requirement !== "string") throw new Error(`${where} has a malformed requirement`);
    if (DIRECT_URL_REQUIREMENT.test(requirement)) {
      throw new Error(`${where} declares a direct URL dependency (${requirement}); refusing to let pip resolve outside the configured source`);
    }
  }
}

/** Turn one source metadata entry into a pinned lock entry. Missing sha256 or size aborts. */
function wheelFromFile(file: PyPiFile, where: string): LockFile {
  const filename = file.filename;
  const url = file.url;
  if (typeof filename !== "string" || !SAFE_WHEEL.test(filename)) throw new Error(`${where} is not a wheel`);
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) throw new Error(`${where} has no http(s) url`);
  const sha256 = file.digests?.sha256;
  if (typeof sha256 !== "string" || !SHA256.test(sha256)) throw new Error(`${where}: the source states no sha256`);
  const size = file.size;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size <= 0) throw new Error(`${where}: the source states no size`);
  return { file: filename, url, sha256, size };
}

export type PipRunInput = {
  pythonExe: string;
  /** Extracted pip package directory, placed on PYTHONPATH; null when the runner is a test stub. */
  pipRoot: string | null;
  env: NodeJS.ProcessEnv;
  args: string[];
  cwd: string;
  reportPath: string;
  signal?: AbortSignal;
  timeoutMs: number;
};

export type PipRunner = (input: PipRunInput) => Promise<void>;

/** The real resolver run: `python -m pip install --dry-run ... --report`. */
export const defaultPipRunner: PipRunner = async (input) => {
  await new Promise<void>((resolve, reject) => {
    execFile(
      input.pythonExe,
      input.args,
      {
        cwd: input.cwd,
        env: input.env,
        timeout: input.timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
        signal: input.signal,
      },
      (error, _stdout, stderr) => {
        if (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            reject(new Error(`The bundled Python interpreter was not found: ${input.pythonExe}`));
            return;
          }
          const detail = `${stderr ?? ""}`.trim() || error.message;
          reject(new Error(`pip resolution failed: ${detail.slice(0, 800)}`));
          return;
        }
        resolve();
      },
    );
  });
};

export type ResolveDeps = {
  fetchJson?: (url: string, o?: { onUrl?: (url: string) => void }) => Promise<unknown>;
  downloadPip?: (entry: LockFile, dest: string) => Promise<{ sha256: string; size: number }>;
  /** Downloads the offered wheel for the pre-flight metadata check; tests pass a fake. */
  downloadArtifact?: (entry: LockFile, dest: string) => Promise<{ sha256: string; size: number }>;
  runPip?: PipRunner;
  copyDir?: (from: string, to: string) => Promise<void>;
};

export type ResolveInput = {
  shipped: GraphifyLock;
  platform: PlatformInfo;
  /** The exact version the check offered. */
  targetVersion: string;
  pypiBase: string;
  env: NodeJS.ProcessEnv;
  /** The active tree carrying `python/`; the resolver copies that interpreter. */
  activeTree: string;
  /** Scratch parent; the resolver removes its own subdirectory. */
  scratchRoot: string;
  now?: () => Date;
  signal?: AbortSignal;
  deps?: ResolveDeps;
};

export type ResolvedCandidate = { candidate: CandidateLock; effective: EffectiveLock };

/** Parse the pip report; exposed for the abort-behaviour tests. */
export function parsePipReport(raw: unknown): PipReportEntry[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("pip report is not an object");
  const install = (raw as PipReport).install;
  if (!Array.isArray(install) || install.length === 0) throw new Error("pip resolved nothing");
  return install;
}

function proxyEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy", "SSL_CERT_FILE", "REQUESTS_CA_BUNDLE", "NODE_EXTRA_CA_CERTS", "LANG", "LC_ALL"]) {
    const value = env[name];
    if (typeof value === "string" && value !== "") out[name] = value;
  }
  return out;
}

function fileFromReportUrl(entry: PipReportEntry): { filename: string; url: string } {
  const url = entry.download_info?.url;
  if (typeof url !== "string") throw new Error("pip report entry has no download url");
  let filename: string;
  try {
    filename = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    throw new Error("pip report entry has a malformed download url");
  }
  if (!SAFE_WHEEL.test(filename)) throw new Error(`pip selected a non-wheel file: ${filename}`);
  return { filename, url };
}

/**
 * Resolve `graphifyy==targetVersion` into a candidate lock for this machine. Throws on any failure;
 * the caller treats a failed resolution as a failed upgrade attempt and changes nothing.
 */
export async function resolveCandidate(input: ResolveInput): Promise<ResolvedCandidate> {
  const { shipped, platform, targetVersion, pypiBase, env } = input;
  const deps = input.deps ?? {};
  const fetchJson = deps.fetchJson ?? ((url: string, o?: { onUrl?: (url: string) => void }) => defaultFetchJson(url, { env, signal: input.signal, onUrl: o?.onUrl }));
  let source = pypiProjectUrl(pypiBase);
  if (!aboveFloor(targetVersion, shipped)) throw new Error(`graphifyy ${targetVersion} is not above the bundled ${shipped.graphifyy}`);
  const pip = resolverPip(shipped);
  if (!pip) throw new Error("This Nema build carries no pinned pip wheel, so it cannot resolve an upgrade");

  const project = asProject(await fetchJson(source, { onUrl: (url) => { source = url; } }), source);
  const offered = project.info?.version;
  if (typeof offered !== "string" || offered.trim() === "") throw new Error("PyPI metadata has no graphifyy version");
  if (offered !== targetVersion) throw new Error(`PyPI now offers ${offered}, not the ${targetVersion} this upgrade was for; run the check again`);
  // Wheel-only starts before pip can run: a direct URL in the offered version's own metadata is
  // refused here, so pip never fetches or builds anything from a host outside the source.
  assertNoDirectUrlRequirements(project.info?.requires_dist, `PyPI metadata for ${PYPI_PROJECT} ${targetVersion}`);

  const key = `${platform.platform}-${platform.arch}`;
  const scratch = await mkdtemp(path.join(input.scratchRoot, "nema-graphify-resolve-"));
  const home = path.join(scratch, "home");
  const cache = path.join(scratch, "pip-cache");
  const tmp = path.join(scratch, "tmp");
  try {
    await Promise.all([mkdir(home, { recursive: true }), mkdir(cache, { recursive: true }), mkdir(tmp, { recursive: true })]);

    // 1. Bootstrap pip from the maintainer-pinned wheel, verifying the lock's hash before use.
    const pipWheel = path.join(scratch, pip.file);
    const got = await (deps.downloadPip ?? ((entry: LockFile, dest: string) => downloadWithRetry(sourceUrl(entry, "wheel", env), dest, { env, signal: input.signal, maxBytes: entry.size })))(pip, pipWheel);
    if (got.sha256 !== pip.sha256 || got.size !== pip.size) throw new Error("The pinned pip wheel does not match the shipped lock");
    const pipRoot = path.join(scratch, "pip");
    await extractZip(await readFile(pipWheel), pipRoot);

    // 2. Run pip under a copy of the shipped interpreter, never inside the active tree.
    const interpreter = pythonInterpreterName(shipped.python);
    const bundledPython = path.join(input.activeTree, "python");
    const runner = deps.runPip;
    let pythonExe: string;
    if (runner) {
      pythonExe = platform.platform === "win32" ? path.join(bundledPython, "python.exe") : path.join(bundledPython, "bin", interpreter);
    } else {
      const copy = path.join(scratch, "python");
      await (deps.copyDir ?? ((from: string, to: string) => cp(from, to, { recursive: true, verbatimSymlinks: true })))(bundledPython, copy);
      pythonExe = platform.platform === "win32" ? path.join(copy, "python.exe") : path.join(copy, "bin", interpreter);
    }
    const reportPath = path.join(scratch, "report.json");
    const args = [
      "-m",
      "pip",
      "install",
      "--dry-run",
      "--ignore-installed",
      "--only-binary=:all:",
      "--no-input",
      "--no-cache-dir",
      "--disable-pip-version-check",
      "--index-url",
      `${pypiBaseUrl(pypiBase)}/simple`,
      "--report",
      reportPath,
      `${PYPI_PROJECT}==${targetVersion}`,
    ];
    const pipEnv: NodeJS.ProcessEnv = {
      ...windowsRuntimeEnv(process.env),
      ...proxyEnv(env),
      PATH: process.env.PATH ?? "",
      HOME: home,
      TMPDIR: tmp,
      PYTHONPATH: pipRoot,
      PYTHONDONTWRITEBYTECODE: "1",
      PYTHONNOUSERSITE: "1",
      PIP_CONFIG_FILE: os.devNull,
      PIP_CACHE_DIR: cache,
      PIP_DISABLE_PIP_VERSION_CHECK: "1",
      PIP_NO_INPUT: "1",
    };
    await (runner ?? defaultPipRunner)({ pythonExe, pipRoot, env: pipEnv, args, cwd: scratch, reportPath, signal: input.signal, timeoutMs: PIP_TIMEOUT_MS });
    throwIfAborted(input.signal);
    const report = parsePipReport(JSON.parse(await readFile(reportPath, "utf8")));

    // 3. Cross-check every selected file against the source's metadata for that exact version.
    const projects = new Map<string, PyPiProject>();
    projects.set(`${PYPI_PROJECT}@${targetVersion}`, project);
    const wheels: LockFile[] = [];
    const seen = new Set<string>();
    for (const entry of report) {
      const name = entry.metadata?.name;
      const version = entry.metadata?.version;
      if (typeof name !== "string" || typeof version !== "string") throw new Error("pip report entry has no name and version");
      const { filename } = fileFromReportUrl(entry);
      if (seen.has(filename)) throw new Error(`pip selected ${filename} twice`);
      seen.add(filename);
      const normalized = normalizeProjectName(name);
      const cacheKey = `${normalized}@${version}`;
      let doc = projects.get(cacheKey);
      if (!doc) {
        doc = asProject(await fetchJson(pypiVersionUrl(pypiBase, normalized, version)), `PyPI metadata for ${normalized} ${version}`);
        projects.set(cacheKey, doc);
      }
      // Defense in depth: a selected dependency that declares a direct URL is refused before its
      // wheel can be recorded, even though pip has already resolved (and may have fetched) it.
      assertNoDirectUrlRequirements(entry.metadata?.requires_dist, `pip report metadata for ${normalized} ${version}`);
      assertNoDirectUrlRequirements(doc.info?.requires_dist, `PyPI metadata for ${normalized} ${version}`);
      const file = pickFile(doc.urls, filename) ?? pickFile(doc.releases?.[version], filename);
      if (!file) throw new Error(`${filename} is not listed in the source's metadata for ${normalized} ${version}`);
      if (file.packagetype !== undefined && file.packagetype !== "bdist_wheel") throw new Error(`${filename} is not recorded as a wheel`);
      if (file.yanked !== undefined && file.yanked !== false && file.yanked !== null) throw new Error(`${filename} is yanked`);
      const wheel = wheelFromFile(file, filename);
      const reportHash = entry.download_info?.archive_info?.hashes?.sha256;
      if (typeof reportHash === "string" && reportHash !== wheel.sha256) throw new Error(`pip's hash for ${filename} differs from the source metadata`);
      wheels.push(wheel);
    }
    const graphifyyWheel = report.find((entry) => normalizeProjectName(String(entry.metadata?.name ?? "")) === PYPI_PROJECT);
    if (!graphifyyWheel) throw new Error(`pip did not resolve ${PYPI_PROJECT}`);
    if (graphifyyWheel.metadata?.version !== targetVersion) throw new Error(`pip resolved ${String(graphifyyWheel.metadata?.version)}, not ${targetVersion}`);
    wheels.sort((a, b) => {
      const aGraph = a.file.startsWith(`${PYPI_PROJECT}-`);
      const bGraph = b.file.startsWith(`${PYPI_PROJECT}-`);
      if (aGraph !== bGraph) return aGraph ? -1 : 1;
      return a.file < b.file ? -1 : a.file > b.file ? 1 : 0;
    });

    const candidate: CandidateLock = {
      schemaVersion: 1,
      component: "graphify",
      graphifyy: targetVersion,
      resolvedAt: (input.now?.() ?? new Date()).toISOString(),
      source,
      python: shipped.python,
      targets: { [key]: { wheels } },
    };
    const effective = effectiveFromCandidate(shipped, candidate, platform);
    if (!effective) throw new Error(`The resolved closure does not apply to ${key}`);
    return { candidate, effective };
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const error = new Error("Upgrade cancelled");
    error.name = "AbortError";
    throw error;
  }
}
