import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { unexpectedEnvKeys } from "../windowsEnv.js";
import { commitWithSymlink } from "./gitSymlink.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { lockHash } from "../../src/components/lock.js";
import type { ComponentEnv } from "../../src/components/store.js";
import { changedFiles } from "../../src/repos/git.js";
import { EXTRACT_TIMEOUT_MS, GraphifyUnavailableError, buildIndex, graphifyInstallStatus, packagedGraphifyBin, queryIndex, resolveGraphify, updateIndex, type GraphifyOpts } from "../../src/repos/graphify.js";
import { fakeComponent, writeLock } from "../components/fixtures.js";
import type { OwnedHelperProcess, OwnedHelperScope } from "@nema/shared/ownedHelper";

let root: string;
let savedHome: string | undefined;
let savedLang: string | undefined;
let fake: GraphifyOpts;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "nema-graphify-"));
  savedHome = process.env.HOME;
  savedLang = process.env.LANG;
  fake = { bin: join(root, "missing-graphify") };
  mkdirSync(join(root, "home"));
  process.env.HOME = join(root, "home");
  process.env.LANG = "C.UTF-8";
});

afterEach(() => {
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  if (savedLang === undefined) delete process.env.LANG;
  else process.env.LANG = savedLang;
  rmSync(root, { recursive: true, force: true });
});

function writeBin(name: string, body: string): string {
  const file = join(root, name);
  writeFileSync(file, body, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

function parseEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readFileSync(file).toString("utf8").split("\0")) {
    if (!entry) continue;
    const eq = entry.indexOf("=");
    if (eq < 0) continue;
    out[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return out;
}

function git(cwd: string, args: string[]): string {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: process.env.LANG ?? "C",
        GIT_AUTHOR_NAME: "Test",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.com",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
        GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.autocrlf", GIT_CONFIG_VALUE_0: "false",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
  } catch (e) {
    const stderr = e && typeof e === "object" && "stderr" in e ? String((e as { stderr?: unknown }).stderr ?? "") : "";
    throw new Error(`git ${args.join(" ")} failed\n${stderr}`, { cause: e });
  }
}

test("graphify runs with only PATH, LANG, HOME=<root>/home, GRAPHIFY_BACKEND=none, GRAPHIFY_QUERY_LOG_DISABLE=1", async () => {
  const snapshot = join(root, "snap");
  const record = join(root, "record");
  mkdirSync(snapshot);
  mkdirSync(record);
  fake.bin = writeBin(
    "graphify.cjs",
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(join(record, "cwd"))}, process.cwd());
fs.writeFileSync(${JSON.stringify(join(record, "argv"))}, process.argv.slice(2).join("\\n") + "\\n");
const env = Object.entries(process.env).map(([key, value]) => key + "=" + value).join("\\0") + "\\0";
fs.writeFileSync(${JSON.stringify(join(record, "env"))}, env);
fs.mkdirSync("graphify-out", { recursive: true });
fs.writeFileSync("graphify-out/graph.json", "{}");
`,
  );

  await buildIndex(snapshot, fake);

  const src = join(snapshot, "src");
  expect(readFileSync(join(record, "argv"), "utf8")).toBe(`extract\n${src}\n--code-only\n`);
  const env = parseEnv(join(record, "env"));
  const passed = ["GRAPHIFY_BACKEND", "GRAPHIFY_QUERY_LOG_DISABLE", "HOME", "LANG", "PATH"];
  // macOS injects __CF_USER_TEXT_ENCODING after exec, and Windows adds runtime/profile variables. Neither is passed by us.
  const leaked = unexpectedEnvKeys(Object.keys(env), passed).filter((key) => key !== "__CF_USER_TEXT_ENCODING");
  expect(leaked).toEqual([]);
  expect(env.PATH).toBe(process.env.PATH);
  expect(env.LANG).toBe("C.UTF-8");
  expect(env.HOME).toBe(join(snapshot, "home"));
  expect(env.GRAPHIFY_BACKEND).toBe("none");
  expect(env.GRAPHIFY_QUERY_LOG_DISABLE).toBe("1");
  expect(env.HOME).not.toBe(process.env.HOME);
  expect(env).not.toHaveProperty("NEMA_GRAPHIFY_BIN");
});

test("a full extract is allowed minutes, under the five-minute index RPC", () => {
  expect(EXTRACT_TIMEOUT_MS).toBeGreaterThan(60_000);
  expect(EXTRACT_TIMEOUT_MS).toBeLessThan(300_000);
});

test("a graphify timeout settles only after its child has exited", async () => {
  const snapshot = join(root, "timeout-snapshot");
  const pidFile = join(root, "timeout-child-pid");
  mkdirSync(snapshot);
  fake = { bin: writeBin("graphify-timeout.cjs", `
const fs = require("node:fs");
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`), timeoutMs: 500 };
  await expect(buildIndex(snapshot, fake)).rejects.toMatchObject({ message: "graphify 已中断", graphifyError: { code: "graphify-interrupted" } });
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(() => process.kill(pid, 0)).toThrow();
});

test("queryIndex maps exit 3 to 名称不唯一 and exit 4 to 没有匹配", async () => {
  const snapshot = join(root, "snap");
  const record = join(root, "record");
  mkdirSync(join(snapshot, "src"), { recursive: true });
  mkdirSync(record);
  fake.bin = writeBin(
    "graphify-exit",
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(record + "/cwd")}, process.cwd() + "\\n");
fs.writeFileSync(${JSON.stringify(record + "/argv")}, args.join("\\n") + "\\n");
process.exit(Number(args[1]));
`,
  );

  const graph = join(snapshot, "src", "graphify-out", "graph.json");
  await expect(queryIndex(snapshot, "query", ["3"], fake)).rejects.toThrow("名称不唯一");
  expect(readFileSync(join(record, "argv"), "utf8")).toBe(`query\n3\n--graph\n${graph}\n`);
  expect(realpathSync(readFileSync(join(record, "cwd"), "utf8").trim())).toBe(realpathSync(snapshot));

  await expect(queryIndex(snapshot, "explain", ["4"], fake)).rejects.toThrow(/^没有匹配$/);
  expect(readFileSync(join(record, "argv"), "utf8")).toBe(`explain\n4\n--graph\n${graph}\n`);

  await expect(queryIndex(snapshot, "path", ["0", "from", "to"], fake)).resolves.toBe("");
  expect(readFileSync(join(record, "argv"), "utf8")).toBe(`path\n0\nfrom\nto\n--graph\n${graph}\n`);
});

test("queryIndex rejects a value that starts with - before spawning graphify", async () => {
  const snapshot = join(root, "snap");
  const record = join(root, "record");
  mkdirSync(join(snapshot, "src"), { recursive: true });
  mkdirSync(record);
  fake.bin = writeBin(
    "graphify-argv",
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(record + "/argv")}, args.join("\\n") + "\\n");
`,
  );

  await expect(queryIndex(snapshot, "path", ["Widget", "--output=/tmp/x"], fake)).rejects.toThrow("参数不能以 - 开头：--output=/tmp/x");
  expect(lstatSync(join(record, "argv"), { throwIfNoEntry: false })).toBeUndefined();

  await expect(queryIndex(snapshot, "query", ["a-b"], fake)).resolves.toBe("");
  expect(readFileSync(join(record, "argv"), "utf8")).toBe(`query\na-b\n--graph\n${join(snapshot, "src", "graphify-out", "graph.json")}\n`);
});

test("queryIndex caps output at 64 KB", async () => {
  const snapshot = join(root, "snap");
  mkdirSync(join(snapshot, "src"), { recursive: true });
  fake.bin = writeBin(
    "graphify-long",
    `#!/usr/bin/env node
process.stdout.write("x".repeat(70000));
`,
  );
  const text = await queryIndex(snapshot, "query", ["long"], fake);
  expect(text).toBe("x".repeat(65_536));
  expect(Buffer.byteLength(text)).toBe(65_536);
});

test("a missing graphify binary is reported as a not-installed component with the install command", async () => {
  const snapshot = join(root, "snap");
  mkdirSync(snapshot);
  fake.bin = join(snapshot, "missing-graphify");
  const error = await buildIndex(snapshot, fake).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(GraphifyUnavailableError);
  expect(error).toMatchObject({ code: "graphify-unavailable", state: "not-installed", status: null });
  expect((error as Error).message).toContain("nema components install graphify");
});

/** Runs `body` with NEMA_GRAPHIFY_BIN and NEMA_PAYLOAD_ROOT cleared (or set), restoring them afterwards. */
async function withGraphifyEnv<T>(values: { bin?: string; payload?: string; path?: string }, body: () => Promise<T>): Promise<T> {
  const saved = { PATH: process.env.PATH, NEMA_GRAPHIFY_BIN: process.env.NEMA_GRAPHIFY_BIN, NEMA_PAYLOAD_ROOT: process.env.NEMA_PAYLOAD_ROOT };
  if (values.bin === undefined) delete process.env.NEMA_GRAPHIFY_BIN;
  else process.env.NEMA_GRAPHIFY_BIN = values.bin;
  process.env.NEMA_PAYLOAD_ROOT = values.payload ?? join(root, "empty-payload");
  if (values.path !== undefined) process.env.PATH = values.path;
  try {
    return await body();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("with nothing installed graphify is not run from PATH", async () => {
  const marker = join(root, "path-ran");
  const dir = join(root, "path-bin");
  mkdirSync(dir);
  writeFileSync(join(dir, "graphify"), `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran\\n");\nprocess.stdout.write("from-path\\n");\n`, { mode: 0o755 });
  chmodSync(join(dir, "graphify"), 0o755);
  const snapshot = join(root, "snap-path");
  mkdirSync(snapshot);
  const store = emptyStore();
  await withGraphifyEnv({ path: `${dir}${delimiter}${process.env.PATH ?? ""}` }, async () => {
    await expect(buildIndex(snapshot, { components: store })).rejects.toMatchObject({ code: "graphify-unavailable", state: "not-installed" });
  });
  expect(existsSync(marker)).toBe(false);
});

test("managed graphify install status treats a missing binary as not installed", async () => {
  const missingScope: OwnedHelperScope = {
    spawn: async () => { throw Object.assign(new Error("missing helper"), { code: "ENOENT" }); },
    stopAccepting() {},
    async drain() {},
  };

  await expect(graphifyInstallStatus({ bin: join(root, "missing-graphify"), ownedHelpers: missingScope })).resolves.toMatchObject({
    installed: false,
    state: "not-installed",
    detail: expect.stringContaining("nema components install graphify"),
  });
});

const machine = () => ({ platform: process.platform, arch: process.arch, musl: false });

/** A component store whose lock has no installed version. */
function emptyStore(variant = "empty"): ComponentEnv {
  const component = fakeComponent("/dev/null", variant);
  return { runtimeRoot: join(root, "runtime"), lockPath: writeLock(join(root, `lock-${variant}.json`), component), platform: machine() };
}

/** A component store with `variant` active and a fake launcher that prints its name; `lockVariant` picks the lock the program ships. */
function storeWith(variant: string, lockVariant = variant): { components: ComponentEnv; launcher: string } {
  const installed = fakeComponent("/dev/null", variant);
  const hash = lockHash(installed.target);
  const dir = join(root, "runtime", "graphify", hash);
  mkdirSync(dir, { recursive: true });
  const launcher = join(dir, process.platform === "win32" ? "graphify.exe" : "graphify");
  writeFileSync(launcher, `#!/usr/bin/env node\nconsole.log("graphify component ${variant}");\n`, { mode: 0o755 });
  chmodSync(launcher, 0o755);
  writeFileSync(join(root, "runtime", "graphify", "current.json"), JSON.stringify({ active: hash, previous: null }));
  const shipped = fakeComponent("/dev/null", lockVariant);
  return { components: { runtimeRoot: join(root, "runtime"), lockPath: writeLock(join(root, `lock-${lockVariant}.json`), shipped), platform: machine() }, launcher };
}

function payloadWithGraphify(): string {
  const payload = join(root, "old-payload");
  const bin = join(payload, "tools", "graphify", process.platform === "win32" ? "graphify.exe" : "graphify");
  mkdirSync(join(payload, "tools", "graphify"), { recursive: true });
  writeFileSync(bin, "#!/usr/bin/env node\nconsole.log(\"graphify payload\");\n", { mode: 0o755 });
  chmodSync(bin, 0o755);
  return payload;
}

describe("graphify resolution order", () => {
  test("NEMA_GRAPHIFY_BIN wins over an installed component", () => {
    const { components } = storeWith("a");
    expect(resolveGraphify({ NEMA_GRAPHIFY_BIN: "/explicit/graphify" }, { components })).toEqual({ found: true, bin: "/explicit/graphify", source: "env" });
  });

  test("the component store wins over a payload that still carries tools/graphify", () => {
    const { components, launcher } = storeWith("a");
    expect(resolveGraphify({}, { components, payloadRoot: payloadWithGraphify() })).toEqual({ found: true, bin: launcher, source: "component" });
  });

  test("a component installed for another lock is never returned", () => {
    const { components, launcher } = storeWith("old", "new");
    const resolved = resolveGraphify({}, { components, payloadRoot: join(root, "new-payload-without-graphify") });
    expect(resolved).toMatchObject({ found: false, state: "lock-mismatch" });
    expect(JSON.stringify(resolved)).not.toContain(launcher);
    expect(packagedGraphifyBin({}, { components, payloadRoot: join(root, "new-payload-without-graphify") })).toBeNull();
  });

  test("an older payload's tools/graphify is the fallback when no component is installed", () => {
    const payload = payloadWithGraphify();
    expect(resolveGraphify({}, { components: emptyStore(), payloadRoot: payload })).toMatchObject({ found: true, source: "payload", bin: join(payload, "tools", "graphify", process.platform === "win32" ? "graphify.exe" : "graphify") });
  });

  test("with nothing installed the result is not installed, not a payload path", () => {
    const resolved = resolveGraphify({ NEMA_PAYLOAD_ROOT: join(root, "new-payload") }, { components: emptyStore() });
    expect(resolved).toMatchObject({ found: false, state: "not-installed", status: { state: "not-installed" } });
    expect(packagedGraphifyBin({ NEMA_PAYLOAD_ROOT: join(root, "new-payload") }, { components: emptyStore() })).toBeNull();
  });

  test("a desktop payload without tools/graphify resolves the component store", () => {
    const { components, launcher } = storeWith("a");
    expect(packagedGraphifyBin({}, { components, payloadRoot: join(root, "slim-payload") })).toBe(launcher);
  });

  test("an unreadable shipped lock is a lock error, not 'not installed'", async () => {
    const badLock = join(root, "lock-broken.json");
    writeFileSync(badLock, "{ not json");
    const components: ComponentEnv = { runtimeRoot: join(root, "runtime"), lockPath: badLock, platform: machine() };
    const resolved = resolveGraphify({}, { components, payloadRoot: join(root, "no-payload") });
    expect(resolved.found).toBe(false);
    if (!resolved.found) {
      expect(resolved.state).toBe("failed");
      expect(resolved.status?.state).toBe("failed");
      if (resolved.status?.state === "failed") expect(resolved.status.reason).toBe("lock-unreadable");
    }
    // Isolate from a developer machine's NEMA_GRAPHIFY_BIN override, which would resolve
    // before the malformed lock is ever read.
    const status = await withGraphifyEnv({}, async () => graphifyInstallStatus({ components }));
    expect(status.installed).toBe(false);
    expect(status.state).toBe("failed");
    expect(status.reason).toBe("lock-unreadable");
    expect(status.detail).toContain("component lock is unreadable");
    expect(status.detail).not.toContain("Install it from Settings");
  });
});

describe("graphify install status", () => {
  test("not installed, installed for another lock, and installed are three different answers", async () => {
    await withGraphifyEnv({}, async () => {
      const missing = await graphifyInstallStatus({ components: emptyStore() });
      expect(missing).toMatchObject({ installed: false, state: "not-installed", detail: expect.stringContaining("nema components install graphify") });

      const mismatch = await graphifyInstallStatus({ components: storeWith("old", "new").components });
      expect(mismatch).toMatchObject({ installed: false, state: "lock-mismatch", detail: expect.stringContaining("disabled") });
      expect(mismatch.detail).not.toBe(missing.detail);
    });
  });

  test.skipIf(process.platform === "win32")("an installed component reports its version and source", async () => {
    await withGraphifyEnv({}, async () => {
      expect(await graphifyInstallStatus({ components: storeWith("a").components })).toEqual({ installed: true, state: "installed", detail: "graphify component a", source: "component" });
    });
  });

  test("a failed last attempt is reported with its reason", async () => {
    const components = emptyStore("failing");
    const hash = lockHash(fakeComponent("/dev/null", "failing").target);
    mkdirSync(join(root, "runtime", "graphify"), { recursive: true });
    writeFileSync(join(root, "runtime", "graphify", "last-failure.json"), JSON.stringify({ lockHash: hash, reason: "proxy", detail: "Proxy p:3128 refused", at: "2026-11-18T00:00:00.000Z" }));
    await withGraphifyEnv({}, async () => {
      expect(await graphifyInstallStatus({ components })).toMatchObject({ installed: false, state: "failed", reason: "proxy", detail: expect.stringContaining("Proxy error") });
    });
  });
});

test("updateIndex writes changed files, deletes removed ones and runs graphify update", async () => {
  const repo = join(root, "repo");
  const snapshot = join(root, "snap");
  const record = join(root, "record");
  mkdirSync(repo);
  mkdirSync(join(snapshot, "src", "sub"), { recursive: true });
  mkdirSync(record);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "keep.txt"), "new\n");
  mkdirSync(join(repo, "sub"));
  writeFileSync(join(repo, "sub", "nested.txt"), "nested\n");
  writeFileSync(join(repo, "added.txt"), "added\n");
  const secret = join(root, "secret.txt");
  writeFileSync(secret, "secret\n");
  commitWithSymlink(git, repo, "escape", secret, "files");

  writeFileSync(join(snapshot, "src", "keep.txt"), "old\n");
  writeFileSync(join(snapshot, "src", "gone.txt"), "bye\n");
  const outside = join(root, "outside.txt");
  fake.bin = writeBin(
    "graphify-update",
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(record + "/cwd")}, process.cwd() + "\\n");
fs.writeFileSync(${JSON.stringify(record + "/argv")}, args.join("\\n") + "\\n");
fs.mkdirSync("graphify-out", { recursive: true });
fs.writeFileSync("graphify-out/graph.json", "{}");
`,
  );

  await expect(updateIndex(snapshot, [{ status: "A", path: "../outside.txt" }], repo, "HEAD", fake)).rejects.toThrow("路径必须是仓库内的相对路径");
  expect(lstatSync(outside, { throwIfNoEntry: false })).toBeUndefined();

  await updateIndex(
    snapshot,
    [
      { status: "M", path: "keep.txt" },
      { status: "D", path: "gone.txt" },
      { status: "A", path: "sub/nested.txt" },
      { status: "A", path: "added.txt" },
      { status: "A", path: "escape" },
    ],
    repo,
    "HEAD",
    fake,
  );

  expect(readFileSync(join(snapshot, "src", "keep.txt"), "utf8")).toBe("new\n");
  expect(readFileSync(join(snapshot, "src", "sub", "nested.txt"), "utf8")).toBe("nested\n");
  expect(readFileSync(join(snapshot, "src", "added.txt"), "utf8")).toBe("added\n");
  expect(lstatSync(join(snapshot, "src", "gone.txt"), { throwIfNoEntry: false })).toBeUndefined();
  expect(lstatSync(join(snapshot, "src", "escape"), { throwIfNoEntry: false })).toBeUndefined();
  expect(readFileSync(secret, "utf8")).toBe("secret\n");
  expect(readFileSync(join(record, "argv"), "utf8")).toBe(`update\n${join(snapshot, "src")}\n--code-only\n`);
  expect(realpathSync(readFileSync(join(record, "cwd"), "utf8").trim())).toBe(realpathSync(snapshot));
});

test("managed incremental update fetches blob data through its owned helper scope", async () => {
  const repo = join(root, "managed-repo");
  const snapshot = join(root, "managed-snapshot");
  const calls: Array<{ command: string; args: string[] }> = [];
  const children: OwnedHelperProcess[] = [];
  const scope: OwnedHelperScope = {
    async spawn(command, args, options = {}) {
      calls.push({ command, args });
      const child: ChildProcess = spawn(command, args, { ...options, windowsHide: true });
      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once("close", (code, signal) => resolve({ code, signal })));
      const owned: OwnedHelperProcess = {
        stdin: child.stdin,
        stdout: child.stdout,
        stderr: child.stderr,
        kill: (signal) => child.kill(signal),
        exited,
        closed,
      };
      children.push(owned);
      return owned;
    },
    stopAccepting() {},
    async drain() { await Promise.all(children.map((child) => child.closed)); },
  };
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  git(repo, ["config", "user.email", "test@example.com"]);
  git(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "picked.txt"), "from committed blob\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "blob"]);
  const bin = writeBin("graphify-managed", "#!/usr/bin/env node\n");

  await updateIndex(snapshot, [{ status: "A", path: "picked.txt" }], repo, "HEAD", { ...fake, bin, ownedHelpers: scope });

  expect(readFileSync(join(snapshot, "src", "picked.txt"), "utf8")).toBe("from committed blob\n");
  expect(calls.some(({ args }) => args.includes("ls-tree"))).toBe(true);
  expect(calls.some(({ args }) => args.includes("cat-file"))).toBe(true);
  // Where graphify is a Node script (Windows) it is launched as `node <bin>`; elsewhere it is the command itself.
  expect(calls.some(({ command, args }) => command === bin || args.includes(bin))).toBe(true);
  await scope.drain();
});

test("a rename from changedFiles removes the old snapshot file and writes the new one", async () => {
  const repo = join(root, "repo");
  const snapshot = join(root, "snap");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, "old-name.txt"), "same\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "base"]);
  const parent = git(repo, ["rev-parse", "HEAD"]).trim();
  git(repo, ["mv", "old-name.txt", "new-name.txt"]);
  git(repo, ["commit", "-m", "rename"]);
  const child = git(repo, ["rev-parse", "HEAD"]).trim();
  mkdirSync(join(snapshot, "src"), { recursive: true });
  writeFileSync(join(snapshot, "src", "old-name.txt"), "same\n");
  fake.bin = writeBin("graphify-noop", "#!/usr/bin/env node\n");

  await updateIndex(snapshot, await changedFiles(repo, parent, child, "main"), repo, child, fake);

  expect(lstatSync(join(snapshot, "src", "old-name.txt"), { throwIfNoEntry: false })).toBeUndefined();
  expect(readFileSync(join(snapshot, "src", "new-name.txt"), "utf8")).toBe("same\n");
});

test("graphify update is called with --code-only", async () => {
  const repo = join(root, "repo");
  const snapshot = join(root, "snap");
  const argv = join(root, "argv");
  mkdirSync(repo);
  git(repo, ["init", "-b", "main"]);
  writeFileSync(join(repo, "a.txt"), "a\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-m", "a"]);
  const bin = writeBin("graphify-argv", `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argv)}, args.join("\\n") + "\\n");
`);

  await updateIndex(snapshot, [{ status: "A", path: "a.txt" }], repo, "HEAD", { bin });

  expect(readFileSync(argv, "utf8")).toBe(`update\n${join(snapshot, "src")}\n--code-only\n`);
});
