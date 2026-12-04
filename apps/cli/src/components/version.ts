// PEP 440 version ordering for the graphify line. The update check only needs the public ordering:
// epochs, release segments, pre-releases (a/b/rc/dev), post-releases, and local labels. A pre-release
// of the same release sorts before the release, which is the guard the update check relies on.

type ParsedVersion = {
  epoch: number;
  release: number[];
  pre: { kind: "dev" | "a" | "b" | "rc"; number: number } | null;
  post: number | null;
  local: string[];
};

const VERSION = /^(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(dev|a|alpha|b|beta|c|rc|pre|preview)[-_.]?(\d*)?)?(?:[-_.]?(?:post|rev|r)[-_.]?(\d+))?(?:\+([0-9A-Za-z.-]+))?$/i;

function parseVersion(raw: string): ParsedVersion | null {
  const match = VERSION.exec(raw.trim());
  if (!match) return null;
  const preKind = match[3]?.toLowerCase();
  return {
    epoch: Number.parseInt(match[1] ?? "0", 10),
    release: match[2]!.split(".").map((part) => Number.parseInt(part, 10)),
    pre:
      preKind === undefined
        ? null
        : {
            kind: preKind === "alpha" ? "a" : preKind === "beta" ? "b" : preKind === "c" || preKind === "pre" || preKind === "preview" ? "rc" : (preKind as "dev" | "a" | "b" | "rc"),
            number: match[4] === undefined || match[4] === "" ? 0 : Number.parseInt(match[4], 10),
          },
    post: match[5] === undefined ? null : Number.parseInt(match[5], 10),
    local: match[6] === undefined ? [] : match[6].toLowerCase().split(/[.-]/),
  };
}

const PRE_ORDER = { dev: 0, a: 1, b: 2, rc: 3 } as const;

function compareNumbers(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const left = a[index] ?? 0;
    const right = b[index] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

function compareLocal(a: string[], b: string[]): number {
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) {
    const left = a[index];
    const right = b[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    if (left === right) continue;
    const leftNumber = /^\d+$/.test(left);
    const rightNumber = /^\d+$/.test(right);
    if (leftNumber && rightNumber) return Number(left) < Number(right) ? -1 : 1;
    if (leftNumber !== rightNumber) return leftNumber ? 1 : -1;
    return left < right ? -1 : 1;
  }
  return 0;
}

/** Compare two PEP 440 versions: -1 when a < b, 0 when equal, 1 when a > b. Malformed input is a string comparison. */
export function compareVersions(a: string, b: string): number {
  const left = parseVersion(a);
  const right = parseVersion(b);
  if (!left || !right) return a === b ? 0 : a < b ? -1 : 1;
  if (left.epoch !== right.epoch) return left.epoch < right.epoch ? -1 : 1;
  const release = compareNumbers(left.release, right.release);
  if (release !== 0) return release;
  if (left.pre === null && right.pre !== null) return 1;
  if (left.pre !== null && right.pre === null) return -1;
  if (left.pre && right.pre) {
    const order = PRE_ORDER[left.pre.kind] - PRE_ORDER[right.pre.kind];
    if (order !== 0) return order < 0 ? -1 : 1;
    if (left.pre.number !== right.pre.number) return left.pre.number < right.pre.number ? -1 : 1;
  }
  if (left.post === null && right.post !== null) return -1;
  if (left.post !== null && right.post === null) return 1;
  if (left.post !== null && right.post !== null && left.post !== right.post) return left.post < right.post ? -1 : 1;
  return compareLocal(left.local, right.local);
}

/** Whether `version` is a pre-release (dev/a/b/rc). */
export function isPrerelease(version: string): boolean {
  return parseVersion(version)?.pre !== null && parseVersion(version)?.pre !== undefined;
}

/** The public release prefix, e.g. `0.9.118rc1` -> `0.9.118`. Null when malformed. */
export function releaseVersion(version: string): string | null {
  const parsed = parseVersion(version);
  return parsed ? parsed.release.join(".") : null;
}

/**
 * The version a successful check may offer. PyPI's `info.version` is normally the newest stable, but
 * if it is a pre-release while a stable release of the same or a lower number is installed, it is not
 * an upgrade: return null so the page keeps the current state.
 */
export function offerableVersion(latest: string, installed: string): string | null {
  if (!parseVersion(latest)) return null;
  if (!isPrerelease(latest)) return latest;
  if (isPrerelease(installed)) return latest;
  const latestRelease = releaseVersion(latest);
  const installedRelease = releaseVersion(installed);
  if (!latestRelease || !installedRelease) return null;
  return compareVersions(latestRelease, installedRelease) > 0 ? latest : null;
}
