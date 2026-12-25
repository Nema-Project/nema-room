import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { openMcpLeftovers } from "../../src/extensions/mcp/leftovers.js";
import { isStopped, waitForPid } from "../processState.js";

const posix = process.platform !== "win32";
let home: string;
const pids: number[] = [];
const singles: number[] = [];
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "nema-mcp-left-")); });
afterEach(() => {
  for (const pid of pids.splice(0)) { try { process.kill(-pid, "SIGKILL"); } catch { /* gone */ } }
  for (const pid of singles.splice(0)) { try { process.kill(pid, "SIGKILL"); } catch { /* gone */ } }
  rmSync(home, { recursive: true, force: true });
});

// Not `kill(pid, 0)`: that calls a SIGKILLed server's unreaped child alive, and calls pid 0 (an
// empty pid file) alive forever. isStopped folds a zombie into "stopped" and stays conservative
// when the state cannot be read.
const alive = (pid: number) => !isStopped(pid);
async function until(check: () => boolean, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((r) => setTimeout(r, 25));
  return check();
}

/** A detached group leader with one child in its group, like a stdio server left by a crashed daemon. */
async function orphan(): Promise<{ leader: number; child: number }> {
  const file = join(home, `child-${pids.length}.pid`);
  const leader = spawn(process.execPath, ["-e", `const c=require("child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});require("fs").writeFileSync(${JSON.stringify(file)},String(c.pid));setInterval(()=>{},1000)`], { detached: true, stdio: "ignore" });
  leader.unref();
  pids.push(leader.pid!);
  return { leader: leader.pid!, child: await waitForPid(file) };
}

const recordFile = () => join(home, "run", "mcp", "search", "server.json");
const ps = (pid: number, columns: string[], env: NodeJS.ProcessEnv = process.env) =>
  execFileSync("/bin/ps", [...columns.flatMap((column) => ["-o", `${column}=`]), "-p", String(pid)], { encoding: "utf8", env }).trim();
/** A process of this test, detached (its own session) like a stdio server unless told otherwise. */
function start(bin: string, args: string[], detached = true): number {
  const child = spawn(bin, args, { detached, stdio: "ignore" });
  child.unref();
  if (detached) pids.push(child.pid!);
  else singles.push(child.pid!);
  return child.pid!;
}
/** Run `run` with `env` set for this process and the `ps` it calls. */
async function withEnv<T>(env: Record<string, string>, run: () => T | Promise<T>): Promise<T> {
  const before = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  try {
    return await run();
  } finally {
    for (const [key, value] of before) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe.skipIf(!posix)("MCP servers left running by a daemon that did not shut down", () => {
  test("sweep stops a recorded server's whole group and forgets it", async () => {
    const { leader, child } = await orphan();
    await until(() => alive(child));
    openMcpLeftovers(home).record("search", leader);
    expect(existsSync(join(home, "run", "mcp", "search", "server.json"))).toBe(true);
    const swept = await openMcpLeftovers(home).sweep();
    expect(swept).toEqual(["search"]);
    expect(await until(() => !alive(leader) && !alive(child))).toBe(true);
    expect(existsSync(join(home, "run", "mcp", "search", "server.json"))).toBe(false);
  });

  test("a recorded pid that now belongs to another process is not signalled", async () => {
    const { leader } = await orphan();
    openMcpLeftovers(home).record("search", leader);
    const file = join(home, "run", "mcp", "search", "server.json");
    const saved = JSON.parse(readFileSync(file, "utf8"));
    writeFileSync(file, JSON.stringify({ ...saved, startedAt: "Thu Jan  1 00:00:00 1970" }));
    expect(await openMcpLeftovers(home).sweep()).toEqual([]);
    expect(alive(leader)).toBe(true);
    expect(existsSync(file)).toBe(false);
  });

  test("a record for a process that is gone, or a damaged record, is just removed", async () => {
    openMcpLeftovers(home).record("gone", 2 ** 22 + 12345);
    const broken = join(home, "run", "mcp", "broken");
    mkdirSync(broken, { recursive: true });
    writeFileSync(join(broken, "server.json"), "{not json");
    expect(await openMcpLeftovers(home).sweep()).toEqual([]);
    expect(existsSync(join(home, "run", "mcp", "gone", "server.json"))).toBe(false);
    expect(existsSync(join(broken, "server.json"))).toBe(false);
  });

  test("a server whose daemon is still running is left alone, record and all", async () => {
    const { leader } = await orphan();
    const owner = (await orphan()).leader;
    openMcpLeftovers(home).record("search", leader);
    const file = join(home, "run", "mcp", "search", "server.json");
    // Written by another daemon on the same home that is still running.
    writeFileSync(file, JSON.stringify(openMcpLeftovers(home, { self: owner }).entry(leader)));
    expect(await openMcpLeftovers(home).sweep()).toEqual([]);
    expect(alive(leader)).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  test("a group whose leader exited is still stopped, so its descendants do not stay behind", async () => {
    const { leader, child } = await orphan();
    await until(() => alive(child));
    openMcpLeftovers(home).record("search", leader);
    process.kill(leader, "SIGKILL");
    expect(await until(() => !alive(leader))).toBe(true);
    expect(alive(child)).toBe(true);
    expect(await openMcpLeftovers(home).sweep()).toEqual(["search"]);
    expect(await until(() => !alive(child))).toBe(true);
    expect(existsSync(join(home, "run", "mcp", "search", "server.json"))).toBe(false);
  });

  test("when the start time cannot be read now, the record is kept and nothing is signalled", async () => {
    const { leader } = await orphan();
    openMcpLeftovers(home).record("search", leader);
    const file = join(home, "run", "mcp", "search", "server.json");
    expect(await openMcpLeftovers(home, { identity: () => null }).sweep()).toEqual([]);
    expect(alive(leader)).toBe(true);
    expect(existsSync(file)).toBe(true);
    // A later start that can read it stops the server.
    expect(await openMcpLeftovers(home).sweep()).toEqual(["search"]);
  });

  test("a child pid is read only once the writer has written it, never as an empty pid 0", async () => {
    // writeFileSync creates the file before writing the bytes, so a bare existsSync-then-read can see
    // an empty file. Number("") is 0 and kill(0, 0) targets this process's own group, which succeeds
    // forever: that is what hung test 5 on main CI. waitForPid must skip the empty read.
    const file = join(home, "empty-then-written.pid");
    writeFileSync(file, "");
    const child = spawn(process.execPath, ["-e", `require("fs").writeFileSync(${JSON.stringify(file)}, String(process.pid))`], { stdio: "ignore" });
    try {
      const pid = await waitForPid(file);
      expect(pid).toBe(child.pid);
      expect(pid).toBeGreaterThan(1);
      expect(isStopped(0)).toBe(true);
    } finally {
      child.unref();
    }
  });

  test.each([
    ["replaced itself with exec", "/bin/sh", (go: string) => ["-c", `until [ -e '${go}' ]; do sleep 0.05; done; exec sleep 60`]],
    ["set a new title", process.execPath, (go: string) => ["-e", `const t=setInterval(()=>{if(require("fs").existsSync(${JSON.stringify(go)})){process.title="renamed";clearInterval(t)}},25);setInterval(()=>{},1000)`]],
  ])("a server that %s after it was recorded is still stopped", async (_name, bin, args) => {
    const go = join(home, "go");
    const pid = start(bin, args(go));
    openMcpLeftovers(home).record("search", pid);
    const before = ps(pid, ["command"]);
    writeFileSync(go, "");
    expect(await until(() => ps(pid, ["command"]) !== before)).toBe(true);
    expect(await openMcpLeftovers(home).sweep()).toEqual(["search"]);
    expect(await until(() => !alive(pid))).toBe(true);
  });

  test("another time zone or language at the next start does not hide a server or its daemon", async () => {
    const server = start("/bin/sleep", ["60"]);
    const owner = start("/bin/sleep", ["60"]);
    await withEnv({ TZ: "Asia/Tokyo", LC_ALL: "ja_JP.UTF-8" }, () => {
      openMcpLeftovers(home, { self: owner }).record("search", server);
    });
    await withEnv({ TZ: "America/New_York", LC_ALL: "C" }, async () => {
      expect(await openMcpLeftovers(home).sweep()).toEqual([]);
      expect(existsSync(recordFile())).toBe(true);
      process.kill(-owner, "SIGKILL");
      // Reaped, not only dead: until then its pid still counts as a running daemon.
      expect(await until(() => { try { process.kill(owner, 0); return false; } catch { return true; } })).toBe(true);
      expect(await openMcpLeftovers(home).sweep()).toEqual(["search"]);
    });
    expect(await until(() => !alive(server))).toBe(true);
  });

  describe.skipIf(process.platform !== "darwin")("macOS", () => {
    const old = (pid: number, env?: NodeJS.ProcessEnv) => `ps:${ps(pid, ["lstart", "command"], env)}`;
    const write = (pid: number, startedAt: string, owner: unknown = null) => {
      mkdirSync(join(home, "run", "mcp", "search"), { recursive: true });
      writeFileSync(recordFile(), JSON.stringify({ pid, startedAt, owner }));
    };

    test("an old record stops its server, also under a new command line, but no other process", async () => {
      const pid = start("/bin/sleep", ["60"]);
      for (const other of [old(pid).replace(/ \d{4} /, " 1999 "), old(pid, { TZ: "UTC-5:07", LC_ALL: "C" })]) {
        expect(other).not.toBe(old(pid));
        write(pid, other);
        expect(await openMcpLeftovers(home).sweep()).toEqual([]);
        expect(alive(pid)).toBe(true);
      }
      write(pid, old(pid).replace("/bin/sleep", "/bin/sh wrapper"));
      expect(await openMcpLeftovers(home).sweep()).toEqual(["search"]);
      expect(await until(() => !alive(pid))).toBe(true);
    });

    test("a running daemon of an older version keeps its server, whatever its old record says", async () => {
      const pid = start("/bin/sleep", ["60"]);
      const owner = start("/bin/sleep", ["60"]);
      write(pid, old(pid), { pid: owner, startedAt: old(owner, { TZ: "UTC-5:07", LC_ALL: "C" }) });
      expect(await openMcpLeftovers(home).sweep()).toEqual([]);
      expect(alive(pid)).toBe(true);
      expect(existsSync(recordFile())).toBe(true);
    });

    test("a reused pid with another start time is not the server", async () => {
      const pid = start("/bin/sleep", ["60"]);
      const now = openMcpLeftovers(home).entry(pid).startedAt!;
      write(pid, now.replace(/\d{4}$/, "1999"));
      expect(readFileSync(recordFile(), "utf8")).not.toContain(now);
      expect(await openMcpLeftovers(home).sweep()).toEqual([]);
      expect(alive(pid)).toBe(true);
    });

    test("a process with the same start time that leads no session is not the server", async () => {
      const pid = start("/bin/sleep", ["60"], false);
      openMcpLeftovers(home).record("search", pid);
      expect(await openMcpLeftovers(home).sweep()).toEqual([]);
      expect(alive(pid)).toBe(true);
    });
  });

  test("clear removes only the record of that pid", () => {
    const left = openMcpLeftovers(home);
    left.record("search", 4242);
    left.clear("search", 4343);
    expect(existsSync(join(home, "run", "mcp", "search", "server.json"))).toBe(true);
    left.clear("search", 4242);
    expect(existsSync(join(home, "run", "mcp", "search", "server.json"))).toBe(false);
  });
});
