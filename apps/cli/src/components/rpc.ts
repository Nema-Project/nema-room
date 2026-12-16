// The daemon's component RPC: what the settings page and the graph entry points ask and start. Nothing here
// downloads on its own: `components.install` runs only when the caller says the person confirmed the offer,
// and the offer it confirmed (size, location, hosts) is the one `components.status` reported.
import os from "node:os";
import path from "node:path";
import { rm } from "node:fs/promises";
import { CodedError, DAEMON_ERROR, GraphifyUnavailableStatusSchema, type GraphifyError } from "@nema/shared";
import { loadConfig, saveConfig, normalizeMirrorUrl, type NemaConfig } from "../config.js";
import { candidateFile, staleCandidates, type CandidateLock } from "./candidate.js";
import { sourceUrls } from "./download.js";
import { acquireInstallLock, installComponent, revertToBundled, verifyLockHeld, type InstallOptions } from "./install.js";
import { currentPlatform, readLock, resolveTarget, shippedLockPath } from "./lock.js";
import { resolveCandidate, type ResolveInput, type ResolvedCandidate } from "./resolver.js";
import { compareVersions } from "./version.js";
import { assertComponent, activeComponent, componentRoot, componentStatusSync, installedEffective, isOffline, type ComponentEnv } from "./store.js";
import {
  createUpdateService,
  DEFAULT_PYPI_BASE,
  isUpdateCheckStale,
  pypiProjectUrl,
  readUpdateCheck,
  sameMetadataSource,
  updateInfo,
  type FetchJson,
  type UpdateCheckRecord,
  type UpdateInfo,
  type UpdateService,
} from "./updateCheck.js";
import { ComponentInstallError, type ComponentName, type ComponentStatus, type FailureReason } from "./types.js";
import type { RpcRouter } from "../daemon/rpc.js";
import type { ReadinessReply } from "@nema/shared";
import type { VersionProbe } from "../agentClis.js";

export const PYTHON_MIRROR_ENV = "NEMA_GRAPHIFY_PYTHON_MIRROR";
export const PYPI_BASE_ENV = "NEMA_GRAPHIFY_PYPI_BASE";

type Setting<T> = {
  /** What an install uses: the environment variable when set, otherwise the saved setting. */
  value: T;
  /** Where `value` came from; null when neither is set. */
  source: "env" | "config" | null;
  /** The saved setting, shown in the field even while an environment variable overrides it. */
  config: T;
};

export type ComponentOffer = {
  lockHash: string;
  /** Sum of the lock's `size` fields for this platform. */
  totalBytes: number;
  /** The component directory, e.g. ~/.nema/runtime/graphify. */
  location: string;
  /** Hosts the download contacts, after mirrors. */
  hosts: string[];
};

export type ComponentView = {
  name: ComponentName;
  status: ComponentStatus;
  /** What a confirmed install would download; null when this platform has no build or the lock is unreadable. */
  offer: ComponentOffer | null;
  /** Why no offer could be made (an unusable mirror address, an unreadable lock). */
  offerError?: string;
  /**
   * Candidate files this build can no longer use (a newer shipped pin, a changed Python line).
   * §6 leaves deleting them to the person; the page offers it explicitly.
   */
  staleCandidates?: Array<{ lockHash: string; graphifyy: string; python: string }>;
  /**
   * Set only on a `components.cancel` answer: whether the attempt it stopped really was cancelled.
   * An install that completed anyway (the cancel landed after activation) answers `false`, so the
   * caller reports the finished install, not a cancel.
   */
  cancelled?: boolean;
  /** The update check (#280 §7). Never an error surface: failures read as `unknown`. */
  update: UpdateInfo;
  settings: {
    pythonMirror: Setting<string | null>;
    pypiBase: Setting<string | null>;
    offline: Setting<boolean>;
  };
};

const isAbort = (error: unknown) => error instanceof Error && error.name === "AbortError";

const nonEmpty = (value: string | undefined): value is string => typeof value === "string" && value.trim() !== "";

/** process.env with the saved mirrors filled in where the variable is unset: an environment variable always wins. */
export function componentProcessEnv(config: Pick<NemaConfig, "components">, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  const saved = config.components;
  if (!nonEmpty(env[PYTHON_MIRROR_ENV]) && saved?.pythonMirror) out[PYTHON_MIRROR_ENV] = saved.pythonMirror;
  if (!nonEmpty(env[PYPI_BASE_ENV]) && saved?.pypiBase) out[PYPI_BASE_ENV] = saved.pypiBase;
  return out;
}

/** The configured PyPI base for the check and the resolver: the environment variable wins over the saved field. */
export function configuredPypiBase(cfg: Pick<NemaConfig, "components">, env: NodeJS.ProcessEnv = process.env): string | null {
  if (nonEmpty(env[PYPI_BASE_ENV])) return env[PYPI_BASE_ENV].trim();
  return cfg.components?.pypiBase ?? null;
}

/** Keep only a check result that answered from the source the next resolution will use. */
function recordForSource(record: UpdateCheckRecord | null, pypiBase: string | null): UpdateCheckRecord | null {
  if (!record) return null;
  return sameMetadataSource(record.source, pypiProjectUrl(pypiBase)) ? record : null;
}

function stringSetting(env: NodeJS.ProcessEnv, name: string, saved: string | undefined): Setting<string | null> {
  if (nonEmpty(env[name])) return { value: env[name]!.trim(), source: "env", config: saved ?? null };
  return { value: saved ?? null, source: saved ? "config" : null, config: saved ?? null };
}

function offlineSetting(env: NodeJS.ProcessEnv, saved: boolean | undefined): Setting<boolean> {
  if (isOffline({ env })) return { value: true, source: "env", config: saved === true };
  return { value: saved === true, source: saved === true ? "config" : null, config: saved === true };
}

/** The installer's environment for a config: saved mirrors where no variable is set, the saved offline switch. */
export function componentEnvFor(cfg: NemaConfig, processEnv: NodeJS.ProcessEnv = process.env, components: Omit<ComponentEnv, "env" | "offline"> = {}): ComponentEnv {
  return { ...components, env: componentProcessEnv(cfg, processEnv), offline: cfg.components?.offline === true };
}

/**
 * Status, install offer, update block and settings for one component, read from the store and the
 * shipped lock. Shared by the daemon's `components.status` and the `nema components` CLI, which works
 * without a running daemon. `record` is the daemon's in-memory check (a CLI call reads the disk cache);
 * `checking` is true while a lazy refresh runs, so the page keeps polling for its result.
 */
export function componentView(
  name: ComponentName,
  o: {
    cfg: NemaConfig;
    processEnv?: NodeJS.ProcessEnv;
    components?: Omit<ComponentEnv, "env" | "offline">;
    record?: UpdateCheckRecord | null;
    checking?: boolean;
  },
): ComponentView {
  const processEnv = o.processEnv ?? process.env;
  const cfg = o.cfg;
  const env = componentEnvFor(cfg, processEnv, o.components);
  const settings = {
    pythonMirror: stringSetting(processEnv, PYTHON_MIRROR_ENV, cfg.components?.pythonMirror),
    pypiBase: stringSetting(processEnv, PYPI_BASE_ENV, cfg.components?.pypiBase),
    offline: offlineSetting(processEnv, cfg.components?.offline),
  };
  const pypiBase = configuredPypiBase(cfg, processEnv);
  let status: ComponentStatus;
  let offer: ComponentOffer | null = null;
  let offerError: string | undefined;
  let stale: ComponentView["staleCandidates"];
  let bundledVersion = "";
  let installed = null as ReturnType<typeof installedEffective>;
  let activeCandidateVersion: string | null = null;
  try {
    const lock = readLock(env.lockPath ?? shippedLockPath());
    bundledVersion = lock.graphifyy;
    const active = activeComponent(name, env);
    installed = installedEffective(name, env);
    status = componentStatusSync(name, env);
    const bundle = resolveTarget(lock, env.platform);
    // An upgraded install's repair/reinstall is the active effective lock (shipped Python plus
    // the candidate's wheels), not the bundled one: installing the bundle is Revert's job.
    const upgradedLock = active?.candidate && active.pointer.active === active.lockHash ? active : null;
    // A candidate the pointer names is in effect even when its tree is damaged (the launcher is
    // gone, so `installedEffective` reads null): the page must still offer Revert for it.
    if (upgradedLock) activeCandidateVersion = upgradedLock.graphifyy;
    const target = upgradedLock?.target ?? (bundle.ok ? bundle.target : null);
    const hash = upgradedLock?.lockHash ?? (bundle.ok ? bundle.lockHash : null);
    const bytes = upgradedLock?.totalBytes ?? (bundle.ok ? bundle.totalBytes : null);
    if (target && hash !== null && bytes !== null) {
      try {
        const hosts = [...new Set(sourceUrls(target, env.env ?? {}, upgradedLock === null).map((url) => new URL(url).host))];
        offer = { lockHash: hash, totalBytes: bytes, location: componentRoot(name, env), hosts };
      } catch (error) {
        offerError = error instanceof Error ? error.message : String(error);
      }
    }
    // §6: a candidate this build cannot use (a newer pin, a changed Python line) is shown so the
    // page can offer to delete it; the active and previous candidates are never offered there.
    const keep = new Set([active?.pointer.active, active?.pointer.previous].filter((value): value is string => typeof value === "string"));
    const staleList = staleCandidates(componentRoot(name, env), lock, env.platform ?? currentPlatform()).filter((row) => !keep.has(row.lockHash));
    if (staleList.length > 0) stale = staleList;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    status = { state: "failed", name, lockHash: null, reason: "lock-unreadable", detail, at: null };
    offerError = detail;
  }
  let record = recordForSource(o.record !== undefined ? o.record : readUpdateCheck(componentRoot(name, env)), pypiBase);
  const update = updateInfo({
    bundledVersion: bundledVersion || installed?.graphifyy || "",
    installedVersion: installed?.graphifyy ?? activeCandidateVersion ?? bundledVersion,
    upgraded: installed?.upgraded === true || activeCandidateVersion !== null,
    offline: isOffline(env),
    record,
    checking: o.checking === true,
  });
  return { name, status, offer, ...(offerError !== undefined ? { offerError } : {}), ...(stale !== undefined ? { staleCandidates: stale } : {}), update, settings };
}

export type ComponentRpcOptions = {
  nemaHome: string;
  getConfig?: () => NemaConfig;
  /** Store root, lock and platform; tests pass temp directories and a fixture lock. */
  components?: Omit<ComponentEnv, "env" | "offline">;
  /** The daemon's environment; defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** The installer; tests pass a fake. */
  install?: (name: string, o: InstallOptions) => Promise<ComponentStatus>;
  /** The revert; tests pass a fake. */
  revert?: (name: string, o: InstallOptions) => Promise<ComponentStatus>;
  /** The upgrade resolver; tests pass a fake so no pip or PyPI metadata is used. */
  resolve?: (input: ResolveInput) => Promise<ResolvedCandidate>;
  /** PyPI metadata fetch for the check; tests pass a fake. */
  fetchJson?: FetchJson;
  /** Clock for the check cache; tests pass a fixed one. */
  now?: () => Date;
  /** Agent CLI detection for the settings page (detection and guidance only). */
  detectAgents?: () => Promise<unknown>;
  /** First-run readiness (#302); tests pass a fake. Defaults to `computeReadiness` over this home. */
  readiness?: (o: { force: boolean }) => Promise<ReadinessReply>;
  /** The Codex CLI home a compat login is read from; defaults to `$CODEX_HOME` or `~/.codex`, as the adapters do. */
  codexHome?: string;
  /** The `--version` probe readiness shares across calls (30-second success cache); tests pass a fake executor. */
  versionProbe?: VersionProbe;
};

function nameParam(params: unknown): ComponentName {
  const name = (params as { name?: unknown } | null)?.name ?? "graphify";
  if (typeof name !== "string") throw new Error("invalid component params");
  assertComponent(name);
  return name;
}

type RunningJob = {
  controller: AbortController;
  done: Promise<unknown>;
  aborted: boolean;
  /** Known once a resolution produced the effective lock; the snapshot then reports install progress. */
  target: { lockHash: string; totalBytes: number } | null;
};

/**
 * Registers `components.status`, `components.install`, `components.upgrade`, `components.revert`,
 * `components.check`, `components.cancel`, `components.configure`, `agents.detect` and
 * `agents.readiness`. An install runs in the background and is followed through `components.status`,
 * whose `installing` state carries its progress; the RPC that starts it answers at once.
 */
export function registerComponentHandlers(rpc: RpcRouter, o: ComponentRpcOptions): { close(): Promise<void> } {
  const config = () => (o.getConfig ?? (() => loadConfig(o.nemaHome)))();
  const running = new Map<ComponentName, RunningJob>();
  // Once close() starts, no new job or resolver may start, including one whose awaited check
  // resumes after shutdown began. Setting this before the job snapshot closes that window.
  let closed = false;
  const abortError = (): Error => {
    const error = new Error("The component service is shutting down");
    error.name = "AbortError";
    return error;
  };
  // The outcome of the last finished attempt, kept past the job so the page can report a failed
  // upgrade resolution or installation (the RPC answers before the job runs). A successful
  // attempt clears it; a check failure never sets it (D4: checks stay quiet).
  const lastError = new Map<ComponentName, { reason: FailureReason; detail: string; at: string }>();

  const componentEnv = (cfg: NemaConfig): ComponentEnv => componentEnvFor(cfg, o.env ?? process.env, o.components);

  // One check service for the daemon's lifetime: its memory record and in-flight refresh span calls.
  let updateService: UpdateService | undefined;
  const service = (): UpdateService => {
    updateService ??= createUpdateService({
      root: componentRoot("graphify", componentEnv(config())),
      pypiBase: () => configuredPypiBase(config(), o.env ?? process.env),
      offline: () => isOffline(componentEnv(config())),
      env: () => componentEnv(config()).env ?? process.env,
      fetchJson: o.fetchJson,
      now: o.now ? () => o.now!().getTime() : undefined,
    });
    return updateService;
  };

  function view(name: ComponentName): ComponentView {
    const cfg = config();
    const checks = service();
    // §3: a stale cache refreshes lazily. There is nothing to compare until a component is
    // installed, so a fresh page never contacts PyPI; a manual check still forces one.
    const installed = (() => {
      try {
        return installedEffective(name, componentEnv(cfg));
      } catch {
        return null;
      }
    })();
    if (installed) checks.refreshIfStale();
    const current = componentView(name, {
      cfg,
      processEnv: o.env ?? process.env,
      components: o.components,
      record: checks.current(),
      checking: checks.checking(),
    });
    const failure = lastError.get(name);
    const withError: ComponentView = failure ? { ...current, update: { ...current.update, lastError: failure } } : current;
    // Between the resolution and the installer taking its lock, the store does not know yet; this
    // process does. Report `checking` so the page keeps polling, but leave the active version
    // displayed until the effective lock is known (a failed resolution never changes it).
    const job = running.get(name);
    if (job && !job.target) return { ...withError, update: { ...withError.update, checking: true } };
    if (job?.target && withError.status.state !== "installing") {
      const { target } = job;
      return { ...withError, status: { state: "installing", name, lockHash: target.lockHash, progress: { phase: "download", downloadedBytes: 0, totalBytes: target.totalBytes, file: null } } };
    }
    return withError;
  }

  function start(name: ComponentName): RunningJob {
    if (closed) throw abortError();
    const job: RunningJob = { controller: new AbortController(), done: Promise.resolve(), aborted: false, target: null };
    running.set(name, job);
    // A new attempt supersedes the previous outcome; a failure is recorded when it lands.
    lastError.delete(name);
    return job;
  }

  function finish(name: ComponentName, job: RunningJob, label: string): void {
    job.done = job.done
      .then((result: unknown) => {
        const status = result as ComponentStatus | undefined;
        if (status?.state === "failed" && status.at) {
          lastError.set(name, { reason: status.reason, detail: status.detail, at: status.at });
        } else if (status?.state === "installed") {
          lastError.delete(name);
        }
      })
      .catch((error: unknown) => {
        // A cancel is the caller's outcome, not an installer failure: remember it for the cancel
        // answer instead of logging it. Anything else is what slipped past the installer; keep it
        // for the page, which no longer polls once the job is gone.
        if (isAbort(error) || job.controller.signal.aborted) {
          job.aborted = true;
          return;
        }
        console.error(`[nema] component ${label} ${name} failed`, error);
        const detail = error instanceof Error ? error.message : String(error);
        lastError.set(name, {
          reason: error instanceof ComponentInstallError ? error.reason : /offer changed|confirm again/i.test(detail) ? "offer-changed" : "network",
          detail,
          at: new Date().toISOString(),
        });
      })
      .finally(() => {
        if (running.get(name) === job) running.delete(name);
      });
  }

  rpc.register("components.status", async () => ({ components: [view("graphify")] }));

  rpc.register("components.check", async () => {
    // Manual "check now": forces a refresh and awaits it, still quiet on failure.
    await service().checkNow();
    return { components: [view("graphify")] };
  });

  rpc.register("components.install", async (params) => {
    const name = nameParam(params);
    // The page shows the offer and asks; only its yes reaches here. Anything else is refused, never a silent download.
    if ((params as { confirmed?: unknown } | null)?.confirmed !== true) throw new Error("component install needs the user's confirmation");
    if (running.has(name)) return view(name);
    const current = view(name);
    // An installed component stays put unless the caller asked for a repair: `force` re-downloads, re-verifies
    // and re-activates the same version. An install already running is never started twice.
    const force = (params as { force?: unknown } | null)?.force === true;
    if (current.status.state === "installing" || (current.status.state === "installed" && !force)) return current;
    if (!current.offer) {
      const refused = new Error(current.offerError ?? (current.status.state === "failed" ? current.status.detail : "component cannot be installed here"));
      // A failed status says why in the UI language through the Graphify facts the page already renders (#299 batch 1).
      const status = GraphifyUnavailableStatusSchema.safeParse(current.status).data;
      if (status?.state === "failed") throw Object.assign(refused, { graphifyError: { code: "graphify-unavailable", state: "failed", status } satisfies GraphifyError });
      throw refused;
    }
    // The yes was for one lock's download; a different one (the program was upgraded meanwhile) is asked again.
    const expected = (params as { lockHash?: unknown }).lockHash;
    if (expected !== undefined && expected !== current.offer.lockHash) throw new CodedError(DAEMON_ERROR.componentOfferChanged, "the component offer changed; confirm again");
    const job = start(name);
    job.target = { lockHash: current.offer.lockHash, totalBytes: current.offer.totalBytes };
    const offerHash = current.offer.lockHash;
    const install = o.install ?? installComponent;
    job.done = Promise.resolve().then(() => {
      if (closed || job.controller.signal.aborted) throw abortError();
      // A repair of an upgraded install re-installs the active effective lock (shipped Python plus
      // the candidate's wheels). Falling back to the bundled lock here would silently downgrade.
      // A plain install (no force) carries it too when the confirmed offer is the active candidate
      // itself — the offer `components.status` makes when the active tree is damaged (a deleted
      // launcher) and a plain install must restore it.
      const targetEnv = componentEnv(config());
      let repair: { lock?: NonNullable<InstallOptions["lock"]>; candidate?: CandidateLock; repairLockHash: string } | null = null;
      try {
        const active = activeComponent(name, targetEnv);
        if (active?.candidate && active.pointer.active === active.lockHash && (force || offerHash === active.lockHash)) {
          repair = { lock: active.lock, candidate: active.candidate, repairLockHash: active.lockHash };
        } else if (active && active.pointer.active !== null && (force || offerHash === active.lockHash)) {
          // A bundled install carries the active effective hash as its identity with and without
          // force: the confirmation happened before this job took the install lock, so an upgrade
          // that committed in between must abort the install under the lock instead of letting it
          // activate the bundled tree over the newer version. Force stays the opt-in for
          // reinstalling an intact tree; a plain install carries the identity when the confirmed
          // offer is the active bundled effective lock — the offer `components.status` makes for a
          // damaged bundled tree. A first install (no active pointer) carries none and proceeds.
          repair = { repairLockHash: active.lockHash };
        }
      } catch {
        // An unreadable store surfaces through the installer's own status.
      }
      // The confirmed hash goes to the installer as well: it re-reads the lock in prepare, and a
      // lock that changed since the confirmation must not be installed under the old yes.
      return install(name, {
        env: targetEnv,
        signal: job.controller.signal,
        force,
        expectedLockHash: typeof expected === "string" ? expected : undefined,
        ...(repair ?? {}),
      });
    });
    finish(name, job, "install");
    return view(name);
  });

  rpc.register("components.upgrade", async (params) => {
    const name = nameParam(params);
    const row = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
    if (row.confirmed !== true) throw new Error("component upgrade needs the user's confirmation");
    if (running.has(name)) return view(name);
    if (isOffline(componentEnv(config()))) throw new Error("component downloads are turned off (offline mode)");
    const version = row.version;
    if (typeof version !== "string" || version.trim() === "") throw new Error("component upgrade needs the offered version");
    const targetVersion = version.trim();
    const cfg = config();
    const env = componentEnv(cfg);
    const installed = installedEffective(name, env);
    if (!installed) throw new Error("graphify must be installed before it can be upgraded");
    // D2: the floor moves only up. The check already hides a version at or below the active one,
    // but the RPC is a boundary: a direct caller must not install a downgrade.
    if (compareVersions(targetVersion, installed.graphifyy) <= 0) throw new Error(`graphifyy ${targetVersion} is not newer than the installed ${installed.graphifyy}`);
    let base = configuredPypiBase(cfg, o.env ?? process.env);
    const checks = service();
    let record = checks.current();
    // Whether the source the re-check asked differs from the one configured after it; a failed
    // re-check against the configured source is reported as the check failing, not as a source change.
    let sourceMoved = false;
    // §5 step 1: the target is the version the check offered, against the same source. A stale
    // record, a source change, or a version mismatch means re-check first.
    if (!record || !sameMetadataSource(record.source, pypiProjectUrl(base)) || isUpdateCheckStale(record, (o.now?.() ?? new Date()).getTime())) {
      // A check already running is joined, and it may have started for a source that has since been
      // replaced; compare with the source it actually asked, not the one configured at this call.
      const attempt = await checks.checkNowAttempt();
      record = attempt.record;
      // The check awaited the network: a second upgrade, install or revert may have started, and
      // the settings may have changed (offline, another source) while it ran. Re-read both before
      // claiming the running slot, so a late answer cannot start a second resolver or cross the
      // source/offline posture the person set. A daemon shutdown during the await wins: it must
      // not start a resolver after close() has returned.
      if (closed) throw abortError();
      if (running.has(name)) return view(name);
      if (isOffline(componentEnv(config()))) throw new Error("component downloads are turned off (offline mode)");
      // The source may have changed too: re-read it, so the record is judged against — and the
      // resolver runs against — the source configured now, not the one captured before the await.
      base = configuredPypiBase(config(), o.env ?? process.env);
      sourceMoved = !sameMetadataSource(attempt.source, pypiProjectUrl(base));
    }
    // The re-check failed (network, HTTP, malformed metadata) and the source is the one it asked:
    // nothing changed, so say the check failed rather than ask the person to confirm a change.
    if (!record && !sourceMoved) throw new CodedError(DAEMON_ERROR.componentUpdateCheckFailed, "the update check failed; try again later");
    if (!record || !sameMetadataSource(record.source, pypiProjectUrl(base))) throw new CodedError(DAEMON_ERROR.componentOfferChanged, "the update source changed; confirm again");
    if (record.latestVersion !== targetVersion) throw new CodedError(DAEMON_ERROR.componentOfferChanged, "the update offer changed; confirm again");
    const root = componentRoot(name, env);
    const resolve = o.resolve ?? resolveCandidate;
    const install = o.install ?? installComponent;
    const job = start(name);
    job.done = (async () => {
      if (closed || job.controller.signal.aborted) throw abortError();
      const resolved = await resolve({
        shipped: readLock(env.lockPath ?? shippedLockPath()),
        platform: env.platform ?? currentPlatform(),
        targetVersion,
        pypiBase: base ?? DEFAULT_PYPI_BASE,
        env: env.env ?? process.env,
        // The resolver copies the interpreter from the active tree; it never touches it.
        activeTree: path.join(root, installed.lockHash),
        scratchRoot: os.tmpdir(),
        now: o.now,
        signal: job.controller.signal,
      });
      // A close() while the resolver ran must not let its result reach publication.
      if (closed || job.controller.signal.aborted) throw abortError();
      // The candidate is published by the installer while it holds the install lock (P1-1):
      // a concurrent repair/import prune cannot remove it, and a newer version that committed
      // in the meantime is never overwritten. Resolution itself writes nothing.
      job.target = { lockHash: resolved.effective.lockHash, totalBytes: resolved.effective.totalBytes };
      return install(name, {
        env,
        signal: job.controller.signal,
        lock: resolved.effective.lock,
        candidate: resolved.candidate,
        expectedLockHash: resolved.effective.lockHash,
      });
    })();
    finish(name, job, "upgrade");
    return view(name);
  });

  rpc.register("components.revert", async (params) => {
    const name = nameParam(params);
    if (running.has(name)) return view(name);
    const cfg = config();
    const env = componentEnv(cfg);
    // A revert with nothing installed would fall through to a full download with no offer shown
    // (CodeRabbit). The page only shows Revert for an upgraded install; refuse the boundary case.
    const active = activeComponent(name, env);
    if (!active || active.pointer.active === null) throw new Error("graphify must be installed before it can be reverted");
    const revert = o.revert ?? revertToBundled;
    const job = start(name);
    try {
      const shipped = readLock(env.lockPath ?? shippedLockPath());
      const resolved = resolveTarget(shipped, env.platform ?? currentPlatform());
      if (resolved.ok) job.target = { lockHash: resolved.lockHash, totalBytes: resolved.totalBytes };
    } catch {
      // An unreadable lock surfaces through status like any other lock problem.
    }
    job.done = Promise.resolve().then(() => {
      // Defense in depth: a close() or cancel that landed while this job was queued must not let
      // the revert mutate the store after shutdown.
      if (closed || job.controller.signal.aborted) throw abortError();
      return revert(name, { env, signal: job.controller.signal });
    });
    finish(name, job, "revert");
    return view(name);
  });

  rpc.register("components.deleteCandidate", async (params) => {
    const name = nameParam(params);
    const lockHash = (params as { lockHash?: unknown } | null)?.lockHash;
    if (typeof lockHash !== "string" || !/^[a-f0-9]{64}$/.test(lockHash)) throw new Error("invalid candidate lock hash");
    if (running.has(name)) throw new Error("a component install is running; try again when it finishes");
    const env = componentEnv(config());
    const root = componentRoot(name, env);
    const { release, token } = await acquireInstallLock(root);
    try {
      const shipped = readLock(env.lockPath ?? shippedLockPath());
      const platform = env.platform ?? currentPlatform();
      const active = activeComponent(name, env);
      const keep = new Set([active?.pointer.active, active?.pointer.previous].filter((value): value is string => typeof value === "string"));
      // Re-read under the lock: the file must still be a candidate this build cannot use, and
      // never the active or previous one. Deleting a candidate is not a prerequisite for revert
      // (the bundled tree is retained), so only the record and its inert tree are removed.
      const stale = staleCandidates(root, shipped, platform).some((row) => row.lockHash === lockHash && !keep.has(lockHash));
      if (!stale) throw new Error("that candidate is not a removable stale candidate");
      await verifyLockHeld(root, token);
      await rm(candidateFile(root, lockHash), { force: true });
      await rm(path.join(root, lockHash), { recursive: true, force: true });
    } finally {
      await release().catch((releaseError: unknown) => {
        console.error(`[nema] component candidate delete finished, but releasing the install lock failed`, releaseError);
      });
    }
    return view(name);
  });

  rpc.register("components.cancel", async (params) => {
    const name = nameParam(params);
    const job = running.get(name);
    if (!job) return view(name);
    job.controller.abort();
    await job.done;
    // Whether the attempt really stopped: a cancel that landed after activation finds a finished
    // install, and the answer says so instead of letting the caller report a cancel that was not.
    return { ...view(name), cancelled: job.aborted };
  });

  rpc.register("components.configure", async (params) => {
    const name = nameParam(params);
    const row = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
    const next: NonNullable<NemaConfig["components"]> = { ...(config().components ?? {}) };
    for (const key of ["pythonMirror", "pypiBase"] as const) {
      if (!(key in row)) continue;
      const value = row[key];
      if (value === null || (typeof value === "string" && value.trim() === "")) delete next[key];
      else if (typeof value === "string") next[key] = normalizeMirrorUrl(value.trim());
      else throw new Error(`invalid ${key}`);
    }
    if ("offline" in row) {
      if (typeof row.offline !== "boolean") throw new Error("invalid offline");
      if (row.offline) next.offline = true;
      else delete next.offline;
    }
    saveConfig(o.nemaHome, { components: Object.keys(next).length > 0 ? next : undefined });
    return view(name);
  });

  rpc.register("agents.detect", async () => {
    const detect = o.detectAgents ?? (async () => (await import("../agentClis.js")).detectAgentClis());
    return { agents: await detect() };
  });

  // One probe for the daemon's lifetime, so the success cache and the shared in-flight probe span calls.
  let probe: VersionProbe | undefined = o.versionProbe;
  rpc.register("agents.readiness", async (params) => {
    const raw = (params && typeof params === "object" ? params : {}) as { force?: unknown };
    if (raw.force !== undefined && typeof raw.force !== "boolean") throw new Error("invalid force");
    const force = raw.force === true;
    if (o.readiness) return o.readiness({ force });
    const [{ computeReadiness }, { VersionProbe: Probe }, { defaultCodexHome }] = await Promise.all([
      import("../agents/readiness.js"),
      import("../agentClis.js"),
      import("../direct/codexLogin.js"),
    ]);
    probe ??= new Probe();
    return computeReadiness({ nemaHome: o.nemaHome, codexHome: o.codexHome ?? defaultCodexHome(), config: config(), force, probe });
  });

  return {
    async close() {
      closed = true;
      const jobs = [...running.values()];
      for (const job of jobs) job.controller.abort();
      await Promise.all(jobs.map((job) => job.done));
    },
  };
}
