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
import { compareVersions, isPrerelease, releaseVersion } from "./version.js";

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
  requires_python?: unknown;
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

/** The source's project JSON for one package: latest version, all release names and their files. */
function pypiPackageUrl(base: string, name: string): string {
  return `${pypiBaseUrl(base)}/pypi/${encodeURIComponent(normalizeProjectName(name))}/json`;
}

// --- Pre-pip dependency metadata walk ---------------------------------------------------------
//
// pip's `--only-binary` guard applies to index candidates, not to PEP 508 direct references, and
// pip prepares a source distribution's metadata by running its build backend. The report that
// names those dependencies only exists after pip has already fetched and built them. To refuse
// before any code can run, the resolver walks the offered version's dependency metadata from the
// same configured index, depth first, and refuses the whole graph unless every node is a plain
// wheel that the index metadata names. A graph that cannot be walked is refused (fail closed).

type Specifier = { op: string; version: string };
type Requirement = { name: string; extras: string[]; specs: Specifier[]; marker: string | null };

const REQUIREMENT_NAME = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[([^\]]*)\])?\s*(.*)$/;

function parseRequirement(raw: string, where: string): Requirement {
  const match = REQUIREMENT_NAME.exec(raw);
  if (!match) throw new Error(`${where} has a malformed requirement (${raw})`);
  const rest = match[3] ?? "";
  if (/^@/.test(rest)) {
    throw new Error(`${where} declares a direct URL dependency (${raw}); refusing to let pip resolve outside the configured source`);
  }
  const separator = rest.indexOf(";");
  let specText = (separator === -1 ? rest : rest.slice(0, separator)).trim();
  const markerText = separator === -1 ? "" : rest.slice(separator + 1).trim();
  if (specText.startsWith("(") && specText.endsWith(")")) specText = specText.slice(1, -1).trim();
  const specs: Specifier[] = [];
  if (specText !== "") {
    for (const part of specText.split(",")) {
      const spec = /^(===|==|!=|<=|>=|~=|<|>)\s*(\S+)$/.exec(part.trim());
      if (!spec) throw new Error(`${where} has a malformed version specifier (${part.trim()})`);
      specs.push({ op: spec[1]!, version: spec[2]! });
    }
  }
  return {
    name: match[1]!,
    extras: (match[2] ?? "").split(",").map((extra) => extra.trim()).filter(Boolean),
    specs,
    marker: markerText === "" ? null : markerText,
  };
}

function wildcardPrefix(version: string): string[] | null {
  if (!version.endsWith(".*")) return null;
  return version.slice(0, -2).split(".");
}

function satisfiesSpec(version: string, spec: Specifier): boolean {
  if (spec.op === "===") return version === spec.version;
  const prefix = wildcardPrefix(spec.version);
  if (prefix) {
    if (spec.op !== "==" && spec.op !== "!=") throw new Error(`Unsupported wildcard specifier ${spec.op}${spec.version}`);
    const release = releaseVersion(version)?.split(".") ?? version.split(".");
    const equal = prefix.every((part, index) => release[index] === part);
    return spec.op === "==" ? equal : !equal;
  }
  const order = compareVersions(version, spec.version);
  switch (spec.op) {
    case "==":
      return order === 0;
    case "!=":
      return order !== 0;
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    case ">=":
      return order >= 0;
    case "~=": {
      const parts = releaseVersion(spec.version)?.split(".").map((part) => Number.parseInt(part, 10)) ?? [];
      if (parts.length < 2) return order >= 0;
      const upper = parts.slice(0, -1);
      upper[upper.length - 1] = upper[upper.length - 1]! + 1;
      return order >= 0 && compareVersions(version, upper.join(".")) < 0;
    }
    default:
      throw new Error(`Unsupported version specifier ${spec.op}`);
  }
}

function satisfiesRequirement(version: string, specs: Specifier[]): boolean {
  return specs.every((spec) => satisfiesSpec(version, spec));
}

function pythonCompatible(requiresPython: string, python: string): boolean {
  if (requiresPython.trim() === "") return true;
  try {
    const specs: Specifier[] = requiresPython.split(",").map((part) => {
      const spec = /^(===|==|!=|<=|>=|~=|<|>)\s*(\S+)$/.exec(part.trim());
      if (!spec) throw new Error("malformed");
      return { op: spec[1]!, version: spec[2]! };
    });
    return satisfiesRequirement(python, specs);
  } catch {
    return false;
  }
}

/** The exact version a single `==`/`===` pin names, or null when it is a range or a wildcard. */
function exactRequirementVersion(specs: Specifier[]): string | null {
  if (specs.length !== 1) return null;
  const [spec] = specs;
  if (!spec || (spec.op !== "==" && spec.op !== "===")) return null;
  return wildcardPrefix(spec.version) ? null : spec.version;
}

function nodeFiles(doc: PyPiProject, version: string): PyPiFile[] {
  if (doc.info?.version === version && Array.isArray(doc.urls)) return doc.urls;
  const files = doc.releases?.[version];
  return Array.isArray(files) ? files : [];
}

const isWheelFile = (file: PyPiFile): boolean =>
  typeof file.filename === "string" && file.filename.endsWith(".whl") && (file.packagetype === undefined || file.packagetype === "bdist_wheel");

/**
 * Whether a release can run on `python`. The only file pip may resolve under `--only-binary` is a
 * wheel, so a release is compatible when at least one of its wheels passes: an sdist's stricter
 * `requires_python` (or any other file's) must not discard the release before its wheel is ever
 * considered. A wheel with no constraint passes, and the project endpoint's `info.requires_python`
 * — which states only the latest release's binding — is the fallback for that release's wheel when
 * it states none. A release with no wheel is never compatible: pip could only build its sdist,
 * which the walk refuses.
 */
function releasePythonCompatible(doc: PyPiProject, version: string, python: string): boolean {
  const infoPython = doc.info?.version === version ? (doc.info as { requires_python?: unknown }).requires_python : undefined;
  return nodeFiles(doc, version)
    .filter(isWheelFile)
    .some((file) => {
      const raw = typeof file.requires_python === "string" && file.requires_python.trim() !== "" ? file.requires_python : typeof infoPython === "string" ? infoPython : "";
      return pythonCompatible(raw, python);
    });
}

function releaseNames(doc: PyPiProject): string[] {
  const names = new Set<string>();
  if (typeof doc.info?.version === "string" && doc.info.version.trim() !== "") names.add(doc.info.version);
  if (doc.releases && typeof doc.releases === "object") for (const name of Object.keys(doc.releases)) names.add(name);
  return [...names];
}

/**
 * Every selected dependency must be a wheel the index metadata lists over HTTPS. A release with no
 * wheel (an sdist-only node) is refused; so is a file whose URL is not HTTPS.
 */
function assertWheelOnlyNode(doc: PyPiProject, version: string, where: string): void {
  const files = nodeFiles(doc, version);
  if (files.length === 0) throw new Error(`${where} lists no files; refusing an unverifiable dependency`);
  const wheels = files.filter(isWheelFile);
  if (wheels.length === 0) throw new Error(`${where} provides no wheel (only a source distribution); refusing to let pip build it`);
  for (const file of files) {
    if (file.yanked !== undefined && file.yanked !== false && file.yanked !== null) continue;
    if (typeof file.url !== "string" || !/^https:\/\//.test(file.url)) {
      throw new Error(`${where} has a file that is not served over HTTPS; refusing it`);
    }
  }
}

type MarkerEnvironment = Record<string, string>;

function markerEnvironment(python: string, platform: PlatformInfo): MarkerEnvironment {
  const release = releaseVersion(python) ?? python;
  const parts = release.split(".");
  const machine = platform.arch === "x64" ? "x86_64" : platform.arch === "arm64" ? "aarch64" : platform.arch === "ia32" ? "i686" : platform.arch;
  const system = platform.platform === "darwin" ? "Darwin" : platform.platform === "win32" ? "Windows" : "Linux";
  return {
    python_version: parts.slice(0, 2).join("."),
    python_full_version: release,
    os_name: platform.platform === "win32" ? "nt" : "posix",
    sys_platform: platform.platform,
    platform_machine: machine,
    platform_system: system,
    platform_release: "",
    platform_version: "",
    implementation_name: "cpython",
    implementation_version: release,
    extra: "",
  };
}

type MarkerToken = { kind: "op" | "str" | "ident" | "(" | ")"; value: string };

function tokenizeMarker(raw: string): MarkerToken[] {
  const tokens: MarkerToken[] = [];
  let index = 0;
  while (index < raw.length) {
    const char = raw[index]!;
    if (/\s/.test(char)) {
      index++;
      continue;
    }
    if (char === "(" || char === ")") {
      tokens.push({ kind: char, value: char });
      index++;
      continue;
    }
    if (char === "\"" || char === "'") {
      const end = raw.indexOf(char, index + 1);
      if (end === -1) throw new Error(`Malformed marker: ${raw}`);
      tokens.push({ kind: "str", value: raw.slice(index + 1, end) });
      index = end + 1;
      continue;
    }
    const op = /^(===|==|!=|<=|>=|~=|<|>)/.exec(raw.slice(index));
    if (op) {
      tokens.push({ kind: "op", value: op[1]! });
      index += op[1]!.length;
      continue;
    }
    const word = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(raw.slice(index));
    if (word) {
      tokens.push({ kind: "ident", value: word[0]! });
      index += word[0]!.length;
      continue;
    }
    throw new Error(`Malformed marker: ${raw}`);
  }
  return tokens;
}

function compareMarker(left: string, op: string, right: string, versioned: boolean): boolean {
  if (op === "in" || op === "not in") {
    // PEP 508: `left in right` asks whether left is a substring of right
    // (`"linux" in "linux,darwin"` is true) — never the other way around. A reversed test reads an
    // applicable dependency as inapplicable and skips it from the pre-pip walk.
    const contains = right.includes(left);
    return op === "in" ? contains : !contains;
  }
  if (op === "===") return left === right;
  if (op === "==") return versioned ? compareVersions(left, right) === 0 : left === right;
  if (op === "!=") return versioned ? compareVersions(left, right) !== 0 : left !== right;
  if (op === "~=") return satisfiesSpec(left, { op, version: right });
  const order = versioned ? compareVersions(left, right) : left < right ? -1 : left > right ? 1 : 0;
  switch (op) {
    case "<":
      return order < 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    case ">=":
      return order >= 0;
    default:
      throw new Error(`Unsupported marker operator ${op}`);
  }
}

/**
 * Evaluate a PEP 508 environment marker. Unknown syntax or variables throw: the walk then fails
 * closed instead of assuming a dependency is irrelevant.
 */
function markerApplies(marker: string | null, env: MarkerEnvironment): boolean {
  if (marker === null) return true;
  const tokens = tokenizeMarker(marker);
  let index = 0;
  const versionVars = new Set(["python_version", "python_full_version", "implementation_version"]);
  const peek = (): MarkerToken | undefined => tokens[index];
  const take = (): MarkerToken => {
    const token = tokens[index++];
    if (!token) throw new Error(`Malformed marker: ${marker}`);
    return token;
  };
  const takeIdent = (word: string): boolean => {
    const token = peek();
    if (token?.kind === "ident" && token.value === word) {
      index++;
      return true;
    }
    return false;
  };
  const parseOr = (): boolean => {
    let value = parseAnd();
    while (takeIdent("or")) value = parseAnd() || value;
    return value;
  };
  const parseAnd = (): boolean => {
    let value = parseAtom();
    while (takeIdent("and")) value = parseAtom() && value;
    return value;
  };
  // One side of a comparison: a quoted string literal, or a known marker variable. PEP 508 allows
  // the literal on either side (`"linux" == sys_platform` is valid), so both operands parse alike.
  const operand = (): { value: string; variable: string | null } => {
    const token = take();
    if (token.kind === "str") return { value: token.value, variable: null };
    if (token.kind === "ident" && token.value in env) return { value: env[token.value]!, variable: token.value };
    throw new Error(`Unknown marker variable ${token.value}`);
  };
  const parseAtom = (): boolean => {
    if (peek()?.kind === "(") {
      index++;
      const value = parseOr();
      if (take().kind !== ")") throw new Error(`Malformed marker: ${marker}`);
      return value;
    }
    const left = operand();
    let op: string;
    const next = peek();
    if (next?.kind === "ident" && next.value === "not") {
      index++;
      if (!takeIdent("in")) throw new Error(`Malformed marker: ${marker}`);
      op = "not in";
    } else if (takeIdent("in")) {
      op = "in";
    } else {
      const operator = take();
      if (operator.kind !== "op") throw new Error(`Malformed marker: ${marker}`);
      op = operator.value;
    }
    const right = operand();
    if (left.variable === null && right.variable === null) throw new Error(`Malformed marker: ${marker}`);
    const versioned = versionVars.has(left.variable ?? "") || versionVars.has(right.variable ?? "");
    return compareMarker(left.value, op, right.value, versioned);
  };
  const result = parseOr();
  if (index !== tokens.length) throw new Error(`Malformed marker: ${marker}`);
  return result;
}

type GraphNode = { name: string; version: string; doc: PyPiProject; extras: string[] };

/** The extras a requirement asks of its target, canonicalized for the walk's visited set. */
function requestedExtras(requirement: Requirement): string[] {
  return [...new Set(requirement.extras)].sort();
}

async function dependencyNode(
  requirement: Requirement,
  o: {
    pypiBase: string;
    python: string;
    fetchJson: (url: string, options?: { onUrl?: (url: string) => void }) => Promise<unknown>;
    projects: Map<string, PyPiProject>;
    versions: Map<string, PyPiProject>;
    where: string;
  },
): Promise<GraphNode> {
  const name = normalizeProjectName(requirement.name);
  const exact = exactRequirementVersion(requirement.specs);
  if (exact !== null) {
    const cacheKey = `${name}@${exact}`;
    let doc = o.versions.get(cacheKey);
    if (!doc) {
      const url = pypiVersionUrl(o.pypiBase, name, exact);
      doc = asProject(await o.fetchJson(url), `PyPI metadata for ${name} ${exact}`);
      if (typeof doc.info?.version === "string" && doc.info.version !== exact) {
        throw new Error(`PyPI metadata for ${name} reports ${doc.info.version}, not the ${exact} this graph requires`);
      }
      o.versions.set(cacheKey, doc);
    }
    return { name, version: exact, doc, extras: requestedExtras(requirement) };
  }
  let project = o.projects.get(name);
  if (!project) {
    project = asProject(await o.fetchJson(pypiPackageUrl(o.pypiBase, name)), `PyPI metadata for ${name}`);
    o.projects.set(name, project);
  }
  const allowPrerelease = requirement.specs.some((spec) => isPrerelease(spec.version));
  const versions = releaseNames(project)
    .filter((version) => satisfiesRequirement(version, requirement.specs))
    // Each release carries its own `requires_python` per file; the project endpoint's states only
    // the latest release's binding and must not filter the older ones. Filtering by the wheels
    // also drops an sdist-only release, so a range falls back to the newest older release with a
    // usable wheel below instead of refusing the whole range.
    .filter((version) => releasePythonCompatible(project, version, o.python))
    .filter((version) => allowPrerelease || !isPrerelease(version))
    .sort((left, right) => compareVersions(right, left));
  const selected = versions[0];
  if (selected === undefined) throw new Error(`${o.where} requires ${requirement.name} with no compatible release in the configured source`);
  if (selected === project.info?.version) return { name, version: selected, doc: project, extras: requestedExtras(requirement) };
  const cacheKey = `${name}@${selected}`;
  let doc = o.versions.get(cacheKey);
  if (!doc) {
    doc = asProject(await o.fetchJson(pypiVersionUrl(o.pypiBase, name, selected)), `PyPI metadata for ${name} ${selected}`);
    o.versions.set(cacheKey, doc);
  }
  return { name, version: selected, doc, extras: requestedExtras(requirement) };
}

/**
 * Whether one of a node's requirements applies to this resolution. pip evaluates a package's
 * requirements once for each extra the parent requested of it (the `extra` marker names the extra
 * being resolved) and once with no extra; the walk considers the same union, so a subtree that is
 * reachable only through an extra is inspected — and refused when it is not a plain wheel from the
 * source — before pip can fetch it.
 */
function requirementApplies(marker: string | null, env: MarkerEnvironment, extras: string[]): boolean {
  if (markerApplies(marker, env)) return true;
  for (const extra of extras) {
    if (markerApplies(marker, { ...env, extra })) return true;
  }
  return false;
}

/**
 * Walk the offered version and every transitive dependency from the configured index. pip may run
 * only after this returns; any missing metadata, direct URL, sdist or non-wheel node throws.
 */
async function preflightDependencyGraph(o: {
  project: PyPiProject;
  targetVersion: string;
  pypiBase: string;
  python: string;
  platform: PlatformInfo;
  fetchJson: (url: string, options?: { onUrl?: (url: string) => void }) => Promise<unknown>;
}): Promise<void> {
  const env = markerEnvironment(o.python, o.platform);
  const projects = new Map<string, PyPiProject>();
  const versions = new Map<string, PyPiProject>([[`${PYPI_PROJECT}@${o.targetVersion}`, o.project]]);
  const queue: GraphNode[] = [{ name: PYPI_PROJECT, version: o.targetVersion, doc: o.project, extras: [] }];
  const seen = new Set<string>();
  while (queue.length > 0) {
    const node = queue.shift()!;
    const id = `${node.name}@${node.version}#${node.extras.join(",")}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const where = `PyPI metadata for ${node.name} ${node.version}`;
    assertNoDirectUrlRequirements(node.doc.info?.requires_dist, where);
    assertWheelOnlyNode(node.doc, node.version, where);
    const requires = node.doc.info?.requires_dist;
    if (requires === undefined || requires === null) continue;
    if (!Array.isArray(requires)) throw new Error(`${where} has malformed requires_dist`);
    for (const raw of requires) {
      if (typeof raw !== "string") throw new Error(`${where} has a malformed requirement`);
      const requirement = parseRequirement(raw, where);
      if (!requirementApplies(requirement.marker, env, node.extras)) continue;
      queue.push(await dependencyNode(requirement, { pypiBase: o.pypiBase, python: o.python, fetchJson: o.fetchJson, projects, versions, where }));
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
  // The offered version alone is not enough: a transitive dependency can name a direct URL or an
  // sdist, and pip would fetch/prepare that node before its report exists. Walk the whole graph
  // from the same configured index first; pip may run only after every node is a wheel.
  await preflightDependencyGraph({ project, targetVersion, pypiBase, python: shipped.python, platform, fetchJson });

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
