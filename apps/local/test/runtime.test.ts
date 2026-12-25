import { copyFileSync, cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeEnsuredRuntimesForTests, launcherReadyTimeoutMs, setBeforeWebBudgetForTests, setDiscoverInstanceForTests, setEnsureSpawnerForTests, setEnsureTimeoutForTests, setRuntimeReadyHookForTests, setSettingsOperationsForTests, setShutdownLocalRuntimeForTests, setWebReadyTimeoutForTests, startLocalRuntime, ensureLocalRuntime, shutdownLocalRuntime, startupPhaseName } from "../src/runtime.js";
import { acquireInstance, discoverInstance, type DiscoveredInstance } from "../src/instance.js";
import { createLocalDb } from "@nema/hub/db/local";
import { postUserMessage } from "@nema/hub/messages";
import { claimNextTask, getTask, resolveRunToken } from "@nema/hub/tasks";
import { createShare } from "../../hub/src/shares.js";
import { createWorkspace, updateWorkspace } from "@nema/hub/workspaces";
import { protectPrivatePath } from "@nema/cli/secrets/permissions";
import { writeSeedArchive } from "./presetFixture.js";

const testHomeDirs: string[] = [];
const runtimes: Array<{ close(): Promise<void> }> = [];
const ensuredHomes: string[] = [];
const crashChildren: ChildProcess[] = [];
let guardianFixtureDir: string | undefined;
let guardianFixturePath: string | undefined;

// The fake payload's version is both the hub's release version and the managed daemon's hello
// version. It must be a real CLI version: D-9 admits a daemon at or above MIN_DAEMON_VERSION, and
// the old "test-version" sentinel parses as 0.0.0, so the hub refused the managed daemon and every
// test that needs it timed out. Read the CLI package so the fixture tracks the floor.
const CLI_VERSION = (JSON.parse(readFileSync("apps/cli/package.json", "utf8")) as { version: string }).version;

beforeAll(() => {
  if (process.platform !== "win32") return;
  guardianFixtureDir = mkdtempSync(join(tmpdir(), "nema-runtime-guardian-"));
  guardianFixturePath = join(guardianFixtureDir, "owned-helper.exe");
  execFileSync(process.execPath, ["scripts/desktop/build-owned-helper.mjs", "--output", guardianFixturePath], { stdio: "inherit" });
});

afterAll(() => {
  if (guardianFixtureDir) rmSync(guardianFixtureDir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  testHomeDirs.push(dir);
  return dir;
}

// Homebrew builds node as a small launcher that loads libnode through @loader_path, so a copy of the
// executable alone cannot start. nodejs.org builds (which the desktop build pins) have no such library.
function linkSharedLibnode(dir: string): void {
  const { node_shared: shared, shlib_suffix: suffix } = process.config.variables as { node_shared?: boolean; shlib_suffix?: string };
  if (process.platform !== "darwin" || !shared) return;
  const library = `libnode.${suffix}`;
  symlinkSync(join(dirname(realpathSync(process.execPath)), "..", "lib", library), join(dir, library));
}

function testAssets(): string {
  const assets = tempDir("nema-assets-");
  const nodeName = process.platform === "win32" ? "node.exe" : "node";
  const node = join(assets, "node", nodeName);
  mkdirSync(dirname(node), { recursive: true });
  copyFileSync(process.execPath, node);
  linkSharedLibnode(dirname(node));
  let ownedHelperGuardian: string | undefined;
  if (process.platform === "win32") {
    ownedHelperGuardian = "runtime/owned-helper.exe";
    if (!guardianFixturePath) throw new Error("Windows runtime test guardian was not built");
    const guardianPath = join(assets, ownedHelperGuardian);
    mkdirSync(dirname(guardianPath), { recursive: true });
    copyFileSync(guardianFixturePath, guardianPath);
  }
  mkdirSync(join(assets, "licenses"), { recursive: true });
  cpSync("apps/local/test/fixtures", join(assets, "fixtures"), { recursive: true });
  writeFileSync(join(assets, "runtime-manifest.json"), JSON.stringify({
    schemaVersion: 1,
    version: CLI_VERSION,
    platform: process.platform,
    arch: process.arch,
    node: `node/${nodeName}`,
    coreEntry: "fixtures/core-child.mjs",
    cliEntry: "fixtures/fake-cli.mjs",
    webEntry: "fixtures/fake-web.mjs",
    licenses: "licenses",
    ...(ownedHelperGuardian ? { ownedHelperGuardian } : {}),
  }));
  return assets;
}

function spawnCrashOwner(home: string, assetsDir: string): {
  child: ChildProcess;
  seeded: Promise<{ taskId: string; token: string }>;
  ready: Promise<{ origin: string }>;
  webPort: Promise<number>;
} {
  const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", "apps/local/test/fixtures/crash-runtime-child.ts", home, assetsDir], {
    cwd: process.cwd(),
    env: { ...process.env, CODEX_HOME: join(home, "codex-home") },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  crashChildren.push(child);
  child.stderr?.resume();
  let buffered = "";
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { errors += chunk; });
  const waiters = new Map<string, { resolve(value: Record<string, unknown>): void; reject(error: Error): void }>();
  const waitFor = (phase: string) => new Promise<Record<string, unknown>>((resolvePromise, reject) => waiters.set(phase, { resolve: resolvePromise, reject }));
  child.once("exit", (code, signal) => {
    const marker = join(assetsDir, "fixtures", "web-exited.marker");
    const webExit = existsSync(marker) ? readFileSync(marker, "utf8") : "no Web exit marker";
    for (const [phase, waiter] of waiters) waiter.reject(new Error(`crash fixture exited before ${phase} (${code ?? signal}): ${errors}; ${webExit}`));
    waiters.clear();
  });
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    buffered += chunk;
    while (buffered.includes("\n")) {
      const end = buffered.indexOf("\n");
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      try {
        const value = JSON.parse(line) as Record<string, unknown>;
        const phase = String(value.phase ?? "");
        const waiter = waiters.get(phase);
        if (waiter) { waiters.delete(phase); waiter.resolve(value); }
      } catch { /* hub startup diagnostics are not fixture messages */ }
    }
  });
  const seeded = waitFor("seeded").then((value) => ({ taskId: String(value.taskId), token: String(value.token) }));
  const ready = waitFor("ready").then((value) => ({ origin: String(value.origin) }));
  const webPort = waitFor("web-port").then((value) => Number(value.port));
  return { child, seeded, ready, webPort };
}

function sourceCoreSpawner(): (spec: { args: string[]; env: NodeJS.ProcessEnv }) => ChildProcess {
  const sourceEntry = join(process.cwd(), "apps", "local", "src", "index.ts");
  return ({ args, env }) => {
    const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", sourceEntry, ...args.slice(1)], {
      cwd: process.cwd(), env, stdio: ["pipe", "ignore", "pipe", "ipc"], windowsHide: true,
    });
    child.stderr?.resume();
    return child;
  };
}

function delayedOwnerSpawner(mode: "delayed" | "stall" | "error-stall", delayMs: number): (spec: { args: string[]; env: NodeJS.ProcessEnv }) => ChildProcess {
  const fixture = join(process.cwd(), "apps", "local", "test", "fixtures", "delayed-owner-child.mjs");
  const permissions = join(process.cwd(), "apps", "cli", "src", "secrets", "permissions.ts");
  return ({ args, env }) => {
    const child = spawn(process.execPath, ["--import", "tsx", fixture, args[1]!, args[2]!, "synthetic-assets", permissions, mode, String(delayMs)], {
      cwd: process.cwd(), env, stdio: ["pipe", "ignore", "pipe", "ipc"], windowsHide: true,
    });
    child.stderr?.resume();
    return child;
  };
}

function testInstallationId(assetsDir: string): string {
  const manifest = JSON.parse(readFileSync(join(assetsDir, "runtime-manifest.json"), "utf8")) as Record<string, unknown>;
  const root = realpathSync.native(assetsDir);
  const normalized = process.platform === "win32" ? root.toLowerCase() : root;
  return createHash("sha256").update(JSON.stringify([normalized, [manifest.version, manifest.platform, manifest.arch, manifest.node, manifest.coreEntry, manifest.cliEntry, manifest.webEntry, manifest.licenses, manifest.ownedHelperGuardian ?? null]])).digest("hex");
}

async function leaveStaleDescriptor(home: string, assetsDir: string): Promise<void> {
  const lease = await acquireInstance(home, testInstallationId(assetsDir));
  await lease.publish({ origin: "http://127.0.0.1:43210", createLaunchUrl: () => "http://127.0.0.1:43210/" });
  const descriptor = readFileSync(join(home, "instance.json"));
  await lease.close();
  writeFileSync(join(home, "instance.json"), descriptor, { mode: 0o600 });
  protectPrivatePath(join(home, "instance.json"), 0o600);
}

async function closeCrashChild(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolvePromise) => child.once("exit", () => resolvePromise()));
  child.send?.({ action: "close-runtime" });
  const closed = await new Promise<boolean>((resolvePromise) => {
    const timer = setTimeout(() => { child.off("exit", onExit); resolvePromise(false); }, 15_000);
    const onExit = () => { clearTimeout(timer); resolvePromise(true); };
    child.once("exit", onExit);
  });
  if (closed) return;
  try { child.kill(); } catch { /* test-owned core child only */ }
  await exited;
}

afterEach(async () => {
  await Promise.all(ensuredHomes.splice(0).map((home) => closeEnsuredRuntimesForTests(home)));
  setEnsureSpawnerForTests(undefined);
  setEnsureTimeoutForTests(undefined);
  setWebReadyTimeoutForTests(undefined);
  setBeforeWebBudgetForTests(undefined);
  setRuntimeReadyHookForTests(undefined);
  setDiscoverInstanceForTests(undefined);
  setShutdownLocalRuntimeForTests(undefined);
  setSettingsOperationsForTests(undefined);
  await Promise.all(crashChildren.splice(0).map(closeCrashChild));
  await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
  for (const dir of testHomeDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("managed local runtime", () => {
  it("gives the launcher enough time for the web budget that starts after the database", () => {
    expect(launcherReadyTimeoutMs()).toBeGreaterThanOrEqual(20_000 + 15_000 + 10_000);
  });

  it("accepts only known startup-phase messages", () => {
    expect(startupPhaseName({ type: "startup-phase", phase: "db" })).toBe("db");
    expect(startupPhaseName({ type: "startup-phase", phase: "not-a-phase" })).toBeNull();
    expect(startupPhaseName({ type: "core-ready" })).toBeNull();
    expect(startupPhaseName("db")).toBeNull();
  });

  it("reports a known child startup phase and ignores any other phase name", async () => {
    const home = join(tempDir("nema-home-"), "phase-channel");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const seen: string[] = [];
    setEnsureTimeoutForTests(3_000);
    setEnsureSpawnerForTests(() => spawn(process.execPath, ["-e", [
      "process.send({ type: 'startup-phase', phase: 'db' })",
      "process.send({ type: 'startup-phase', phase: 'not-a-phase' })",
      "process.send({ type: 'core-error', code: 'NEMA_LOCAL_TEST_START_FAILED', message: 'phase probe' })",
    ].join("; ")], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true }));
    ensuredHomes.push(home);
    await expect(ensureLocalRuntime({ home, assetsDir, onStartupPhase: (phase) => seen.push(phase) })).rejects.toThrow(/phase probe/);
    expect(seen).toEqual(["db"]);
  });

  it.runIf(process.platform === "win32")("refuses a Windows payload without its helper guardian before acquiring ownership", async () => {
    const assetsDir = testAssets();
    const manifestPath = join(assetsDir, "runtime-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    delete manifest.ownedHelperGuardian;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const home = join(tempDir("nema-home-"), "missing-helper-guardian");
    await expect(startLocalRuntime({ home, assetsDir })).rejects.toThrow(/ownedHelperGuardian/i);
    expect(await discoverInstance(home)).toBeNull();
  });

  it("passes the desktop bench flag into the managed core only while the bench is on", async () => {
    const home = join(tempDir("nema-home-"), "bench-flag");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.env);
      throw new Error("bench-flag-captured");
    });
    const previous = process.env.NEMA_DESKTOP_BENCH;
    try {
      process.env.NEMA_DESKTOP_BENCH = "1";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/bench-flag-captured/);
      delete process.env.NEMA_DESKTOP_BENCH;
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/bench-flag-captured/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_DESKTOP_BENCH;
      else process.env.NEMA_DESKTOP_BENCH = previous;
    }
    expect(seen[0]?.NEMA_DESKTOP_BENCH).toBe("1");
    expect(seen[1]?.NEMA_DESKTOP_BENCH).toBeUndefined();
  });

  it("copies NEMA_SHARES_ENABLED into the managed core, including 0", async () => {
    const home = join(tempDir("nema-home-"), "share-switch");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.env);
      throw new Error("share-switch-captured");
    });
    const previous = process.env.NEMA_SHARES_ENABLED;
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/share-switch-captured/);
      delete process.env.NEMA_SHARES_ENABLED;
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/share-switch-captured/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
    expect(seen[0]?.NEMA_SHARES_ENABLED).toBe("0");
    expect(seen[1]?.NEMA_SHARES_ENABLED).toBeUndefined();
  });

  it("copies NEMA_GRAPHIFY_BIN into the managed core", async () => {
    const home = join(tempDir("nema-home-"), "graphify-override");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.env);
      throw new Error("graphify-override-captured");
    });
    const previous = process.env.NEMA_GRAPHIFY_BIN;
    try {
      process.env.NEMA_GRAPHIFY_BIN = "/opt/custom/graphify";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/graphify-override-captured/);
      delete process.env.NEMA_GRAPHIFY_BIN;
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/graphify-override-captured/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_GRAPHIFY_BIN;
      else process.env.NEMA_GRAPHIFY_BIN = previous;
    }
    expect(seen[0]?.NEMA_GRAPHIFY_BIN).toBe("/opt/custom/graphify");
    expect(seen[1]?.NEMA_GRAPHIFY_BIN).toBeUndefined();
  });

  function oldCore(assetsDir: string): DiscoveredInstance {
    return {
      origin: "http://127.0.0.1:9",
      launchUrl: "http://127.0.0.1:9/_nema/launch?ticket=old",
      instanceId: "inst-old",
      installationId: testInstallationId(assetsDir),
    };
  }

  it("keeps reusing a core when the share switch is unset or 1", async () => {
    const home = join(tempDir("nema-home-"), "share-reuse-on");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let shutdowns = 0;
    setDiscoverInstanceForTests(async () => oldCore(assetsDir));
    setShutdownLocalRuntimeForTests(async () => { shutdowns += 1; return { state: "complete" }; });
    try {
      delete process.env.NEMA_SHARES_ENABLED;
      const unset = await ensureLocalRuntime({ home, assetsDir });
      expect(unset).toMatchObject({ reused: true, instanceId: "inst-old" });
      process.env.NEMA_SHARES_ENABLED = "1";
      const enabled = await ensureLocalRuntime({ home, assetsDir });
      expect(enabled).toMatchObject({ reused: true, instanceId: "inst-old" });
      expect(shutdowns).toBe(0);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
  });

  it("reuses a core this launcher started with sharing off instead of restarting it", async () => {
    const home = join(tempDir("nema-home-"), "share-reuse-recorded-off");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let shutdowns = 0;
    let spawns = 0;
    setDiscoverInstanceForTests(async () => ({ ...oldCore(assetsDir), sharesEnabled: false }));
    setShutdownLocalRuntimeForTests(async () => { shutdowns += 1; return { state: "complete" }; });
    setEnsureSpawnerForTests(() => { spawns += 1; throw new Error("must not spawn"); });
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      const first = await ensureLocalRuntime({ home, assetsDir });
      const second = await ensureLocalRuntime({ home, assetsDir });
      expect(first).toEqual({ ...oldCore(assetsDir), reused: true });
      expect(second).toMatchObject({ reused: true, instanceId: "inst-old" });
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
    expect(shutdowns).toBe(0);
    expect(spawns).toBe(0);
  });

  it("restarts a core recorded with sharing on when the switch is now off", async () => {
    const home = join(tempDir("nema-home-"), "share-reuse-recorded-on");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let visible = true;
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    setDiscoverInstanceForTests(async () => visible ? { ...oldCore(assetsDir), sharesEnabled: true } : null);
    setShutdownLocalRuntimeForTests(async () => { visible = false; return { state: "complete" }; });
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.env);
      throw new Error("share-switch-captured");
    });
    setEnsureTimeoutForTests(3_000);
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/share-switch-captured/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
    expect(visible).toBe(false);
    expect(seen.map((env) => env?.NEMA_SHARES_ENABLED)).toEqual(["0"]);
  });

  it("does not reuse an old core when sharing is turned off", async () => {
    const home = join(tempDir("nema-home-"), "share-reuse-off");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let visible = true;
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    setDiscoverInstanceForTests(async () => visible ? oldCore(assetsDir) : null);
    setShutdownLocalRuntimeForTests(async () => { visible = false; return { state: "complete" }; });
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.env);
      throw new Error("share-switch-captured");
    });
    setEnsureTimeoutForTests(3_000);
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/share-switch-captured/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
    expect(seen[0]?.NEMA_SHARES_ENABLED).toBe("0");
    expect(visible).toBe(false);
  });

  it("refuses the old core when shutdown fails after sharing is turned off", async () => {
    const home = join(tempDir("nema-home-"), "share-reuse-stuck");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    setDiscoverInstanceForTests(async () => oldCore(assetsDir));
    setShutdownLocalRuntimeForTests(async () => { throw new Error("stop failed"); });
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/sharing remains enabled/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
  });

  it("restarts after an owner collision when sharing is turned off", async () => {
    const home = join(tempDir("nema-home-"), "share-collision");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let visible = false;
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    let spawns = 0;
    setDiscoverInstanceForTests(async () => visible ? oldCore(assetsDir) : null);
    setShutdownLocalRuntimeForTests(async () => { visible = false; return { state: "complete" }; });
    setEnsureTimeoutForTests(3_000);
    setEnsureSpawnerForTests((spec) => {
      spawns += 1;
      seen.push(spec.env);
      if (spawns === 1) {
        visible = true;
        return spawn(process.execPath, ["-e", "process.send({ type: 'core-error', code: 'NEMA_LOCAL_OWNER_COLLISION' })"], {
          stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
        });
      }
      throw new Error("share-switch-captured");
    });
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/share-switch-captured/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
    expect(seen.map((env) => env?.NEMA_SHARES_ENABLED)).toEqual(["0", "0"]);
    expect(visible).toBe(false);
  });

  it("does not restart forever when sharing stays off and the next core also collides", async () => {
    const home = join(tempDir("nema-home-"), "share-collision-twice");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let visible = false;
    setDiscoverInstanceForTests(async () => visible ? oldCore(assetsDir) : null);
    setShutdownLocalRuntimeForTests(async () => { visible = false; return { state: "complete" }; });
    setEnsureTimeoutForTests(3_000);
    setEnsureSpawnerForTests(() => {
      visible = true;
      return spawn(process.execPath, ["-e", "process.send({ type: 'core-error', code: 'NEMA_LOCAL_OWNER_COLLISION' })"], {
        stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
      });
    });
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/sharing remains enabled/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
  });

  it("does not return the colliding core when shutdown fails", async () => {
    const home = join(tempDir("nema-home-"), "share-collision-stuck");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const previous = process.env.NEMA_SHARES_ENABLED;
    let visible = false;
    setDiscoverInstanceForTests(async () => visible ? oldCore(assetsDir) : null);
    setShutdownLocalRuntimeForTests(async () => { throw new Error("stop failed"); });
    setEnsureTimeoutForTests(3_000);
    setEnsureSpawnerForTests(() => {
      visible = true;
      return spawn(process.execPath, ["-e", "process.send({ type: 'core-error', code: 'NEMA_LOCAL_OWNER_COLLISION' })"], {
        stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
      });
    });
    try {
      process.env.NEMA_SHARES_ENABLED = "0";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/sharing remains enabled/);
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
  });

  it("serves an existing share as not found when the core starts with sharing off", async () => {
    const previous = process.env.NEMA_SHARES_ENABLED;
    process.env.NEMA_SHARES_ENABLED = "0";
    const home = join(tempDir("nema-home-"), "share-off-core");
    let hubUrl = "";
    let token = "";
    setRuntimeReadyHookForTests(async (runtime) => {
      hubUrl = runtime.hubUrl;
      const ws = await createWorkspace(runtime.db, runtime.dataDir, "Alpha");
      await updateWorkspace(runtime.db, ws.id, { confidential: false });
      token = (await createShare(runtime.db, ws.id, {})).token;
    });
    try {
      const runtime = await startLocalRuntime({ home, assetsDir: testAssets() });
      runtimes.push(runtime);
      const response = await fetch(`${hubUrl}/share/${token}`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not found" });
    } finally {
      if (previous === undefined) delete process.env.NEMA_SHARES_ENABLED;
      else process.env.NEMA_SHARES_ENABLED = previous;
    }
  }, 60_000);

  it("passes ELECTRON_RUN_AS_NODE into the managed core only while Electron is the Node", async () => {
    const home = join(tempDir("nema-home-"), "electron-node");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    const seen: Array<NodeJS.ProcessEnv | undefined> = [];
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.env);
      throw new Error("electron-node-captured");
    });
    const previous = process.env.ELECTRON_RUN_AS_NODE;
    try {
      process.env.ELECTRON_RUN_AS_NODE = "1";
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/electron-node-captured/);
      delete process.env.ELECTRON_RUN_AS_NODE;
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/electron-node-captured/);
    } finally {
      if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = previous;
    }
    expect(seen[0]?.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(seen[1]?.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(seen[0]?.NEMA_DESKTOP_BENCH).toBeUndefined();
  });

  it("uses the Electron executable when the payload does not ship Node", async () => {
    const home = join(tempDir("nema-home-"), "no-bundled-node");
    const assetsDir = testAssets();
    const manifestPath = join(assetsDir, "runtime-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { node?: string };
    delete manifest.node;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    mkdirSync(home, { recursive: true });
    await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/no bundled Node/);
    const seen: string[] = [];
    setEnsureSpawnerForTests((spec) => {
      seen.push(spec.nodePath);
      throw new Error("electron-exec-captured");
    });
    const previous = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = "1";
    try {
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/electron-exec-captured/);
    } finally {
      if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = previous;
    }
    expect(seen).toEqual([process.execPath]);
  });

  it("rejects a present node path that is empty or not a string", async () => {
    const home = join(tempDir("nema-home-"), "bad-node");
    const assetsDir = testAssets();
    const manifestPath = join(assetsDir, "runtime-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { node?: unknown };
    mkdirSync(home, { recursive: true });
    const previous = process.env.ELECTRON_RUN_AS_NODE;
    process.env.ELECTRON_RUN_AS_NODE = "1";
    try {
      for (const node of ["", "   ", null]) {
        writeFileSync(manifestPath, JSON.stringify({ ...manifest, node }));
        await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/invalid node path|node asset is missing/);
      }
    } finally {
      if (previous === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = previous;
    }
  });

  it("shuts down a node-less payload from a process that is not Electron", async () => {
    const home = join(tempDir("nema-home-"), "shutdown-without-electron");
    const assetsDir = testAssets();
    const manifestPath = join(assetsDir, "runtime-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { node?: string };
    delete manifest.node;
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const agentHome = join(tempDir("nema-agent-home-"), "home");
    mkdirSync(agentHome, { recursive: true });
    const previous = {
      electron: process.env.ELECTRON_RUN_AS_NODE,
      home: process.env.HOME,
      profile: process.env.USERPROFILE,
    };
    process.env.HOME = agentHome;
    process.env.USERPROFILE = agentHome;
    process.env.ELECTRON_RUN_AS_NODE = "1";
    let runtime: Awaited<ReturnType<typeof startLocalRuntime>> | undefined;
    try {
      runtime = await startLocalRuntime({ home, assetsDir });
      runtimes.push(runtime);
      delete process.env.ELECTRON_RUN_AS_NODE;
      const before = await discoverInstance(home);
      expect(before?.installationId).toBe(testInstallationId(assetsDir));
      await expect(shutdownLocalRuntime({ home, assetsDir, expectedInstanceId: before!.instanceId, timeoutMs: 10_000 })).resolves.toMatchObject({ state: "complete" });
      runtimes.splice(runtimes.indexOf(runtime), 1);
      expect(await discoverInstance(home)).toBeNull();
    } finally {
      if (previous.electron === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
      else process.env.ELECTRON_RUN_AS_NODE = previous.electron;
      if (previous.home === undefined) delete process.env.HOME;
      else process.env.HOME = previous.home;
      if (previous.profile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previous.profile;
    }
  });

  it("retries only a spawned owner's control timeout while authenticated readiness is still starting", async () => {
    const home = join(tempDir("nema-home-"), "delayed-authenticated-owner");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    await leaveStaleDescriptor(home, assetsDir);
    setEnsureSpawnerForTests(delayedOwnerSpawner("delayed", 3_500));
    ensuredHomes.push(home);

    const result = await ensureLocalRuntime({ home, assetsDir });
    expect(result).toMatchObject({ origin: "http://127.0.0.1:43210", reused: false });
    expect(result.launchUrl).toMatch(/^http:\/\/127\.0\.0\.1:43210\/_nema\/launch\?ticket=/);
    expect(await discoverInstance(home)).toMatchObject({ origin: result.origin });
  }, 30_000);

  it("keeps an unresponsive spawned owner bounded by the existing ensure deadline and cleans it up", async () => {
    const home = join(tempDir("nema-home-"), "stalled-authenticated-owner");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    await leaveStaleDescriptor(home, assetsDir);
    setEnsureSpawnerForTests(delayedOwnerSpawner("stall", 0));
    setEnsureTimeoutForTests(500);
    ensuredHomes.push(home);
    const startedAt = Date.now();

    await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/did not become ready within 500ms/i);
    expect(Date.now() - startedAt).toBeLessThan(10_000);
    expect(await discoverInstance(home)).toBeNull();
    ensuredHomes.splice(ensuredHomes.indexOf(home), 1);
  }, 10_000);

  it("reports an owned child startup error instead of retrying a timed-out control request", async () => {
    const home = join(tempDir("nema-home-"), "error-during-control-timeout");
    const assetsDir = testAssets();
    mkdirSync(home, { recursive: true });
    await leaveStaleDescriptor(home, assetsDir);
    setEnsureSpawnerForTests(delayedOwnerSpawner("error-stall", 0));
    ensuredHomes.push(home);

    await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/Synthetic owner startup failure \(NEMA_LOCAL_TEST_START_FAILED\)/);
  }, 12_000);

  it("starts the disk database and only publishes after loopback web readiness", async () => {
    const home = join(tempDir("nema-home-"), "room with spaces-東京");
    const runtime = await startLocalRuntime({ home, assetsDir: testAssets() });
    runtimes.push(runtime);
    expect(runtime.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(existsSync(join(home, "db", "PG_VERSION"))).toBe(true);
    expect(JSON.parse(readFileSync(join(home, "instance.json"), "utf8"))).toMatchObject({ schemaVersion: 1, protocol: "nema-local-v1" });
    expect(runtime.createLaunchTicket()).toMatch(/^[0-9a-f]{64}$/);
  });

  it("delivers the loopback hub url only after the web fixture accepts http", async () => {
    const home = join(tempDir("nema-home-"), "hub-url");
    const assetsDir = testAssets();
    let hubUrl = "";
    setRuntimeReadyHookForTests(async ({ hubUrl: url }) => { hubUrl = url; });
    const runtime = await startLocalRuntime({ home, assetsDir });
    runtimes.push(runtime);
    const marker = join(assetsDir, "fixtures", "hub-url.json");
    const deadline = Date.now() + 5_000;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(existsSync(marker)).toBe(true);
    expect(JSON.parse(readFileSync(marker, "utf8"))).toEqual([{ url: hubUrl, acceptingHttp: true }]);
    expect(hubUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it("cancels settings work early and drains it before releasing the runtime lease", async () => {
    const home = join(tempDir("nema-home-"), "settings-drain");
    let release!: () => void;
    let resolveStarted!: () => void;
    let resolveAborted!: () => void;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const aborted = new Promise<void>((resolve) => { resolveAborted = resolve; });
    setSettingsOperationsForTests({
      login: ({ signal }) => new Promise((resolve) => {
        resolveStarted();
        signal.addEventListener("abort", () => {
          resolveAborted();
          release = () => resolve({ ok: false });
        }, { once: true });
      }),
      logout: async () => {},
      probe: async () => ({ ok: true }),
      saveSecret: () => {},
    });
    const runtime = await startLocalRuntime({ home, assetsDir: testAssets() });
    runtimes.push(runtime);
    const launch = await fetch(`${runtime.origin}/_nema/launch?ticket=${runtime.createLaunchTicket()}`, { redirect: "manual" });
    const cookie = launch.headers.get("set-cookie")!.split(";")[0]!;
    const login = await fetch(`${runtime.origin}/_nema/auth/login`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: "{}" });
    expect(login.status).toBe(202);
    await started;
    let closeFinished = false;
    const closing = runtime.close().then(() => { closeFinished = true; });
    await aborted;
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(closeFinished).toBe(false);
    expect(await discoverInstance(home)).toBeNull();
    release();
    await closing;
    expect(closeFinished).toBe(true);
    runtimes.splice(runtimes.indexOf(runtime), 1);
  }, 60_000);

  it("drains an accepted logout before releasing the runtime lease", async () => {
    const home = join(tempDir("nema-home-"), "logout-drain");
    let release!: () => void;
    let resolveStarted!: () => void;
    let logoutSettled = false;
    const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
    setSettingsOperationsForTests({
      login: async () => ({ ok: true }),
      logout: () => new Promise<void>((resolve) => { resolveStarted(); release = () => { logoutSettled = true; resolve(); }; }),
      probe: async () => ({ ok: true }),
      saveSecret: () => {},
    });
    const runtime = await startLocalRuntime({ home, assetsDir: testAssets() });
    runtimes.push(runtime);
    const launch = await fetch(`${runtime.origin}/_nema/launch?ticket=${runtime.createLaunchTicket()}`, { redirect: "manual" });
    const cookie = launch.headers.get("set-cookie")!.split(";")[0]!;
    const logoutResponse = fetch(`${runtime.origin}/_nema/auth/logout`, { method: "POST", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify({ kind: "siwc" }) }).catch(() => undefined);
    await started;

    let closeFinished = false;
    const closing = runtime.close().then(() => { closeFinished = true; });
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(closeFinished).toBe(false);
      expect(await discoverInstance(home)).toBeNull();
      await expect(acquireInstance(home)).rejects.toMatchObject({ code: "NEMA_LOCAL_OWNER_COLLISION" });
    } finally {
      release();
      await logoutResponse; // Shutdown intentionally closes accepted HTTP sockets.
      await closing;
    }
    expect(closeFinished).toBe(true);
    expect(logoutSettled).toBe(true);
    const afterRelease = await acquireInstance(home);
    await afterRelease.close();
    runtimes.splice(runtimes.indexOf(runtime), 1);
  }, 60_000);

  it("reuses an already-running local runtime through authenticated discovery", async () => {
    const home = join(tempDir("nema-home-"), "single-owner");
    const assetsDir = testAssets();
    const runtime = await startLocalRuntime({ home, assetsDir });
    runtimes.push(runtime);
    const found = await ensureLocalRuntime({ home, assetsDir });
    expect(found.reused).toBe(true);
    expect(found.origin).toBe(runtime.origin);
    expect(found.launchUrl).toMatch(new RegExp(`^${runtime.origin}/_nema/launch\\?ticket=[0-9a-f]{64}$`));
  });

  it("writes shutdown completion only after the managed data and home lease drain", async () => {
    const home = join(tempDir("nema-home-"), "authenticated-shutdown-drain");
    const assetsDir = testAssets();
    setRuntimeReadyHookForTests(async ({ db }) => {
      await db.query("insert into workspaces(id, name) values ($1, $2)", ["ws_shutdown-proof", "Shutdown proof data"]);
    });
    const runtime = await startLocalRuntime({ home, assetsDir });
    runtimes.push(runtime);
    const before = await discoverInstance(home);
    expect(before?.installationId).toBe(testInstallationId(assetsDir));

    await expect(shutdownLocalRuntime({ home, assetsDir, expectedInstanceId: before!.instanceId, timeoutMs: 10_000 })).resolves.toMatchObject({ state: "complete" });
    runtimes.splice(runtimes.indexOf(runtime), 1);
    expect(await discoverInstance(home)).toBeNull();
    const nextOwner = await acquireInstance(home, before!.installationId);
    await nextOwner.close();

    const reopened = await createLocalDb(join(home, "db"));
    try {
      const rows = await reopened.query<{ id: string; name: string }>("select id, name from workspaces where id = $1", ["ws_shutdown-proof"]);
      expect(rows).toEqual([{ id: "ws_shutdown-proof", name: "Shutdown proof data" }]);
    } finally { await reopened.close(); }
  }, 60_000);

  it("rolls startup back if the owned Web child exits after its first HTTP response", async () => {
    const home = join(tempDir("nema-home-"), "web-exits-during-startup");
    let webChild: ChildProcess | undefined;
    setRuntimeReadyHookForTests(async ({ webChild: ownedWeb }) => {
      webChild = ownedWeb;
      const exited = new Promise<void>((resolvePromise) => ownedWeb.once("exit", () => resolvePromise()));
      ownedWeb.kill();
      await exited;
    });
    const result = await startLocalRuntime({ home, assetsDir: testAssets() }).then(
      (runtime) => ({ runtime }),
      (error: unknown) => ({ error }),
    );
    if ("runtime" in result) runtimes.push(result.runtime);
    expect("error" in result).toBe(true);
    expect("error" in result && result.error instanceof Error ? result.error.message : "").toMatch(/web process exited/i);
    expect(existsSync(join(home, "instance.json"))).toBe(false);
    const reopened = await createLocalDb(join(home, "db"));
    await reopened.close();
  }, 60_000);

  it("retires discovery and fails the runtime if Web exits after publication", async () => {
    const home = join(tempDir("nema-home-"), "web-exits-after-ready");
    let webChild: ChildProcess | undefined;
    setRuntimeReadyHookForTests(async ({ webChild: ownedWeb }) => { webChild = ownedWeb; });
    const runtime = await startLocalRuntime({ home, assetsDir: testAssets() });
    runtimes.push(runtime);
    const failure = (runtime as typeof runtime & { failure: Promise<Error> }).failure;
    expect(failure).toBeInstanceOf(Promise);
    const exited = new Promise<void>((resolvePromise) => webChild!.once("exit", () => resolvePromise()));
    webChild!.kill();
    await exited;
    const error = await failure;
    expect(error.message).toMatch(/web process exited/i);
    expect(await discoverInstance(home)).toBeNull();
    await expect(runtime.close()).rejects.toThrow(/web process exited/i);
    runtimes.splice(runtimes.indexOf(runtime), 1);
  }, 60_000);

  it("coalesces simultaneous ensure callers onto the single authenticated owner process", async () => {
    const home = join(tempDir("nema-home-"), "concurrent-owner");
    ensuredHomes.push(home);
    const assetsDir = testAssets();
    setEnsureSpawnerForTests(sourceCoreSpawner());
    const starts = await Promise.all([
      ensureLocalRuntime({ home, assetsDir }),
      ensureLocalRuntime({ home, assetsDir }),
    ]);
    expect(starts[0]!.origin).toBe(starts[1]!.origin);
    expect(starts.map((start) => start.reused).sort()).toEqual([false, true]);
    expect(starts.map((start) => new URL(start.launchUrl).pathname)).toEqual(["/_nema/launch", "/_nema/launch"]);
    const later = await ensureLocalRuntime({ home, assetsDir });
    expect(later.reused).toBe(true);
    expect(later.origin).toBe(starts[0]!.origin);
  }, 60_000);

  it("refuses to start a core without a system git and says how to install one", async () => {
    const home = join(tempDir("nema-home-"), "no-git");
    const assetsDir = testAssets();
    let spawned = false;
    setEnsureSpawnerForTests(() => { spawned = true; throw new Error("must not spawn"); });
    const saved = { PATH: process.env.PATH, Path: process.env.Path };
    process.env.PATH = tempDir("nema-empty-path-");
    delete process.env.Path;
    try {
      const error = await ensureLocalRuntime({ home, assetsDir }).catch((e: unknown) => e);
      expect(error).toMatchObject({ code: "NEMA_GIT_UNAVAILABLE" });
      expect((error as Error).message).toMatch(/git-scm\.com\/downloads/);
      expect(spawned).toBe(false);
    } finally {
      process.env.PATH = saved.PATH;
      if (saved.Path !== undefined) process.env.Path = saved.Path;
    }
  });

  it("reports an owned-core spawn error promptly instead of a readiness timeout", async () => {
    const home = join(tempDir("nema-home-"), "spawn-error");
    const assetsDir = testAssets();
    setEnsureSpawnerForTests((spec) => spawn(join(spec.cwd, "missing-node.exe"), spec.args, { stdio: ["ignore", "ignore", "ignore", "ipc"] }));
    await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/Could not spawn managed local core.*ENOENT/i);
  });

  it("closes its owned launcher and child when post-spawn discovery rejects a malformed descriptor", async () => {
    const home = join(tempDir("nema-home-"), "malformed-after-launch");
    const assetsDir = testAssets();
    const descriptor = join(home, "instance.json");
    let ownedChild: ChildProcess | undefined;
    let childExited = false;
    let ipcClosedBeforeStop = false;
    ensuredHomes.push(home);
    setEnsureSpawnerForTests(() => {
      mkdirSync(home, { recursive: true });
      writeFileSync(descriptor, "not-json", { mode: 0o600 });
      protectPrivatePath(descriptor, 0o600);
      const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
      });
      ownedChild = child;
      child.once("exit", () => { childExited = true; });
      const killChild = child.kill.bind(child);
      child.kill = ((signal?: NodeJS.Signals) => {
        ipcClosedBeforeStop = !child.connected;
        return killChild(signal);
      }) as typeof child.kill;
      return child;
    });
    await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/descriptor|json|malformed/i);
    expect(childExited).toBe(true);
    expect(ownedChild).toBeDefined();
    expect(ownedChild?.exitCode !== null && ownedChild?.exitCode !== undefined || ownedChild?.signalCode !== null && ownedChild?.signalCode !== undefined).toBe(true);
    expect(ownedChild?.connected).toBe(false);
    expect(ipcClosedBeforeStop).toBe(true);
    ensuredHomes.splice(ensuredHomes.indexOf(home), 1);
  });

  it("distinguishes a live control-port owner collision from startup failure", async () => {
    const home = join(tempDir("nema-home-"), "control-collision");
    const assetsDir = testAssets();
    const owner = await acquireInstance(home);
    try {
      setEnsureSpawnerForTests(sourceCoreSpawner());
      setEnsureTimeoutForTests(8_000);
      await expect(ensureLocalRuntime({ home, assetsDir })).rejects.toThrow(/another local core owns the control port/i);
      // The owner never published, so there is no instance to discover; it must still hold the control port.
      await expect(acquireInstance(home)).rejects.toMatchObject({ code: "NEMA_LOCAL_OWNER_COLLISION" });
    } finally { await owner.close(); }
  }, 20_000);

  it("reopens committed data after an owned core process crashes with a running token", async () => {
    const home = join(tempDir("nema-home-"), "forced-core-crash");
    const assetsDir = testAssets();
    const crashed = spawnCrashOwner(home, assetsDir);
    const [seed, ready, webPort] = await Promise.all([crashed.seeded, crashed.ready, crashed.webPort]);
    expect(seed.token).toMatch(/^[0-9a-f]{64}$/);
    expect(ready.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const coreExited = new Promise<void>((resolvePromise) => crashed.child.once("exit", () => resolvePromise()));
    crashed.child.kill(); // Abruptly terminate only the core child created by this test.
    await coreExited;
    const webMarker = join(assetsDir, "fixtures", "web-exited.marker");
    const cleanupResult = await new Promise<{ stopped: true } | { error: NodeJS.ErrnoException }>((resolvePromise) => {
      const request = http.get(`http://127.0.0.1:${webPort}/__test/stop`, (res) => {
        res.resume();
        res.once("end", () => resolvePromise({ stopped: true }));
      });
      request.once("error", (error: NodeJS.ErrnoException) => resolvePromise({ error }));
    });
    if ("error" in cleanupResult) {
      // An abrupt kill can refuse the connection or reset one that was already open.
      expect(["ECONNREFUSED", "ECONNRESET"]).toContain(cleanupResult.error.code);
    } else {
      const markerDeadline = Date.now() + 2_000;
      while (!existsSync(webMarker) && Date.now() < markerDeadline) await new Promise((resolvePromise) => setTimeout(resolvePromise, 25));
      expect(existsSync(webMarker)).toBe(true);
      expect(readFileSync(webMarker, "utf8")).toBe("post-crash test cleanup");
    }
    rmSync(webMarker, { force: true });

    const sourceEntry = join(process.cwd(), "apps", "local", "src", "index.ts");
    setEnsureSpawnerForTests(({ args, env }) => {
      const child = spawn(process.execPath, ["--conditions=development", "--import", "tsx", sourceEntry, ...args.slice(1)], {
        cwd: process.cwd(),
        env: { ...env, CODEX_HOME: join(home, "codex-home") },
        stdio: ["pipe", "ignore", "pipe", "ipc"],
        windowsHide: true,
      });
      child.stderr?.resume();
      return child;
    });
    ensuredHomes.push(home);
    const reopenedOwner = await ensureLocalRuntime({ home, assetsDir });
    expect(reopenedOwner.reused).toBe(false);
    expect(reopenedOwner.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    await closeEnsuredRuntimesForTests(home);
    ensuredHomes.splice(ensuredHomes.indexOf(home), 1);

    const db = await createLocalDb(join(home, "db"));
    try {
      const task = await getTask(db, seed.taskId);
      expect(task?.status).toBe("queued");
      expect(task?.runToken).toBeNull();
      expect(await resolveRunToken(db, seed.token)).toBeNull();
      const interruptions = await db.query<{ interruptions: number }>("select interruptions from tasks where id = $1", [seed.taskId]);
      expect(interruptions[0]?.interruptions).toBe(1);
      const committed = await db.query<{ content: string }>("select content from messages where content = $1", ["committed running token before forced core exit"]);
      expect(committed).toHaveLength(1);
    } finally { await db.close(); }
  }, 60_000);

  it("rejects a missing or malformed install manifest before acquiring the home", async () => {
    const home = join(tempDir("nema-home-"), "unowned");
    const assets = tempDir("nema-assets-bad-");
    await expect(startLocalRuntime({ home, assetsDir: assets })).rejects.toThrow(/manifest/i);
    expect(existsSync(join(home, "instance.json"))).toBe(false);
    expect(existsSync(join(home, "db"))).toBe(false);
  });

  it("rejects daemon-token permissions before database creation", async () => {
    const home = join(tempDir("nema-home-"), "untrusted-token");
    const dataDir = join(home, "data");
    mkdirSync(dataDir, { recursive: true });
    const tokenFile = join(dataDir, "daemon-token");
    writeFileSync(tokenFile, "a".repeat(64), { mode: 0o644 });
    // On Windows the mode is ignored and a file under the user's temp dir already has a private DACL, so widen it.
    if (process.platform === "win32") {
      execFileSync(join(process.env.SystemRoot ?? "C:/Windows", "System32", "icacls.exe"), [tokenFile, "/grant", "*S-1-1-0:R"], { windowsHide: true, stdio: "ignore" });
    }
    await expect(startLocalRuntime({ home, assetsDir: testAssets() })).rejects.toThrow(/trusted private file|private Windows ACL/i);
    expect(existsSync(join(home, "db"))).toBe(false);
    expect(await discoverInstance(home)).toBeNull();
  });

  it("rejects malformed daemon-token content after the token file is protected", async () => {
    const home = join(tempDir("nema-home-"), "malformed-token");
    const dataDir = join(home, "data");
    mkdirSync(dataDir, { recursive: true });
    const tokenFile = join(dataDir, "daemon-token");
    writeFileSync(tokenFile, "00", { mode: 0o600 });
    protectPrivatePath(tokenFile);
    await expect(startLocalRuntime({ home, assetsDir: testAssets() })).rejects.toThrow(/malformed/i);
    expect(existsSync(join(home, "db"))).toBe(false);
    expect(await discoverInstance(home)).toBeNull();
  });

  it("rejects a daemon-token directory redirected through a native junction", async () => {
    const parent = tempDir("nema-home-");
    const home = join(parent, "reparse-home");
    mkdirSync(home);
    const outside = join(parent, "outside-data");
    mkdirSync(outside);
    writeFileSync(join(outside, "daemon-token"), "a".repeat(64), { mode: 0o600 });
    protectPrivatePath(join(outside, "daemon-token"));
    symlinkSync(outside, join(home, "data"), "junction");
    await expect(startLocalRuntime({ home, assetsDir: testAssets() })).rejects.toThrow();
    expect(existsSync(join(home, "db"))).toBe(false);
    expect(await discoverInstance(home)).toBeNull();
  });

  it("rejects a database root redirected into another managed home", async () => {
    const parent = tempDir("nema-home-");
    const home = join(parent, "first-home");
    const otherHome = join(parent, "second-home");
    const dbTarget = join(otherHome, "db");
    mkdirSync(home, { recursive: true });
    mkdirSync(dbTarget, { recursive: true });
    writeFileSync(join(dbTarget, "ownership-sentinel"), "untouched");
    symlinkSync(dbTarget, join(home, "db"), "junction");
    await expect(startLocalRuntime({ home, assetsDir: testAssets() })).rejects.toThrow(/real directory/i);
    expect(readFileSync(join(dbTarget, "ownership-sentinel"), "utf8")).toBe("untouched");
    expect(await discoverInstance(home)).toBeNull();
  });

  it("rolls back after a late gateway bind collision and leaves the disk database reusable", async () => {
    const home = join(tempDir("nema-home-"), "late-gateway-failure");
    const assetsDir = testAssets();
    const occupied = net.createServer();
    await new Promise<void>((resolvePromise, reject) => {
      occupied.once("error", reject);
      occupied.listen(0, "127.0.0.1", resolvePromise);
    });
    const address = occupied.address();
    if (!address || typeof address === "string") throw new Error("test port was not allocated");
    try {
      await expect(startLocalRuntime({ home, assetsDir, webPort: address.port })).rejects.toThrow(/EADDRINUSE|address already in use/i);
      expect(await discoverInstance(home)).toBeNull();
      const reopened = await createLocalDb(join(home, "db"));
      await reopened.close();
    } finally {
      await new Promise<void>((resolvePromise) => occupied.close(() => resolvePromise()));
    }
    const recovered = await startLocalRuntime({ home, assetsDir });
    runtimes.push(recovered);
  }, 60_000);

  function startupPhases(text: string): Record<string, number> {
    const phases: Record<string, number> = {};
    for (const line of text.split("\n")) {
      if (!line.includes("\"startup-phase\"")) continue;
      try {
        const value = JSON.parse(line) as { state?: string; phase?: string; ms?: number };
        if (value.state === "startup-phase" && value.phase && typeof value.ms === "number") phases[value.phase] = value.ms;
      } catch { /* a partial stdout chunk is not a phase line */ }
    }
    return phases;
  }

  it("opens the database before the managed web server accepts HTTP", async () => {
    const assetsDir = testAssets();
    const fixtures = join(assetsDir, "fixtures");
    const release = join(fixtures, "web-release");
    writeFileSync(join(fixtures, "web-wait-for-release"), "1\n");
    const home = join(tempDir("nema-home-"), "web-db-overlap");
    const chunks: string[] = [];
    const original = process.stdout.write;
    process.stdout.write = ((chunk: string | Uint8Array) => {
      chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return original.call(process.stdout, chunk as string);
    }) as typeof process.stdout.write;
    const pending = startLocalRuntime({ home, assetsDir });
    let settled = false;
    try {
      const deadline = Date.now() + 15_000;
      let overlapped = false;
      while (Date.now() < deadline) {
        const phases = startupPhases(chunks.join(""));
        if (typeof phases.db === "number" && phases.web === undefined && !existsSync(release)) {
          overlapped = true;
          break;
        }
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
      }
      expect(overlapped, chunks.join("").slice(-1500)).toBe(true);
      writeFileSync(release, "1\n");
      const runtime = await pending;
      settled = true;
      runtimes.push(runtime);
      const done = startupPhases(chunks.join(""));
      expect(done.db).toBeLessThan(done.web);
      expect(done.daemon).toBeGreaterThan(done.web);
    } finally {
      process.stdout.write = original;
      if (!existsSync(release)) writeFileSync(release, "1\n");
      if (!settled) {
        try { runtimes.push(await pending); } catch { /* the assertion above is the failure */ }
      }
    }
  }, 45_000);

  it("keeps the web readiness budget until database startup has finished", async () => {
    // A from-spawn budget of 300ms is already gone before this hold ends. The packaged
    // failure was that same shape: PGlite still running while Next's 15s clock expired.
    setWebReadyTimeoutForTests(300);
    const assetsDir = testAssets();
    const fixtures = join(assetsDir, "fixtures");
    const release = join(fixtures, "web-release");
    writeFileSync(join(fixtures, "web-wait-for-release"), "1\n");
    const home = join(tempDir("nema-home-"), "web-budget-after-db");
    setBeforeWebBudgetForTests(async () => {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 400));
      writeFileSync(release, "1\n");
    });
    try {
      runtimes.push(await startLocalRuntime({ home, assetsDir }));
    } finally {
      if (!existsSync(release)) writeFileSync(release, "1\n");
    }
  }, 45_000);

  it("stops a web process that exits before listen and does not publish the home", async () => {
    const assetsDir = testAssets();
    writeFileSync(join(assetsDir, "fixtures", "web-exit-before-listen"), "1\n");
    const home = join(tempDir("nema-home-"), "web-exit-before-listen");
    await expect(startLocalRuntime({ home, assetsDir })).rejects.toThrow(/Managed Web|exited unexpectedly/);
    expect(await discoverInstance(home)).toBeNull();
  }, 45_000);

  it("recovers a committed running token on reopen and does not reclaim it during shutdown", async () => {
    const home = join(tempDir("nema-home-"), "crashed-core");
    const assetsDir = testAssets();
    mkdirSync(join(home, "data"), { recursive: true });
    const crashedDb = await createLocalDb(join(home, "db"));
    const workspace = await createWorkspace(crashedDb, join(home, "data"), "crash recovery");
    const posted = await postUserMessage(crashedDb, workspace.id, "committed before core crash", { authorUserId: "usr_local" });
    const running = await claimNextTask(crashedDb, "crashed-daemon");
    expect(running?.runToken).toMatch(/^[0-9a-f]{64}$/);
    await crashedDb.query("update workspaces set archived_at = now() where id = $1", [workspace.id]);
    const staleToken = running!.runToken!;
    await crashedDb.close();

    const runtime = await startLocalRuntime({ home, assetsDir });
    runtimes.push(runtime);
    await Promise.all([runtime.close(), runtime.close()]);
    runtimes.splice(runtimes.indexOf(runtime), 1);
    expect(await discoverInstance(home)).toBeNull();

    const reopened = await createLocalDb(join(home, "db"));
    try {
      const task = await getTask(reopened, posted.task.id);
      expect(task?.status).toBe("queued");
      expect(task?.runToken).toBeNull();
      expect(await resolveRunToken(reopened, staleToken)).toBeNull();
      const counts = await reopened.query<{ interruptions: number }>("select interruptions from tasks where id = $1", [posted.task.id]);
      expect(counts[0]?.interruptions).toBe(1);
    } finally { await reopened.close(); }
  });
});

describe("first-run database seed (#265)", () => {
  let seedDir: string;
  let seed: string;

  beforeAll(async () => {
    seedDir = mkdtempSync(join(tmpdir(), "nema-runtime-seed-"));
    seed = join(seedDir, "preset-db.tar.gz");
    await writeSeedArchive(seed);
  }, 60_000);

  afterAll(() => rmSync(seedDir, { recursive: true, force: true }));

  /** Adds the optional manifest entry; `source` null leaves the named file missing. */
  function withPresetDb(assetsDir: string, source: string | null): string {
    const entry = "preset/preset-db.tar.gz";
    if (source) {
      mkdirSync(join(assetsDir, "preset"), { recursive: true });
      copyFileSync(source, join(assetsDir, entry));
    }
    const manifestPath = join(assetsDir, "runtime-manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>, presetDb: entry }));
    return assetsDir;
  }

  /** Starts a runtime and returns the `preset-db` diagnostic lines it wrote to stdout. */
  async function startCapturing(home: string, assetsDir: string): Promise<{ lines: Array<Record<string, unknown>>; startedAt: Date }> {
    const lines: Array<Record<string, unknown>> = [];
    const write = vi.spyOn(process.stdout, "write");
    const startedAt = new Date();
    try {
      runtimes.push(await startLocalRuntime({ home, assetsDir }));
    } finally {
      for (const [chunk] of write.mock.calls) {
        for (const line of String(chunk).split("\n")) {
          if (!line.includes("\"preset-db\"")) continue;
          lines.push(JSON.parse(line) as Record<string, unknown>);
        }
      }
      write.mockRestore();
    }
    return { lines, startedAt };
  }

  it("does nothing extra when the payload has no presetDb entry", async () => {
    const home = join(tempDir("nema-home-"), "no-seed");
    const { lines } = await startCapturing(home, testAssets());
    expect(lines).toEqual([]);
    expect(existsSync(join(home, "db", "PG_VERSION"))).toBe(true);
  });

  it("seeds a fresh home before the database opens, and migrate finds nothing to apply", async () => {
    const home = join(tempDir("nema-home-"), "seeded");
    let applied: Array<{ name: string; applied_at: string | Date }> = [];
    setRuntimeReadyHookForTests(async ({ db }) => {
      applied = await db.query<{ name: string; applied_at: string | Date }>("select name, applied_at from schema_migrations");
    });
    const { lines, startedAt } = await startCapturing(home, withPresetDb(testAssets(), seed));
    expect(lines).toEqual([{ state: "preset-db", result: "seeded", ms: expect.any(Number) }]);
    expect(applied.length).toBeGreaterThan(0);
    for (const row of applied) expect(new Date(row.applied_at).getTime()).toBeLessThan(startedAt.getTime());
    expect(readdirSync(home).filter((name) => name.startsWith("db.preset-"))).toEqual([]);
  });

  it("falls back to a full initialization with one diagnostic when the seed is corrupt", async () => {
    const home = join(tempDir("nema-home-"), "corrupt-seed");
    const corrupt = join(seedDir, "corrupt.tar.gz");
    writeFileSync(corrupt, "not a gzip stream");
    const { lines } = await startCapturing(home, withPresetDb(testAssets(), corrupt));
    expect(lines).toEqual([{ state: "preset-db", result: "fallback", reason: expect.any(String) }]);
    expect(existsSync(join(home, "db", "PG_VERSION"))).toBe(true);
    expect(readdirSync(home).filter((name) => name.startsWith("db.preset-"))).toEqual([]);
  });

  it("does not block startup when the manifest names a seed file that is missing", async () => {
    const home = join(tempDir("nema-home-"), "missing-seed");
    const { lines } = await startCapturing(home, withPresetDb(testAssets(), null));
    expect(lines).toEqual([{ state: "preset-db", result: "fallback", reason: expect.stringMatching(/presetDb/) }]);
    expect(existsSync(join(home, "db", "PG_VERSION"))).toBe(true);
  });

  it("leaves an existing database alone", async () => {
    const home = join(tempDir("nema-home-"), "existing-db");
    mkdirSync(join(home, "data"), { recursive: true });
    const existing = await createLocalDb(join(home, "db"));
    const workspace = await createWorkspace(existing, join(home, "data"), "kept across the seed check");
    await existing.close();
    let found = 0;
    setRuntimeReadyHookForTests(async ({ db }) => {
      found = (await db.query("select id from workspaces where id = $1", [workspace.id])).length;
    });
    const { lines } = await startCapturing(home, withPresetDb(testAssets(), seed));
    expect(lines).toEqual([]);
    expect(found).toBe(1);
  });
});
