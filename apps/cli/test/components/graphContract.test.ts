// The graph-contract self-check (#280 §6): extract a fixture, then read the produced graph through
// the same query path the hub uses. The launcher is a shell script, so these run on POSIX.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { CANCEL_KILL_GRACE_MS, GRAPH_CONTRACT_FIXTURE, GRAPH_CONTRACT_QUERY, cancelKillGrace, runGraphContract } from "../../src/components/graphContract.js";
import { defaultSelfCheck } from "../../src/components/install.js";
import { ComponentInstallError } from "../../src/components/types.js";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "nema-graph-contract-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function launcher(body: string): string {
  const file = path.join(root, `launcher-${Math.random().toString(16).slice(2)}.sh`);
  writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  chmodSync(file, 0o755);
  return file;
}

async function waitFor(file: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    try {
      readFileSync(file);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  throw new Error(`${file} never appeared`);
}

const writesGraph = `if [ "$1" = "extract" ]; then mkdir -p "$2/graphify-out"; printf '%s\\n' '{"nodes":[{"id":"nema_graph_contract_probe"}],"edges":[]}' > "$2/graphify-out/graph.json"; exit 0; fi`;

describe.skipIf(process.platform === "win32")("runGraphContract", () => {
  test("passes when extract produces a readable graph and query can read it", async () => {
    const log = path.join(root, "query.log");
    const file = launcher(
      `${writesGraph}\nif [ "$1" = "query" ]; then printf '%s|%s' "$2" "$4" > ${JSON.stringify(log)}; echo nema_graph_contract_probe; exit 0; fi\nexit 9`,
    );
    await runGraphContract(file, { home: path.join(root, "home") });
    // The hub's read path: `query <text> --graph <snapshot>/src/graphify-out/graph.json`.
    expect(readFileSync(log, "utf8")).toBe(`${GRAPH_CONTRACT_QUERY}|${path.join(root, "home", "src", "graphify-out", "graph.json")}`);
  });

  test("fails activation when extract fails", async () => {
    const file = launcher(`if [ "$1" = "extract" ]; then echo boom >&2; exit 2; fi\nexit 0`);
    await expect(runGraphContract(file, { home: path.join(root, "home") })).rejects.toMatchObject({ name: "ComponentInstallError", reason: "self-check" });
  });

  test("fails when extract leaves no graph.json", async () => {
    const file = launcher(`if [ "$1" = "extract" ]; then exit 0; fi\nexit 0`);
    await expect(runGraphContract(file, { home: path.join(root, "home") })).rejects.toBeInstanceOf(ComponentInstallError);
    await expect(runGraphContract(file, { home: path.join(root, "home2") })).rejects.toThrow(/no graph\.json/);
  });

  test("fails when the graph is not JSON", async () => {
    const file = launcher(`if [ "$1" = "extract" ]; then mkdir -p "$2/graphify-out"; printf 'not json' > "$2/graphify-out/graph.json"; exit 0; fi\nexit 0`);
    await expect(runGraphContract(file, { home: path.join(root, "home") })).rejects.toThrow(/unreadable graph\.json/);
  });

  test("fails when the hub's query path cannot read the produced graph", async () => {
    const file = launcher(`${writesGraph}\nif [ "$1" = "query" ]; then echo unreadable >&2; exit 3; fi\nexit 0`);
    await expect(runGraphContract(file, { home: path.join(root, "home") })).rejects.toThrow(/query failed/);
  });

  test("fails when query exits 0 but its answer does not identify the fixture", async () => {
    const file = launcher(`${writesGraph}\nif [ "$1" = "query" ]; then exit 0; fi\nexit 0`);
    await expect(runGraphContract(file, { home: path.join(root, "home") })).rejects.toThrow(/did not identify the fixture symbol/);
  });

  test("fails when extract writes a graph that does not mention the fixture", async () => {
    const file = launcher(
      `if [ "$1" = "extract" ]; then mkdir -p "$2/graphify-out"; printf '%s\\n' '{"nodes":[],"edges":[]}' > "$2/graphify-out/graph.json"; exit 0; fi\nif [ "$1" = "query" ]; then echo nema_graph_contract_probe; exit 0; fi\nexit 0`,
    );
    await expect(runGraphContract(file, { home: path.join(root, "home") })).rejects.toThrow(/does not contain the fixture symbol/);
  });

  test("a cancel stops a running extract at once instead of waiting for the check's timeout", async () => {
    // `exec` so the killed process is the sleeping one, as the shipped launcher execs graphify.
    const started = path.join(root, "started");
    const file = launcher(`if [ "$1" = "extract" ]; then : > ${JSON.stringify(started)}; exec sleep 30; fi\nexit 0`);
    const controller = new AbortController();
    const begin = Date.now();
    const checking = runGraphContract(file, { home: path.join(root, "home"), signal: controller.signal });
    await waitFor(started);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    // The default timeout is two minutes; a cancel must not wait for it (or for the sleep).
    expect(Date.now() - begin).toBeLessThan(10_000);
  });

  // A command that takes a moment to exit after SIGTERM. The loop of short sleeps lets the shell run
  // its trap promptly; the marker is written only just before the process exits.
  function slowToExit(step: string, started: string, exited: string): string {
    return launcher(
      `if [ "$1" = "--version" ] && [ "${step}" != "--version" ]; then echo graphify 0.9.95; exit 0; fi\n` +
        `if [ "$1" = "${step}" ]; then trap 'sleep 0.3; : > ${JSON.stringify(exited)}; exit 143' TERM; : > ${JSON.stringify(started)}; while :; do sleep 0.05; done; fi\nexit 0`,
    );
  }

  test("a cancel during extract is reported only after the killed command has exited", async () => {
    const started = path.join(root, "started");
    const exited = path.join(root, "exited");
    const file = slowToExit("extract", started, exited);
    const controller = new AbortController();
    const checking = runGraphContract(file, { home: path.join(root, "home"), signal: controller.signal });
    await waitFor(started);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(() => readFileSync(exited)).not.toThrow();
  });

  test("a cancel during --version is reported only after the killed command has exited", async () => {
    const started = path.join(root, "started");
    const exited = path.join(root, "exited");
    const file = slowToExit("--version", started, exited);
    const controller = new AbortController();
    const checking = defaultSelfCheck(file, controller.signal);
    await waitFor(started);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(() => readFileSync(exited)).not.toThrow();
  });

  // A command that ignores SIGTERM. It records its pid and working directory (written then renamed,
  // so a reader never sees the marker empty), then sleeps for about 10 s, long past the shortened
  // grace: only SIGKILL ends it before that.
  function ignoresTerm(step: string, started: string): string {
    return launcher(
      `if [ "$1" = "--version" ] && [ "${step}" != "--version" ]; then echo graphify 0.9.95; exit 0; fi\n` +
        `if [ "$1" = "${step}" ]; then trap '' TERM; echo "$$ $PWD" > ${JSON.stringify(`${started}.tmp`)}; mv ${JSON.stringify(`${started}.tmp`)} ${JSON.stringify(started)}; i=0; while [ $i -lt 200 ]; do sleep 0.05; i=$((i+1)); done; fi\nexit 0`,
    );
  }

  async function cancelIgnoringTerm(step: string, check: (file: string, signal: AbortSignal) => Promise<unknown>): Promise<void> {
    const started = path.join(root, "started");
    const file = ignoresTerm(step, started);
    const controller = new AbortController();
    const checking = check(file, controller.signal);
    await waitFor(started);
    const [pid, home] = readFileSync(started, "utf8").trim().split(" ");
    expect(pid).toMatch(/^[1-9]\d*$/);
    expect(home).toBeTruthy();
    const begin = Date.now();
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    const elapsed = Date.now() - begin;
    expect(elapsed).toBeGreaterThanOrEqual(cancelKillGrace.ms - 20);
    expect(elapsed).toBeLessThan(5_000);
    // SIGKILL ended the command before the cancel settled, and cleanup then removed its home.
    expect(() => process.kill(Number(pid), 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(existsSync(home!)).toBe(false);
  }

  describe("with a shortened kill grace", () => {
    beforeEach(() => {
      cancelKillGrace.ms = 300;
    });
    afterEach(() => {
      cancelKillGrace.ms = CANCEL_KILL_GRACE_MS;
    });

    test("a cancel during extract kills a command that ignores SIGTERM after the grace", async () => {
      await cancelIgnoringTerm("extract", (file, signal) => runGraphContract(file, { signal }));
    }, 10_000);

    test("a cancel during --version kills a command that ignores SIGTERM after the grace", async () => {
      await cancelIgnoringTerm("--version", (file, signal) => defaultSelfCheck(file, signal));
    }, 10_000);
  });

  test("an already-cancelled install does not start the graph check", async () => {
    const ran = path.join(root, "ran");
    const file = launcher(`: > ${JSON.stringify(ran)}\nexit 0`);
    const controller = new AbortController();
    controller.abort();
    await expect(runGraphContract(file, { home: path.join(root, "home"), signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(() => readFileSync(ran)).toThrow();
  });

  test("the default self-check passes the install's cancel to the graph check", async () => {
    const started = path.join(root, "started");
    const file = launcher(`if [ "$1" = "--version" ]; then echo graphify 0.9.95; exit 0; fi\nif [ "$1" = "extract" ]; then : > ${JSON.stringify(started)}; exec sleep 30; fi\nexit 0`);
    const controller = new AbortController();
    const begin = Date.now();
    const checking = defaultSelfCheck(file, controller.signal);
    await waitFor(started);
    controller.abort();
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(Date.now() - begin).toBeLessThan(10_000);
  });

  test("on Windows a cancel during extract lets the running command finish instead of killing it", async () => {
    // The Windows launcher does not take its Python child down with it, so the command must not be killed.
    const started = path.join(root, "started");
    const finished = path.join(root, "finished");
    const queried = path.join(root, "queried");
    const file = launcher(
      `if [ "$1" = "extract" ]; then : > ${JSON.stringify(started)}; sleep 1; : > ${JSON.stringify(finished)}; exit 0; fi\n` +
        `if [ "$1" = "query" ]; then : > ${JSON.stringify(queried)}; fi\nexit 0`,
    );
    const controller = new AbortController();
    const checking = runGraphContract(file, { home: path.join(root, "home"), signal: controller.signal, platform: "win32" });
    let settled = false;
    void checking.catch(() => {}).finally(() => {
      settled = true;
    });
    await waitFor(started);
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    // The command ran to its end, and the next command did not start.
    expect(() => readFileSync(finished)).not.toThrow();
    expect(() => readFileSync(queried)).toThrow();
  });

  test("on Windows the default self-check lets a running --version finish before it reports the cancel", async () => {
    const started = path.join(root, "started");
    const finished = path.join(root, "finished");
    const extracted = path.join(root, "extracted");
    const file = launcher(
      `if [ "$1" = "--version" ]; then : > ${JSON.stringify(started)}; sleep 1; : > ${JSON.stringify(finished)}; echo graphify 0.9.95; exit 0; fi\n` +
        `if [ "$1" = "extract" ]; then : > ${JSON.stringify(extracted)}; fi\nexit 0`,
    );
    const controller = new AbortController();
    const checking = defaultSelfCheck(file, controller.signal, "win32");
    let settled = false;
    void checking.catch(() => {}).finally(() => {
      settled = true;
    });
    await waitFor(started);
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    await expect(checking).rejects.toMatchObject({ name: "AbortError" });
    expect(() => readFileSync(finished)).not.toThrow();
    expect(() => readFileSync(extracted)).toThrow();
  });

  test("the fixture is a tiny Python module the code-only extractor can index", () => {
    expect(GRAPH_CONTRACT_FIXTURE).toContain("def nema_graph_contract_probe");
  });
});
