import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { runGraphContract } from "../src/components/graphContract.js";
import { defaultSelfCheck } from "../src/components/install.js";
import { browserCommand, commandSpec } from "../src/platform.js";
import { hookCommand, installReport, reportHookInstalled, uninstallReport } from "../src/report/install.js";

const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

test("browser URLs remain one literal argument on every OS", () => {
  const url = "https://example.test/login?state=a&nonce=b%20c";
  expect(browserCommand(url, "win32")).toEqual({ bin: "rundll32.exe", args: ["url.dll,FileProtocolHandler", url] });
  expect(browserCommand(url, "darwin")).toEqual({ bin: "open", args: [url] });
  expect(browserCommand(url, "linux")).toEqual({ bin: "xdg-open", args: [url] });
});

test.runIf(process.platform === "win32")("npm command shims launch JS directly, preserving shell metacharacters", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nema shim space-")); roots.push(dir);
  mkdirSync(path.join(dir, "node_modules", "fake"), { recursive: true });
  const entry = path.join(dir, "node_modules", "fake", "cli.js");
  writeFileSync(entry, "console.log(JSON.stringify(process.argv.slice(2)))");
  writeFileSync(path.join(dir, "fake.cmd"), '@echo off\r\n"%dp0%\\node.exe" "%dp0%\\node_modules\\fake\\cli.js" %*\r\n');
  const args = ['a & echo UNEXPECTED', 'x%PATH%', 'space " quote', '日本語'];
  const command = commandSpec("fake", args, { Path: dir });
  expect(command.bin).toBe(process.execPath);
  expect(command.args[0]).toBe(entry);
  const result = spawnSync(command.bin, command.args, { encoding: "utf8" });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(args);
});

test.runIf(process.platform === "win32")("npm command shims for a native executable resolve to the binary", () => {
  // Mirrors the real npm layout: the shim lives in the bin dir and reaches the package via `..\node_modules\...`.
  const root = mkdtempSync(path.join(tmpdir(), "nema native shim-")); roots.push(root);
  const binDir = path.join(root, "bin");
  mkdirSync(path.join(root, "node_modules", "@opencode", "cli", "bin"), { recursive: true });
  mkdirSync(binDir, { recursive: true });
  const exe = path.join(root, "node_modules", "@opencode", "cli", "bin", "opencode.exe");
  writeFileSync(exe, "fake exe");
  // Verbatim cmd-shim 6 output for an .exe bin target (npm i -g @opencode/cli on Windows).
  writeFileSync(path.join(binDir, "opencode.cmd"), '@echo off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\..\\node_modules\\@opencode\\cli\\bin\\opencode.exe"   %*\r\n');
  const command = commandSpec("opencode", ["--version"], { Path: binDir }, "win32");
  expect(command).toEqual({ bin: exe, args: ["--version"] });
});

test.runIf(process.platform === "win32")("PATH-resolved extensionless Node launchers run directly, preserving literal arguments", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nema path launcher space-")); roots.push(dir);
  const launcher = path.join(dir, "fake-launcher");
  writeFileSync(launcher, `#!/usr/bin/env node\nconsole.log(JSON.stringify(process.argv.slice(2)))\n`);
  const args = ['a & echo UNEXPECTED', 'x%PATH%', 'space " quote', '日本語'];
  const command = commandSpec("fake-launcher", args, { Path: dir });
  expect(command.bin).toBe(process.execPath);
  expect(command.args[0]).toBe(launcher);
  const result = spawnSync(command.bin, command.args, { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(args);
});

test("Windows hook arguments are encoded as literal PowerShell strings", () => {
  const command = hookCommand("C:\\Program Files\\node.exe", "C:\\O'Brien & 100%\\nema\\index.js", "codex", "win32");
  const script = Buffer.from(command.split(" ").at(-1)!, "base64").toString("utf16le");
  expect(script).toBe("& 'C:\\Program Files\\node.exe' 'C:\\O''Brien & 100%\\nema\\index.js' report hook --agent codex; exit $LASTEXITCODE");
});

test("installing and removing native hooks preserves other hooks", () => {
  const home = mkdtempSync(path.join(tmpdir(), "nema hook lifecycle-")); roots.push(home);
  const settings = path.join(home, ".claude", "settings.json");
  mkdirSync(path.dirname(settings), { recursive: true });
  const original = { hooks: { Stop: [{ hooks: [{ type: "command", command: "existing-user-hook" }] }] }, other: "preserve" };
  writeFileSync(settings, JSON.stringify(original));
  const out = { log: () => {}, error: (message: string) => { throw new Error(message); } };
  const options = { home, nemaHome: path.join(home, ".nema"), agent: "claude" as const, out, nodeBin: process.execPath, cliEntry: path.join(home, "index.js") };
  expect(installReport(options)).toBe(0);
  expect(reportHookInstalled("claude", home)).toBe(true);
  expect(installReport(options)).toBe(0);
  expect(uninstallReport(options)).toBe(0);
  expect(reportHookInstalled("claude", home)).toBe(false);
  expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(original);
});

test.runIf(process.platform === "win32")("Windows hook executes from a path with spaces, quotes, ampersands and percent signs", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nema O'Brien & 100%-日本語-")); roots.push(dir);
  const entry = path.join(dir, "hook.js"); const output = path.join(dir, "args.json");
  writeFileSync(entry, `require('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2)))`);
  const command = hookCommand(process.execPath, entry, "codex", "win32");
  const encoded = command.split(" ").at(-1)!;
  const result = spawnSync("powershell.exe", ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], { encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(output, "utf8"))).toEqual(["report", "hook", "--agent", "codex"]);
});

// Native only: a simulated platform cannot show what Windows does with the launcher's process tree (#378).
describe.runIf(process.platform === "win32")("the Windows Graphify launcher", () => {
  let dir: string;
  let launcher: string;
  let log: string;

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "nema-launcher-"));
    launcher = path.join(dir, "graphify.exe");
    const python = path.join(dir, "python", "python.exe");
    log = `${python}.log`;
    mkdirSync(path.dirname(python));
    // The release build's own function and flags, so this also proves the source compiles with them.
    const build = await import(new URL("../../../scripts/desktop/fetch-graphify.mjs", import.meta.url).href);
    await build.buildGraphifyLauncher({ sourceRoot: fileURLToPath(new URL("../../..", import.meta.url)), output: launcher });
    execFileSync(process.env.NEMA_WINDOWS_NATIVE_CC ?? "clang", ["-municode", "-D_CRT_SECURE_NO_WARNINGS", fileURLToPath(new URL("./fixtures/fake-python.c", import.meta.url)), "-o", python], { stdio: "inherit" });
  }, 120_000);
  beforeEach(() => rmSync(log, { force: true }));
  afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  async function until<T>(what: string, probe: () => T | undefined | false): Promise<T> {
    for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 20))) {
      const value = probe();
      if (value) return value;
    }
    throw new Error(`timed out waiting for ${what}`);
  }
  const running = (pid: number): boolean => {
    try { return process.kill(pid, 0); } catch { return false; }
  };
  /** The fake Python, the child it started, and the directory both run in. */
  async function started(): Promise<{ pids: number[]; cwd: string }> {
    const [python, child, cwd] = (await until("the fake Python", () => existsSync(log) && readFileSync(log, "utf8"))).split("|");
    const pids = [Number(python), Number(child)];
    expect(pids.map(running)).toEqual([true, true]);
    expect(existsSync(cwd!)).toBe(true);
    return { pids, cwd: cwd! };
  }
  const gone = (pids: number[]) => until("the fake Python tree to end", () => !pids.some(running));

  test("passes arguments, output and the exit code through", () => {
    const values = ["two words", 'quote"inside', "trailing\\", 'slashes\\\\"quote', "", "x%PATH%", "日本語"];
    const result = spawnSync(launcher, ["echo", ...values], { encoding: "utf8" });
    expect(result.stdout.split(/\r?\n/).slice(0, -1), result.stderr).toEqual(["-m", "graphify", "echo", ...values]);
    expect(result.status).toBe(301);
    expect(statSync(launcher).size).toBeLessThan(1024 * 1024);
  });

  test.each([
    ["--version", (signal: AbortSignal) => defaultSelfCheck(launcher, signal)],
    ["extract", (signal: AbortSignal) => runGraphContract(launcher, { signal })],
  ])("a cancel during %s ends the whole tree and removes the check's directory", async (_step, check) => {
    const controller = new AbortController();
    const outcome = check(controller.signal).then(() => "passed", (error: Error) => error.name);
    const { pids, cwd } = await started();
    const begin = Date.now();
    controller.abort();
    expect(await outcome).toBe("AbortError");
    expect(Date.now() - begin).toBeLessThan(10_000);
    expect(existsSync(cwd)).toBe(false);
    await gone(pids);
  }, 40_000);

  test("a timeout ends the whole tree and removes the check's directory, also under a non-ASCII path", async () => {
    // The check makes its directory in os.tmpdir(), which reads TEMP.
    const temp = path.join(dir, "temp 日本語");
    mkdirSync(temp);
    vi.stubEnv("TEMP", temp);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const outcome = runGraphContract(launcher, { timeoutMs: 3_000 }).then(() => null, (error: unknown) => error);
    const { pids, cwd } = await started();
    expect(cwd).toContain("日本語");
    expect(await outcome).toMatchObject({ name: "ComponentInstallError", reason: "self-check" });
    expect(existsSync(cwd)).toBe(false);
    await gone(pids);
  }, 40_000);

  test("killing the launcher from outside ends the whole tree", async () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "nema-launcher-cwd-")); roots.push(cwd);
    const child = spawn(launcher, ["--version"], { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const closed = once(child, "close");
    const { pids } = await started();
    process.kill(child.pid!, "SIGKILL");
    // `close` needs every inherited copy of the output pipes to be shut, so the tree let go of them.
    await closed;
    await gone(pids);
    rmSync(cwd, { recursive: true });
  }, 40_000);
});
