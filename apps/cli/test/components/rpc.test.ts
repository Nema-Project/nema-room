// The daemon's component RPC with a fixture lock and a fake installer: no download, no real ~/.nema.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ReadinessReply } from "@nema/shared";
import { VersionProbe, detectAgentClis, type VersionResult } from "../../src/agentClis.js";
import { componentProcessEnv, registerComponentHandlers, type ComponentRpcOptions, type ComponentView } from "../../src/components/rpc.js";
import { installComponent, type InstallOptions } from "../../src/components/install.js";
import { lockHash, readLock } from "../../src/components/lock.js";
import { effectiveFromCandidate } from "../../src/components/candidate.js";
import { launcherName } from "../../src/components/store.js";
import type { ComponentStatus } from "../../src/components/types.js";
import { RpcRouter } from "../../src/daemon/rpc.js";
import type { NemaConfig } from "../../src/config.js";
import { fakeComponent, fakeSource, writeLock, type FakeComponent } from "./fixtures.js";

let root: string;
let nemaHome: string;
let runtimeRoot: string;
let lockPath: string;
let component: FakeComponent;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nema-component-rpc-"));
  nemaHome = path.join(root, "home");
  runtimeRoot = path.join(root, "runtime");
  component = fakeComponent(path.join(root, "exec.log"));
  lockPath = writeLock(path.join(root, "graphify-lock.json"), component);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const platform = { platform: process.platform, arch: process.arch, musl: false };

function setup(extra: Partial<Omit<ComponentRpcOptions, "nemaHome">> = {}) {
  const rpc = new RpcRouter();
  const handle = registerComponentHandlers(rpc, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform }, ...extra });
  let seq = 0;
  const call = async (method: string, params: unknown = {}) => {
    const response = await rpc.handle({ type: "rpc.request", id: `r${++seq}`, method, params });
    if (!response.ok) throw new Error(response.error);
    return response.result;
  };
  const status = async () => ((await call("components.status")) as { components: ComponentView[] }).components[0]!;
  return { call, status, close: handle.close };
}

const lockTotal = () => [component.target.python, ...component.target.wheels].reduce((sum, entry) => sum + entry.size, 0);
const notInstalled = (): ComponentStatus => ({ state: "not-installed", name: "graphify", lockHash: lockHash(component.target) });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("components.status", () => {
  test("offers the lock's summed size, the store location and the upstream hosts without installing anything", async () => {
    const install = vi.fn();
    const view = await setup({ install }).status();
    expect(view.name).toBe("graphify");
    expect(view.status.state).toBe("not-installed");
    expect(view.offer).toEqual({
      lockHash: lockHash(component.target),
      totalBytes: lockTotal(),
      location: path.join(runtimeRoot, "graphify"),
      hosts: ["github.com", "files.pythonhosted.org"],
    });
    expect(view.settings.offline).toEqual({ value: false, source: null, config: false });
    expect(install).not.toHaveBeenCalled();
  });

  test("an unsupported platform has no offer and says why", async () => {
    const view = await setup({ components: { runtimeRoot, lockPath, platform: { platform: "linux", arch: "x64", musl: true } } }).status();
    expect(view.offer).toBeNull();
    expect(view.status).toMatchObject({ state: "failed", reason: "unsupported-platform" });
  });

  test("an unreadable lock is reported as such, not as not-installed", async () => {
    writeFileSync(lockPath, "{");
    const view = await setup().status();
    expect(view.offer).toBeNull();
    expect(view.status).toMatchObject({ state: "failed", reason: "lock-unreadable" });
  });
});

describe("components.install", () => {
  test("refuses without the user's confirmation and never calls the installer", async () => {
    const install = vi.fn();
    const { call } = setup({ install });
    await expect(call("components.install", { name: "graphify" })).rejects.toThrow(/confirmation/);
    await expect(call("components.install", { name: "graphify", confirmed: "yes" })).rejects.toThrow(/confirmation/);
    expect(install).not.toHaveBeenCalled();
  });

  test("refuses an unknown component", async () => {
    const { call } = setup({ install: vi.fn() });
    await expect(call("components.install", { name: "other", confirmed: true })).rejects.toThrow(/Unknown component/);
  });

  test("refuses when the confirmed offer was for another lock", async () => {
    const install = vi.fn();
    const { call } = setup({ install });
    await expect(call("components.install", { name: "graphify", confirmed: true, lockHash: "0".repeat(64) })).rejects.toThrow(/confirm again/);
    expect(install).not.toHaveBeenCalled();
  });

  test("a refusal carries what the page needs to say it in its language (#299 batch 1)", async () => {
    const changed = new RpcRouter();
    registerComponentHandlers(changed, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform }, install: vi.fn() });
    expect(await changed.handle({ type: "rpc.request", id: "1", method: "components.install", params: { name: "graphify", confirmed: true, lockHash: "0".repeat(64) } }))
      .toMatchObject({ ok: false, error: "the component offer changed; confirm again", code: "components.offer-changed" });

    // No offer on this platform: the status's own reason travels as Graphify facts, the text stays the fallback.
    const unsupported = new RpcRouter();
    registerComponentHandlers(unsupported, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform: { platform: "linux", arch: "x64", musl: true } }, install: vi.fn() });
    const refused = await unsupported.handle({ type: "rpc.request", id: "2", method: "components.install", params: { name: "graphify", confirmed: true } });
    expect(refused).toMatchObject({ ok: false, graphifyError: { code: "graphify-unavailable", state: "failed", status: { state: "failed", reason: "unsupported-platform" } } });
    expect(refused).not.toHaveProperty("code");
  });

  test("answers at once, reports installing while the installer runs, and runs one install at a time", async () => {
    const gate = deferred<ComponentStatus>();
    const install = vi.fn((_name: string, _o: InstallOptions) => gate.promise);
    const { call, status } = setup({ install });
    const started = (await call("components.install", { name: "graphify", confirmed: true, lockHash: lockHash(component.target) })) as ComponentView;
    expect(started.status.state).toBe("installing");
    expect((await status()).status).toMatchObject({ state: "installing", progress: { downloadedBytes: 0, totalBytes: lockTotal() } });
    await call("components.install", { name: "graphify", confirmed: true });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    gate.resolve(notInstalled());
    await vi.waitFor(async () => expect((await status()).status.state).toBe("not-installed"));
    expect(install).toHaveBeenCalledTimes(1);
  });

  test("force reinstalls an installed component; without it the install is a no-op", async () => {
    // Seed the store as installed: the active pointer's launcher file is what the status reads.
    const hash = lockHash(component.target);
    const dir = path.join(runtimeRoot, "graphify", hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, launcherName(process.platform)), "#!/bin/sh\nexit 0\n");
    writeFileSync(path.join(runtimeRoot, "graphify", "current.json"), JSON.stringify({ active: hash }));
    expect((await setup().status()).status.state).toBe("installed");

    const install = vi.fn(async (_name: string, _o: InstallOptions) => notInstalled());
    const { call } = setup({ install });
    const current = (await call("components.install", { name: "graphify", confirmed: true, lockHash: hash })) as ComponentView;
    expect(current.status.state).toBe("installed");
    expect(install).not.toHaveBeenCalled();

    await call("components.install", { name: "graphify", confirmed: true, lockHash: hash, force: true });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(install.mock.calls[0]![1].force).toBe(true);
    // A bundled repair carries its identity too: an upgrade committing while it waits for the
    // install lock must abort it instead of letting it activate the bundled tree over the newer one.
    expect(install.mock.calls[0]![1].repairLockHash).toBe(hash);
  });

  test("a plain install of the damaged bundled tree carries its identity too", async () => {
    // Seed the store as installed, then damage the tree: the status is no longer "installed", so a
    // plain confirmed install proceeds. The offer it confirms is the active bundled effective
    // lock, so it must carry that lock's hash as its identity even without force — an upgrade
    // committing while the install waits for the install lock must abort it instead of letting it
    // activate the bundled tree over the newer one.
    const hash = lockHash(component.target);
    const dir = path.join(runtimeRoot, "graphify", hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, launcherName(process.platform)), "#!/bin/sh\nexit 0\n");
    writeFileSync(path.join(runtimeRoot, "graphify", "current.json"), JSON.stringify({ active: hash }));
    rmSync(path.join(dir, launcherName(process.platform)));

    const install = vi.fn(async (_name: string, _o: InstallOptions) => notInstalled());
    const { call, status } = setup({ install });
    expect((await status()).status.state).not.toBe("installed");
    await call("components.install", { name: "graphify", confirmed: true, lockHash: hash });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(install.mock.calls[0]![1].force).toBe(false);
    expect(install.mock.calls[0]![1].expectedLockHash).toBe(hash);
    expect(install.mock.calls[0]![1].repairLockHash).toBe(hash);
    expect(install.mock.calls[0]![1].candidate).toBeUndefined();
    expect(install.mock.calls[0]![1].lock).toBeUndefined();
  });

  test.skipIf(process.platform === "win32")("a forced reinstall while offline lands on the installed status as a failed attempt", async () => {
    // The real installer against the fake source: seed a real install while online.
    const source = await fakeSource(component);
    try {
      const seeded = await installComponent("graphify", { env: { env: source.env(), runtimeRoot, lockPath, platform } });
      expect(seeded.state).toBe("installed");
      const requests = source.requests.length;
      // Offline now: the repair cannot download, and the status must say so instead of "ready".
      const { call, status } = setup({ env: { ...source.env(), NEMA_GRAPHIFY_OFFLINE: "1" } });
      await call("components.install", { name: "graphify", confirmed: true, lockHash: lockHash(component.target), force: true });
      await vi.waitFor(async () => {
        expect((await status()).status).toMatchObject({ state: "installed", lastFailure: { reason: "offline" } });
      });
      expect(source.requests).toHaveLength(requests);
    } finally {
      await source.close();
    }
  });

  test("cancel aborts the running install", async () => {
    let signal: AbortSignal | undefined;
    const install = vi.fn((_name: string, o: InstallOptions) => {
      signal = o.signal;
      return new Promise<ComponentStatus>((resolve) => {
        o.signal?.addEventListener("abort", () => resolve(notInstalled()));
      });
    });
    const { call } = setup({ install });
    await call("components.install", { name: "graphify", confirmed: true });
    await vi.waitFor(() => expect(signal).toBeDefined());
    const after = (await call("components.cancel", { name: "graphify" })) as ComponentView;
    expect(signal?.aborted).toBe(true);
    expect(after.status.state).toBe("not-installed");
    // This installer resolved despite the abort: the cancel answer says the attempt did not stop.
    expect(after.cancelled).toBe(false);
  });

  test("a cancel whose installer throws the abort answers cancelled: true", async () => {
    const install = vi.fn((_name: string, o: InstallOptions) => {
      return new Promise<ComponentStatus>((_resolve, reject) => {
        o.signal?.addEventListener("abort", () => {
          const error = new Error("The operation was aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    });
    const { call } = setup({ install });
    await call("components.install", { name: "graphify", confirmed: true });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    const after = (await call("components.cancel", { name: "graphify" })) as ComponentView;
    expect(after.cancelled).toBe(true);
  });

  test("passes the confirmed lock-hash to the installer", async () => {
    const install = vi.fn(async (_name: string, _o: InstallOptions) => notInstalled());
    const { call } = setup({ install });
    await call("components.install", { name: "graphify", confirmed: true, lockHash: lockHash(component.target) });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(install.mock.calls[0]![1].expectedLockHash).toBe(lockHash(component.target));
  });

  test("passes the offline setting and the saved mirrors to the installer", async () => {
    const install = vi.fn(async (_name: string, _o: InstallOptions) => notInstalled());
    const { call } = setup({ install });
    await call("components.configure", { name: "graphify", pythonMirror: "https://mirror.example/python/", pypiBase: "https://pypi.example" });
    await call("components.install", { name: "graphify", confirmed: true });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    const env = install.mock.calls[0]![1].env!;
    expect(env.env?.NEMA_GRAPHIFY_PYTHON_MIRROR).toBe("https://mirror.example/python");
    expect(env.env?.NEMA_GRAPHIFY_PYPI_BASE).toBe("https://pypi.example");
    expect(env.offline).toBe(false);
  });

  test("close aborts a running install", async () => {
    let signal: AbortSignal | undefined;
    const install = vi.fn((_name: string, o: InstallOptions) => {
      signal = o.signal;
      return new Promise<ComponentStatus>((resolve) => {
        o.signal?.addEventListener("abort", () => resolve(notInstalled()));
      });
    });
    const { call, close } = setup({ install });
    await call("components.install", { confirmed: true });
    await vi.waitFor(() => expect(signal).toBeDefined());
    await close();
    expect(signal?.aborted).toBe(true);
  });
});

describe("components.configure", () => {
  test("saves the mirror fields to the same config the variables stand for, and clears them", async () => {
    const { call } = setup();
    const view = (await call("components.configure", { name: "graphify", pythonMirror: "https://mirror.example/python/", pypiBase: "https://pypi.example" })) as ComponentView;
    expect(view.settings.pythonMirror).toEqual({ value: "https://mirror.example/python", source: "config", config: "https://mirror.example/python" });
    expect(view.offer?.hosts).toEqual(["mirror.example", "pypi.example"]);
    expect(JSON.parse(readFileSync(path.join(nemaHome, "config.json"), "utf8")).components).toEqual({
      pythonMirror: "https://mirror.example/python",
      pypiBase: "https://pypi.example",
    });
    const cleared = (await call("components.configure", { name: "graphify", pythonMirror: null, pypiBase: "" })) as ComponentView;
    expect(cleared.settings.pythonMirror).toEqual({ value: null, source: null, config: null });
    expect(JSON.parse(readFileSync(path.join(nemaHome, "config.json"), "utf8")).components).toBeUndefined();
  });

  test("rejects a mirror that is not a plain http(s) URL", async () => {
    const { call } = setup();
    await expect(call("components.configure", { pythonMirror: "ftp://mirror.example" })).rejects.toThrow(/http\(s\)/);
    await expect(call("components.configure", { pypiBase: "https://user:pw@pypi.example" })).rejects.toThrow(/http\(s\)/);
    await expect(call("components.configure", { pypiBase: 42 })).rejects.toThrow(/invalid pypiBase/);
  });

  test("an environment variable wins over the saved field and is reported as the source", async () => {
    const install = vi.fn(async (_name: string, _o: InstallOptions) => notInstalled());
    const { call } = setup({ install, env: { NEMA_GRAPHIFY_PYTHON_MIRROR: "https://env.example/py" } });
    const view = (await call("components.configure", { pythonMirror: "https://saved.example/py" })) as ComponentView;
    expect(view.settings.pythonMirror).toEqual({ value: "https://env.example/py", source: "env", config: "https://saved.example/py" });
    expect(view.offer?.hosts[0]).toBe("env.example");
    await call("components.install", { confirmed: true });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    expect(install.mock.calls[0]![1].env?.env?.NEMA_GRAPHIFY_PYTHON_MIRROR).toBe("https://env.example/py");
  });

  test("the offline switch is saved and reported, and an environment variable that sets it wins", async () => {
    const { call } = setup();
    const on = (await call("components.configure", { offline: true })) as ComponentView;
    expect(on.settings.offline).toEqual({ value: true, source: "config", config: true });
    expect(on.status).toMatchObject({ state: "failed", reason: "offline" });
    const off = (await call("components.configure", { offline: false })) as ComponentView;
    expect(off.settings.offline).toEqual({ value: false, source: null, config: false });
    const forced = await setup({ env: { NEMA_GRAPHIFY_OFFLINE: "1" } }).status();
    expect(forced.settings.offline).toEqual({ value: true, source: "env", config: false });
  });
});

describe("componentProcessEnv", () => {
  test("fills only the variables that are unset or blank", () => {
    const config = { components: { pythonMirror: "https://a.example", pypiBase: "https://b.example" } };
    expect(componentProcessEnv(config, { NEMA_GRAPHIFY_PYTHON_MIRROR: "https://env.example", NEMA_GRAPHIFY_PYPI_BASE: "  " })).toMatchObject({
      NEMA_GRAPHIFY_PYTHON_MIRROR: "https://env.example",
      NEMA_GRAPHIFY_PYPI_BASE: "https://b.example",
    });
  });
});

describe("agent CLI detection", () => {
  test("reports versions of installed CLIs and the official install page of missing ones, running no installer", async () => {
    const ran: string[] = [];
    const agents = await detectAgentClis(async (command) => {
      ran.push(command);
      if (command === "claude") return "2.1.400 (Claude Code)\nextra\n";
      throw new Error("ENOENT");
    });
    expect(ran.sort()).toEqual(["claude", "codex", "opencode"]);
    expect(agents).toEqual([
      { id: "codex", command: "codex", installed: false, version: null, installUrl: "https://developers.openai.com/codex/cli" },
      { id: "claude-code", command: "claude", installed: true, version: "2.1.400 (Claude Code)", installUrl: "https://code.claude.com/docs/en/setup" },
      { id: "opencode", command: "opencode", installed: false, version: null, installUrl: "https://opencode.ai/docs/" },
    ]);
  });

  test("agents.detect answers through the injected detector", async () => {
    const detectAgents = vi.fn(async () => [{ id: "codex", installed: true }]);
    const { call } = setup({ detectAgents });
    expect(await call("agents.detect")).toEqual({ agents: [{ id: "codex", installed: true }] });
  });
});

describe("agent readiness (#302)", () => {
  test("agents.readiness passes force through to the injected computation", async () => {
    const reply = { current: "codex-direct", runtimes: [], checkedAt: "2026-11-27T00:00:00.000Z" };
    const readiness = vi.fn(async (_o: { force: boolean }) => reply as ReadinessReply);
    const { call } = setup({ readiness });
    expect(await call("agents.readiness")).toEqual(reply);
    expect(await call("agents.readiness", { force: true })).toEqual(reply);
    expect(readiness.mock.calls.map(([o]) => o.force)).toEqual([false, true]);
  });

  test("agents.readiness refuses a force that is not a boolean", async () => {
    const { call } = setup({ readiness: async () => ({}) as never });
    await expect(call("agents.readiness", { force: "yes" })).rejects.toThrow(/force/);
  });

  test("agents.readiness computes from this daemon's home with the shared probe, and agents.detect is untouched", async () => {
    const execute = vi.fn(async (): Promise<VersionResult> => ({ kind: "ok", version: "2.1.400 (Claude Code)" }));
    const detectAgents = vi.fn(async () => [{ id: "claude-code", installed: false }]);
    const { call } = setup({ versionProbe: new VersionProbe({ execute }), codexHome: path.join(root, "codex"), detectAgents });
    const reply = (await call("agents.readiness")) as ReadinessReply;
    expect(reply.current).toBe("codex-direct");
    expect(Number.isNaN(Date.parse(reply.checkedAt))).toBe(false);
    expect(reply.runtimes).toEqual([
      { runtime: "codex-direct", state: "not_signed_in", account: { id: "acct_0000000000", implicit: true, authMode: "siwc" } },
      {
        runtime: "claude-code", state: "not_signed_in", reason: "no_enabled_account",
        cli: { command: "claude", version: "2.1.400 (Claude Code)", installUrl: "https://code.claude.com/docs/en/setup" },
      },
      {
        runtime: "opencode", state: "not_signed_in", reason: "no_enabled_account",
        cli: { command: "opencode", version: "2.1.400 (Claude Code)", installUrl: "https://opencode.ai/docs/" },
      },
    ]);
    // The cached ok answer is reused by an ordinary call and bypassed by force.
    await call("agents.readiness");
    expect(execute).toHaveBeenCalledTimes(2);
    await call("agents.readiness", { force: true });
    expect(execute).toHaveBeenCalledTimes(4);
    // The components page path still goes through its own detector, not the readiness cache.
    expect(await call("agents.detect")).toEqual({ agents: [{ id: "claude-code", installed: false }] });
  });
});

// #280: the update check, upgrade and revert RPC. PyPI, the resolver and the installer are fakes;
// the store is a seeded installed tree, so no download or ~/.nema is involved.
describe("component updates", () => {
  function seedInstalled() {
    const hash = lockHash(component.target);
    const dir = path.join(runtimeRoot, "graphify", hash);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, launcherName(process.platform)), "#!/bin/sh\nexit 0\n");
    writeFileSync(path.join(runtimeRoot, "graphify", "current.json"), JSON.stringify({ active: hash, previous: null }));
    return hash;
  }

  const fetchJson = async () => ({ info: { version: "0.9.118" } });

  function fakeResolve() {
    const candidate = {
      schemaVersion: 1 as const,
      component: "graphify" as const,
      graphifyy: "0.9.118",
      resolvedAt: "2026-12-04T00:00:00.000Z",
      source: "https://pypi.org/pypi/graphifyy/json",
      python: readLock(lockPath).python,
      targets: {},
    };
    return vi.fn(async (input: { shipped: ReturnType<typeof readLock>; platform: { platform: string; arch: string } }) => {
      const wheels = component.target.wheels.map((wheel) => ({ ...wheel, sha256: "9".repeat(64) }));
      const key = `${input.platform.platform}-${input.platform.arch}`;
      const resolved = { ...candidate, targets: { [key]: { wheels } } };
      const effective = effectiveFromCandidate(input.shipped, resolved, input.platform as never)!;
      return { candidate: resolved, effective };
    });
  }

  test("a manual check records its source and reports an available version", async () => {
    seedInstalled();
    const { call } = setup({ fetchJson });
    const body = (await call("components.check")) as { components: ComponentView[] };
    expect(body.components[0]!.update).toMatchObject({
      state: "available",
      installedVersion: "0.9.95",
      latestVersion: "0.9.118",
      bundledVersion: "0.9.95",
      upgraded: false,
    });
    expect(readFileSync(path.join(runtimeRoot, "graphify", "update-check.json"), "utf8")).toContain("https://pypi.org/pypi/graphifyy/json");
  });

  test("upgrades only the version the check offered and hands the candidate to the installer", async () => {
    seedInstalled();
    const resolve = fakeResolve();
    let candidatePresentAtInstall: boolean | null = null;
    let candidateHashAtInstall = "";
    const install = vi.fn(async (_name: string, options: InstallOptions) => {
      candidateHashAtInstall = options.expectedLockHash ?? "";
      candidatePresentAtInstall = existsSync(path.join(runtimeRoot, "graphify", "update-locks", `${candidateHashAtInstall}.json`));
      return { state: "installed" as const, name: "graphify" as const, lockHash: "9".repeat(64), path: "/p", launcher: "/p/graphify", version: { graphifyy: "0.9.118", python: "3.14.10" } };
    });
    const { call } = setup({ fetchJson, resolve, install });
    await call("components.upgrade", { name: "graphify", confirmed: true, version: "0.9.118" });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    const options = install.mock.calls[0]![1] as InstallOptions;
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(options.lock?.graphifyy).toBe("0.9.118");
    expect(options.candidate?.graphifyy).toBe("0.9.118");
    expect(options.expectedLockHash).toBe(options.lock?.targets[`${process.platform}-${process.arch}`] && lockHash(options.lock!.targets[`${process.platform}-${process.arch}`] as never));
    // The installer publishes the candidate under its own lock (P1-1); the RPC writes nothing.
    expect(candidatePresentAtInstall).toBe(false);
    expect(existsSync(path.join(runtimeRoot, "graphify", "update-locks", `${candidateHashAtInstall}.json`))).toBe(false);
  });

  test("refuses a version the check did not offer and never resolves or installs", async () => {
    seedInstalled();
    const resolve = vi.fn();
    const install = vi.fn();
    const { call } = setup({ fetchJson: async () => ({ info: { version: "0.9.120" } }), resolve, install });
    await expect(call("components.upgrade", { name: "graphify", confirmed: true, version: "0.9.118" })).rejects.toThrow(/offer changed/);
    await new Promise((r) => setTimeout(r, 0));
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("refuses a downgrade even when the check record names it", async () => {
    seedInstalled();
    const resolve = vi.fn();
    const install = vi.fn();
    const { call } = setup({ fetchJson: async () => ({ info: { version: "0.9.90" } }), resolve, install });
    await expect(call("components.upgrade", { name: "graphify", confirmed: true, version: "0.9.90" })).rejects.toThrow(/not newer than the installed/);
    await new Promise((r) => setTimeout(r, 0));
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("refuses an upgrade without confirmation, while offline, or before install", async () => {
    seedInstalled();
    const { call } = setup({ fetchJson });
    await expect(call("components.upgrade", { name: "graphify", version: "0.9.118" })).rejects.toThrow(/confirmation/);

    const offline = new RpcRouter();
    registerComponentHandlers(offline, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform }, getConfig: () => ({ components: { offline: true } }) as never, fetchJson });
    await expect(offline.handle({ type: "rpc.request", id: "1", method: "components.upgrade", params: { name: "graphify", confirmed: true, version: "0.9.118" } })).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/turned off/) });

    rmSync(path.join(runtimeRoot, "graphify"), { recursive: true, force: true });
    await expect(call("components.upgrade", { name: "graphify", confirmed: true, version: "0.9.118" })).rejects.toThrow(/must be installed/);
  });

  test("revert runs through the same background job and reports installing", async () => {
    seedInstalled();
    let release!: (status: ComponentStatus) => void;
    const revert = vi.fn(() => new Promise<ComponentStatus>((resolve) => (release = resolve)));
    const { call, status } = setup({ fetchJson, revert });
    const started = (await call("components.revert", { name: "graphify" })) as ComponentView;
    expect(started.status.state).toBe("installing");
    expect(revert).toHaveBeenCalledTimes(1);
    release({ state: "installed", name: "graphify", lockHash: lockHash(component.target), path: "/p", launcher: "/p/graphify", version: { graphifyy: "0.9.95", python: "3.14.10" } });
    await vi.waitFor(async () => expect((await status()).status.state).toBe("installed"));
  });

  test("a plain install of the damaged active candidate hands its offered lock to the installer", async () => {
    seedInstalled();
    // Publish the candidate record and point the store at its hash, but leave the tree without a
    // launcher: the view still offers the candidate (activeComponent does not check tree
    // usability), and a plain confirmed install must carry that offer's lock — the shipped lock
    // would not match the confirmed hash and prepare would refuse the repair.
    const candidate = {
      schemaVersion: 1 as const,
      component: "graphify" as const,
      graphifyy: "0.9.118",
      resolvedAt: "2026-12-04T00:00:00.000Z",
      source: "https://pypi.org/pypi/graphifyy/json",
      python: readLock(lockPath).python,
      targets: { [`${process.platform}-${process.arch}`]: { wheels: component.target.wheels.map((wheel) => ({ ...wheel, sha256: "9".repeat(64) })) } },
    };
    const effective = effectiveFromCandidate(readLock(lockPath), candidate, platform)!;
    mkdirSync(path.join(runtimeRoot, "graphify", "update-locks"), { recursive: true });
    writeFileSync(path.join(runtimeRoot, "graphify", "update-locks", `${effective.lockHash}.json`), `${JSON.stringify(candidate)}\n`);
    mkdirSync(path.join(runtimeRoot, "graphify", effective.lockHash), { recursive: true });
    writeFileSync(path.join(runtimeRoot, "graphify", "current.json"), JSON.stringify({ active: effective.lockHash, previous: lockHash(component.target) }));

    const install = vi.fn(async (_name: string, _o: InstallOptions) => notInstalled());
    const { call, status } = setup({ fetchJson, install });
    const before = await status();
    expect(before.offer?.lockHash).toBe(effective.lockHash);
    expect(before.status.state).not.toBe("installed");
    await call("components.install", { name: "graphify", confirmed: true, lockHash: effective.lockHash });
    await vi.waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    const options = install.mock.calls[0]![1];
    expect(options.force).toBe(false);
    expect(options.expectedLockHash).toBe(effective.lockHash);
    expect(options.repairLockHash).toBe(effective.lockHash);
    expect(options.candidate?.graphifyy).toBe("0.9.118");
    expect(options.lock?.graphifyy).toBe("0.9.118");
  });

  test("the view still reports a damaged active candidate as upgraded, so the page can offer Revert", async () => {
    seedInstalled();
    // The same damaged-candidate store as the repair test above: the pointer names the candidate
    // and its record is published, but the tree has no launcher, so nothing reads as installed.
    const candidate = {
      schemaVersion: 1 as const,
      component: "graphify" as const,
      graphifyy: "0.9.118",
      resolvedAt: "2026-12-04T00:00:00.000Z",
      source: "https://pypi.org/pypi/graphifyy/json",
      python: readLock(lockPath).python,
      targets: { [`${process.platform}-${process.arch}`]: { wheels: component.target.wheels.map((wheel) => ({ ...wheel, sha256: "9".repeat(64) })) } },
    };
    const effective = effectiveFromCandidate(readLock(lockPath), candidate, platform)!;
    mkdirSync(path.join(runtimeRoot, "graphify", "update-locks"), { recursive: true });
    writeFileSync(path.join(runtimeRoot, "graphify", "update-locks", `${effective.lockHash}.json`), `${JSON.stringify(candidate)}\n`);
    mkdirSync(path.join(runtimeRoot, "graphify", effective.lockHash), { recursive: true });
    writeFileSync(path.join(runtimeRoot, "graphify", "current.json"), JSON.stringify({ active: effective.lockHash, previous: lockHash(component.target) }));

    const { status } = setup({ fetchJson });
    const view = await status();
    // Hiding the update block in this state would strand the person: the candidate is in effect
    // and Revert (a pointer switch) is the way back, even though the tree itself is unusable.
    expect(view.status.state).not.toBe("installed");
    expect(view.update.upgraded).toBe(true);
    expect(view.update.installedVersion).toBe("0.9.118");
  });

  test("a not-installed page performs no update check until one is asked for", async () => {
    const calls = vi.fn(fetchJson);
    const { status, call } = setup({ fetchJson: calls });
    await status();
    await new Promise((r) => setTimeout(r, 0));
    expect(calls).not.toHaveBeenCalled();
    await call("components.check");
    expect(calls).toHaveBeenCalledTimes(1);
  });

  test("an upgrade whose source changes while its re-check is in flight is refused, not resolved against the old source", async () => {
    seedInstalled();
    let pypiBase = "https://a.example";
    const getConfig = () => ({ components: { pypiBase } }) as NemaConfig;
    const gate = deferred<unknown>();
    const calls = vi.fn(async () => {
      await gate.promise;
      return { info: { version: "0.9.118" } };
    });
    const resolve = fakeResolve();
    const install = vi.fn();
    const { call } = setup({ fetchJson: calls, resolve, install, getConfig });
    const pending = call("components.upgrade", { name: "graphify", confirmed: true, version: "0.9.118" });
    // The re-check is in flight against source A; the setting changes to source B before it lands.
    // The check still answers for A (it was already running), so the handler must judge the record
    // against the source configured now — resolving against A would cross the person's setting.
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
    pypiBase = "https://b.example";
    gate.resolve(null);
    await expect(pending).rejects.toThrow(/update source changed; confirm again/);
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("an expired offer whose re-check fails reports the failed check, not a source change (#367)", async () => {
    seedInstalled();
    // The offer the page showed, from the same (default) source, checked two days ago: past the TTL.
    writeFileSync(
      path.join(runtimeRoot, "graphify", "update-check.json"),
      JSON.stringify({ latestVersion: "0.9.118", checkedAt: new Date(Date.now() - 2 * 24 * 3600_000).toISOString(), source: "https://pypi.org/pypi/graphifyy/json" }),
    );
    const calls = vi.fn(async () => {
      throw new Error("getaddrinfo ENOTFOUND pypi.org");
    });
    const resolve = vi.fn();
    const install = vi.fn();
    const rpc = new RpcRouter();
    registerComponentHandlers(rpc, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform }, fetchJson: calls, resolve, install });
    const answer = await rpc.handle({ type: "rpc.request", id: "1", method: "components.upgrade", params: { name: "graphify", confirmed: true, version: "0.9.118" } });
    expect(calls).toHaveBeenCalledTimes(1);
    expect(answer).toMatchObject({ ok: false, error: "the update check failed; try again later", code: "components.update-check-failed" });
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("a source change during a failed re-check still reports the source change with its code (#367)", async () => {
    seedInstalled();
    let pypiBase = "https://a.example";
    const getConfig = () => ({ components: { pypiBase } }) as NemaConfig;
    const gate = deferred<unknown>();
    const calls = vi.fn(async () => {
      await gate.promise;
      throw new Error("connection reset");
    });
    const resolve = vi.fn();
    const install = vi.fn();
    const rpc = new RpcRouter();
    registerComponentHandlers(rpc, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform }, fetchJson: calls, resolve, install, getConfig });
    const pending = rpc.handle({ type: "rpc.request", id: "1", method: "components.upgrade", params: { name: "graphify", confirmed: true, version: "0.9.118" } });
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
    pypiBase = "https://b.example";
    gate.resolve(null);
    expect(await pending).toMatchObject({ ok: false, error: "the update source changed; confirm again", code: "components.offer-changed" });
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("an upgrade that joins a failing check for the previous source reports the source change (#367)", async () => {
    seedInstalled();
    let pypiBase = "https://a.example";
    const getConfig = () => ({ components: { pypiBase } }) as NemaConfig;
    const gate = deferred<unknown>();
    const calls = vi.fn(async () => {
      await gate.promise;
      throw new Error("connection reset");
    });
    const resolve = vi.fn();
    const install = vi.fn();
    const rpc = new RpcRouter();
    registerComponentHandlers(rpc, { nemaHome, env: {}, components: { runtimeRoot, lockPath, platform }, fetchJson: calls, resolve, install, getConfig });
    // A manual check for source A is in flight.
    const check = rpc.handle({ type: "rpc.request", id: "1", method: "components.check", params: {} });
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
    // The setting moves to source B before the upgrade starts, so the upgrade joins the A check:
    // B was never asked, and A failing says nothing about B.
    pypiBase = "https://b.example";
    const pending = rpc.handle({ type: "rpc.request", id: "2", method: "components.upgrade", params: { name: "graphify", confirmed: true, version: "0.9.118" } });
    await new Promise((r) => setTimeout(r, 0));
    // The upgrade joined the running check instead of asking B.
    expect(calls).toHaveBeenCalledTimes(1);
    gate.resolve(null);
    expect(await pending).toMatchObject({ ok: false, error: "the update source changed; confirm again", code: "components.offer-changed" });
    await check;
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("close prevents a deferred upgrade resolver from starting", async () => {
    seedInstalled();
    const gate = deferred<unknown>();
    const calls = vi.fn(() => gate.promise);
    const resolve = vi.fn();
    const install = vi.fn();
    const { call, close } = setup({ fetchJson: calls, resolve, install });

    // The upgrade is awaiting its update check; no job exists yet, so close() has no job to abort.
    const pending = call("components.upgrade", { name: "graphify", confirmed: true, version: "0.9.118" });
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
    await close();
    gate.resolve({ info: { version: "0.9.118" } });

    await expect(pending).rejects.toThrow(/shutting down/);
    expect(resolve).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
  });

  test("close prevents a queued revert from mutating the store", async () => {
    seedInstalled();
    const revert = vi.fn(async () => notInstalled());
    const { call, close } = setup({ fetchJson, revert });

    // The revert job is queued as a microtask; close() lands before it runs (setting `closed` and
    // aborting the job synchronously) and must neutralize it — the store is not touched afterwards.
    const pending = call("components.revert", { name: "graphify" });
    await close();
    await pending;
    expect(revert).not.toHaveBeenCalled();
  });
});
