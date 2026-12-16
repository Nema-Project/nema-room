// The graphify update check (#280 §3). The daemon asks PyPI once per day at most, stores the answer
// next to the component store, and the settings page reads the cached state. A failure is silent:
// nothing user-visible changes except `update.state = "unknown"`. `offline` disables checking. There
// is no timer: a check starts only when a snapshot asks and the cache is stale, or on a manual check.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fetchJson as defaultFetchJson } from "./download.js";
import type { FailureReason } from "./types.js";
import { compareVersions, offerableVersion, releaseVersion } from "./version.js";

export const UPDATE_TTL_MS = 24 * 60 * 60 * 1000;
export const PYPI_PROJECT = "graphifyy";
export const DEFAULT_PYPI_BASE = "https://pypi.org";

export type UpdateState = "unknown" | "up-to-date" | "available" | "disabled";

export type UpdateInfo = {
  state: UpdateState;
  /** Effective installed graphifyy version (the active tree). */
  installedVersion: string;
  /** From the last successful check; null when none succeeded or the guard rejected it. */
  latestVersion: string | null;
  /** Shipped lock pin. */
  bundledVersion: string;
  /** A candidate lock is in effect. */
  upgraded: boolean;
  /** ISO time of the last successful check. */
  checkedAt: string | null;
  /** A lazy refresh is running; the page polls while this is true. */
  checking: boolean;
  /**
   * The last finished upgrade/repair attempt failed. The RPC answers before the job runs, so this is
   * how the page learns that a resolution or install failed after it stopped polling.
   */
  lastError?: { reason: FailureReason; detail: string; at: string };
};

export type UpdateCheckRecord = {
  latestVersion: string;
  checkedAt: string;
  /** The configured metadata URL the check was made against; source binding compares it exactly. */
  source: string;
};

export const pypiBaseUrl = (raw: string | null | undefined): string => (raw && raw.trim() !== "" ? raw.replace(/\/+$/, "") : DEFAULT_PYPI_BASE);

export function pypiProjectUrl(base: string | null | undefined): string {
  return `${pypiBaseUrl(base)}/pypi/${PYPI_PROJECT}/json`;
}

export function updateCachePath(root: string): string {
  return path.join(root, "update-check.json");
}

/** The cached check, or null when it is missing or invalid. */
export function readUpdateCheck(root: string): UpdateCheckRecord | null {
  try {
    const raw = JSON.parse(readFileSync(updateCachePath(root), "utf8")) as Partial<UpdateCheckRecord> | null;
    if (!raw || typeof raw.latestVersion !== "string" || raw.latestVersion.trim() === "") return null;
    if (typeof raw.checkedAt !== "string" || Number.isNaN(Date.parse(raw.checkedAt))) return null;
    if (typeof raw.source !== "string" || !/^https?:\/\//.test(raw.source)) return null;
    return { latestVersion: raw.latestVersion, checkedAt: raw.checkedAt, source: raw.source };
  } catch {
    return null;
  }
}

export async function writeUpdateCheck(root: string, record: UpdateCheckRecord): Promise<void> {
  const file = updateCachePath(root);
  const temp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
    await rename(temp, file);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export function isUpdateCheckStale(record: UpdateCheckRecord | null, now: number = Date.now(), ttl = UPDATE_TTL_MS): boolean {
  if (!record) return true;
  const at = Date.parse(record.checkedAt);
  if (Number.isNaN(at)) return true;
  return now - at >= ttl;
}

export type FetchJson = (url: string, o: { env: NodeJS.ProcessEnv; signal?: AbortSignal; onUrl?: (url: string) => void }) => Promise<unknown>;

/**
 * Whether two metadata URLs name the same source. A check record stores the configured URL it was
 * made against, so the identity is the URL itself: a different path on the same origin (two
 * tenants of one mirror host, say) is a different source, and an offer cached from it must not
 * stay actionable under the new configuration.
 */
export function sameMetadataSource(a: string, b: string): boolean {
  try {
    const left = new URL(a);
    const right = new URL(b);
    return left.protocol === "https:" && right.protocol === "https:" && left.href === right.href;
  } catch {
    return false;
  }
}

export type CheckOptions = {
  pypiBase: string | null | undefined;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  now?: () => Date;
  fetchJson?: FetchJson;
};

/**
 * Ask PyPI for graphifyy's `info.version`. The returned record names the configured metadata URL
 * the check was made against, so a later resolution can prove the offer came from the source now
 * configured. (The fetch itself may follow a same-host, same-scheme redirect; that does not make
 * the answer another source's — but a different configured URL, even on the same origin, is one.)
 * Anything malformed throws; the caller treats it as `unknown`.
 */
export async function checkForUpdate(o: CheckOptions): Promise<UpdateCheckRecord> {
  const source = pypiProjectUrl(o.pypiBase ?? null);
  const fetchJson = o.fetchJson ?? ((url, opts) => defaultFetchJson(url, { env: opts.env ?? {}, signal: opts.signal, onUrl: opts.onUrl }));
  const body = (await fetchJson(source, { env: o.env ?? {}, signal: o.signal })) as { info?: { version?: unknown } } | null;
  const raw = body?.info?.version;
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("PyPI metadata has no graphifyy version");
  const latestVersion = raw.trim();
  // A version the comparator cannot parse is not an offer.
  if (releaseVersion(latestVersion) === null) throw new Error(`PyPI returned an unparseable version: ${latestVersion}`);
  return { latestVersion, checkedAt: (o.now?.() ?? new Date()).toISOString(), source };
}

/**
 * Compose the page's update block. `installedVersion` is the active tree's version, never a failed or
 * pending candidate's; `upgraded` means a candidate lock is in effect. The pre-release guard from §3
 * is applied here, where the installed version is known.
 */
export function updateInfo(args: {
  bundledVersion: string;
  installedVersion: string;
  upgraded: boolean;
  offline: boolean;
  record: UpdateCheckRecord | null;
  checking?: boolean;
}): UpdateInfo {
  const { bundledVersion, installedVersion, upgraded, offline, record } = args;
  const offered = record ? offerableVersion(record.latestVersion, installedVersion) : null;
  let state: UpdateState;
  if (offline) state = "disabled";
  else if (!record) state = "unknown";
  else if (offered !== null && compareVersions(offered, installedVersion) > 0) state = "available";
  else state = "up-to-date";
  return {
    state,
    installedVersion,
    // The last successful check's answer, even while the pre-release guard keeps it out of `available`.
    latestVersion: record?.latestVersion ?? null,
    bundledVersion,
    upgraded,
    checkedAt: record?.checkedAt ?? null,
    checking: args.checking === true,
  };
}

export type UpdateServiceOptions = {
  root: string;
  /** The configured source for the next check (the current setting, not the cached one). */
  pypiBase: () => string | null | undefined;
  offline: () => boolean;
  env?: () => NodeJS.ProcessEnv;
  fetchJson?: FetchJson;
  /** Milliseconds; tests pass a clock. */
  now?: () => number;
};

export type UpdateService = {
  current(): UpdateCheckRecord | null;
  checking(): boolean;
  /** Start a lazy refresh when the record is stale, absent, or from another source. Never throws. */
  refreshIfStale(): void;
  /** Manual "check now": forces a refresh (still silent on failure) and awaits it. */
  checkNow(signal?: AbortSignal): Promise<UpdateCheckRecord | null>;
  /**
   * `checkNow`, also naming the source the awaited check asked. A check already running is joined,
   * and it may have started for a source that has since been replaced, so a caller that judges a
   * failure needs the source that was actually asked, not the one configured when it called.
   */
  checkNowAttempt(signal?: AbortSignal): Promise<UpdateCheckAttempt>;
};

export type UpdateCheckAttempt = { record: UpdateCheckRecord | null; source: string };

/**
 * One daemon's view of the check cache: memory plus the on-disk file so a restart does not re-check
 * inside the TTL. Failed attempts back off for one TTL in memory, so a broken network never turns a
 * page refresh into repeated PyPI requests (D4: no nagging). A manual check bypasses the backoff.
 */
export function createUpdateService(o: UpdateServiceOptions): UpdateService {
  let record = readUpdateCheck(o.root);
  let running = false;
  let failedAt = 0;
  /** The source whose check failed; a different source is not backed off. */
  let failedSource: string | null = null;
  let job: Promise<UpdateCheckRecord | null> | null = null;
  /** The source the running `job` asked; a joined check reports it, not the current setting. */
  let jobSource = "";
  const now = () => o.now?.() ?? Date.now();
  const source = () => pypiProjectUrl(o.pypiBase());
  const stale = () => record === null || !sameMetadataSource(record.source, source()) || isUpdateCheckStale(record, now());

  function run(signal?: AbortSignal): Promise<UpdateCheckRecord | null> {
    if (running && job) return job;
    running = true;
    const attempted = source();
    jobSource = attempted;
    job = (async () => {
      try {
        const next = await checkForUpdate({
          pypiBase: o.pypiBase(),
          env: o.env?.() ?? {},
          signal,
          now: () => new Date(now()),
          fetchJson: o.fetchJson,
        });
        record = next;
        failedAt = 0;
        failedSource = null;
        await writeUpdateCheck(o.root, next).catch(() => {
          // The check is daemon state; failing to persist it must not fail the check.
        });
        return next;
      } catch {
        failedAt = now();
        failedSource = attempted;
        return null;
      } finally {
        running = false;
        job = null;
      }
    })();
    return job;
  }

  return {
    current: () => record,
    checking: () => running,
    refreshIfStale() {
      if (o.offline() || running || !stale()) return;
      // A failed source backs off for one TTL; changing the source is the usual reason to set a
      // mirror, so it must not stay silent for a day (CodeRabbit).
      if (failedAt !== 0 && failedSource === source() && now() - failedAt < UPDATE_TTL_MS) return;
      void run();
    },
    async checkNow(signal?: AbortSignal) {
      if (o.offline()) return null;
      return run(signal);
    },
    async checkNowAttempt(signal?: AbortSignal) {
      if (o.offline()) return { record: null, source: source() };
      // `run` sets `jobSource` synchronously, for a new check and a joined one alike.
      const pending = run(signal);
      const asked = jobSource;
      return { record: await pending, source: asked };
    },
  };
}
