// The daemon's component RPC: what the settings page and the graph entry points ask and start. Nothing here
// downloads on its own: `components.install` runs only when the caller says the person confirmed the offer,
// and the offer it confirmed (size, location, hosts) is the one `components.status` reported.
import os from "node:os";
import path from "node:path";
import { CodedError, DAEMON_ERROR, GraphifyUnavailableStatusSchema, type GraphifyError } from "@nema/shared";
import { loadConfig, saveConfig, normalizeMirrorUrl, type NemaConfig } from "../config.js";
import { writeCandidate } from "./candidate.js";
import { sourceUrls } from "./download.js";
import { installComponent, revertToBundled, type InstallOptions } from "./install.js";
import { currentPlatform, readLock, resolveTarget, shippedLockPath } from "./lock.js";
import { resolveCandidate, type ResolveInput, type ResolvedCandidate } from "./resolver.js";
import { compareVersions } from "./version.js";
import { assertComponent, componentRoot, componentStatusSync, installedEffective, isOffline, type ComponentEnv } from "./store.js";
import {
  createUpdateService,
  DEFAULT_PYPI_BASE,
  isUpdateCheckStale,
  pypiProjectUrl,
  readUpdateCheck,
  updateInfo,
  type FetchJson,
  type UpdateCheckRecord,
  type UpdateInfo,
  type UpdateService,
} from "./updateCheck.js";
import type { ComponentName, ComponentStatus } from "./types.js";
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
  return record.source === pypiProjectUrl(pypiBase) ? record : null;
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
  let bundledVersion = "";
  let installed = null as ReturnType<typeof installedEffective>;
  try {
    const lock = readLock(env.lockPath ?? shippedLockPath());
    bundledVersion = lock.graphifyy;
    installed = installedEffective(name, env);
    status = componentStatusSync(name, env);
    const resolved = resolveTarget(lock, env.platform);
    if (resolved.ok) {
      try {
        const hosts = [...new Set(sourceUrls(resolved.target, env.env ?? {}).map((url) => new URL(url).host))];
        offer = { lockHash: resolved.lockHash, totalBytes: resolved.totalBytes, location: componentRoot(name, env), hosts };
      } catch (error) {
        offerError = error instanceof Error ? error.message : String(error);
      }
    }
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    status = { state: "failed", name, lockHash: null, reason: "lock-unreadable", detail, at: null };
    offerError = detail;
  }
  let record = recordForSource(o.record !== undefined ? o.record : readUpdateCheck(componentRoot(name, env)), pypiBase);
  const update = updateInfo({
    bundledVersion: bundledVersion || installed?.graphifyy || "",
    installedVersion: installed?.graphifyy ?? bundledVersion,
    upgraded: installed?.upgraded === true,
    offline: isOffline(env),
    record,
    checking: o.checking === true,
  });
  return { name, status, offer, ...(offerError !== undefined ? { offerError } : {}), update, settings };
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
    // Between the resolution and the installer taking its lock, the store does not know yet; this
    // process does. Report `checking` so the page keeps polling, but leave the active version
    // displayed until the effective lock is known (a failed resolution never changes it).
    const job = running.get(name);
    if (job && !job.target) return { ...current, update: { ...current.update, checking: true } };
    if (job?.target && current.status.state !== "installing") {
      const { target } = job;
      return { ...current, status: { state: "installing", name, lockHash: target.lockHash, progress: { phase: "download", downloadedBytes: 0, totalBytes: target.totalBytes, file: null } } };
    }
    return current;
  }

  function start(name: ComponentName): RunningJob {
    const job: RunningJob = { controller: new AbortController(), done: Promise.resolve(), aborted: false, target: null };
    running.set(name, job);
    return job;
  }

  function finish(name: ComponentName, job: RunningJob, label: string): void {
    job.done = job.done
      .catch((error: unknown) => {
        // A cancel is the caller's outcome, not an installer failure: remember it for the cancel
        // answer instead of logging it. Anything else is what slipped past the installer.
        if (isAbort(error) || job.controller.signal.aborted) job.aborted = true;
        else console.error(`[nema] component ${label} ${name} failed`, error);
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
    const install = o.install ?? installComponent;
    job.done = Promise.resolve().then(() =>
      // The confirmed hash goes to the installer as well: it re-reads the lock in prepare, and a
      // lock that changed since the confirmation must not be installed under the old yes.
      install(name, { env: componentEnv(config()), signal: job.controller.signal, force, expectedLockHash: typeof expected === "string" ? expected : undefined }),
    );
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
    const base = configuredPypiBase(cfg, o.env ?? process.env);
    const checks = service();
    let record = checks.current();
    // §5 step 1: the target is the version the check offered, against the same source. A stale
    // record, a source change, or a version mismatch means re-check first.
    if (!record || record.source !== pypiProjectUrl(base) || isUpdateCheckStale(record, (o.now?.() ?? new Date()).getTime())) {
      record = await checks.checkNow();
    }
    if (!record || record.latestVersion !== targetVersion) throw new CodedError(DAEMON_ERROR.componentOfferChanged, "the update offer changed; confirm again");
    const root = componentRoot(name, env);
    const resolve = o.resolve ?? resolveCandidate;
    const install = o.install ?? installComponent;
    const job = start(name);
    job.done = (async () => {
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
      // §5 step 4: record the validated closure before any component download.
      await writeCandidate(root, resolved.candidate, resolved.effective.lockHash);
      job.target = { lockHash: resolved.effective.lockHash, totalBytes: resolved.effective.totalBytes };
      await install(name, {
        env,
        signal: job.controller.signal,
        lock: resolved.effective.lock,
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
    const revert = o.revert ?? revertToBundled;
    const job = start(name);
    try {
      const shipped = readLock(env.lockPath ?? shippedLockPath());
      const resolved = resolveTarget(shipped, env.platform ?? currentPlatform());
      if (resolved.ok) job.target = { lockHash: resolved.lockHash, totalBytes: resolved.totalBytes };
    } catch {
      // An unreadable lock surfaces through status like any other lock problem.
    }
    job.done = Promise.resolve().then(() => revert(name, { env, signal: job.controller.signal }));
    finish(name, job, "revert");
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
      const jobs = [...running.values()];
      for (const job of jobs) job.controller.abort();
      await Promise.all(jobs.map((job) => job.done));
    },
  };
}
