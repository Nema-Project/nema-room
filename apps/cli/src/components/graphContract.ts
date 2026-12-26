// The graph-contract self-check (#280 §6). `--version` proves the tree starts; it does not prove the
// bundled tree can still produce a graph the hub can read. This runs the same two commands the hub's
// graph path uses — `extract --code-only` and a `query` against the produced graph — on a tiny fixture
// shipped in this file, before activation. A tree that installs but cannot produce a readable graph
// fails activation like any other self-check failure.
import { type ChildProcess, execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { windowsRuntimeEnv } from "../platform.js";
import { ComponentInstallError } from "./types.js";

/**
 * The fixture graphify indexes. Kept in code so it travels with the compiled CLI (a tsc build would
 * not copy a data file); the content is intentionally tiny and language-neutral to graphify's
 * code-only extractor.
 */
export const GRAPH_CONTRACT_FIXTURE = `def nema_graph_contract_probe():\n    return 1\n`;

export const GRAPH_CONTRACT_QUERY = "nema_graph_contract_probe";

export const GRAPH_CONTRACT_TIMEOUT_MS = 120_000;

export type GraphContractOptions = {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Test seam: the directory graphify runs in (the fixture is written under it). */
  home?: string;
  /**
   * The install's cancel: it kills the running graphify command instead of waiting for its timeout.
   * On Windows that ends the launcher, whose job object ends Python (scripts/desktop/graphify-launcher.c).
   * The check only ever runs the launcher this build just put in staging, never an installed older one.
   */
  signal?: AbortSignal;
};

function abortError(): Error {
  const error = new Error("Install cancelled");
  error.name = "AbortError";
  return error;
}

/**
 * Run `then` once `child` has exited. When its `signal` aborts, `execFile` sends the kill signal and
 * calls back at once, without waiting for the process to exit (Node's `abortChildProcess` emits
 * `error` right after `kill`, and `execFile`'s error handler calls back). Reporting the cancel there
 * would let the caller remove the check's working directory, clean staging and release the install
 * lock while the killed command is still exiting, so a cancelled check settles only after the exit.
 * A child that already exited or failed to spawn carries an exit code and settles at once.
 *
 * The abort sent SIGTERM, which on Windows ends the launcher outright. Elsewhere a command that
 * ignores or traps it would keep the cancel pending forever, so after `CANCEL_KILL_GRACE_MS` without an exit it gets SIGKILL, and the
 * cancel still settles only on its `exit`: SIGTERM, a 5 s grace, SIGKILL, wait for exit, settle.
 */
export function afterChildExit(child: ChildProcess, then: () => void): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    then();
    return;
  }
  const escalate = setTimeout(() => child.kill("SIGKILL"), cancelKillGrace.ms);
  child.once("exit", () => {
    clearTimeout(escalate);
    then();
  });
}

/**
 * How long a cancelled check's command may take to exit after SIGTERM before it gets SIGKILL.
 * Python normally exits on SIGTERM within milliseconds; 5 s covers slow teardown on a loaded
 * machine and stays far below the 120 s check timeout.
 */
export const CANCEL_KILL_GRACE_MS = 5_000;

/** Test seam: tests shorten the grace; production code never changes it. */
export const cancelKillGrace = { ms: CANCEL_KILL_GRACE_MS };

/** What Windows reports while a process that is still exiting uses the directory. */
const IN_USE = new Set(["EBUSY", "EPERM", "ENOTEMPTY"]);

/**
 * Remove a directory a killed check command used. On Windows the launcher's exit starts the end of
 * its Python tree but does not wait for it, and a directory cannot be removed while it is a running
 * process's working directory or holds its program files, so the removal is retried until the tree is
 * gone, for at most `limitMs`. (`rm`'s own `maxRetries` multiplies at every directory level.)
 * `owned` is asked before every attempt; once it says no, the directory is someone else's and stays.
 * Never throws: a leftover directory is logged and must not replace the check's or install's outcome.
 */
export async function removeCheckDir(dir: string, limitMs = 10_000, owned: () => boolean = () => true): Promise<void> {
  const deadline = Date.now() + limitMs;
  while (owned()) {
    try {
      return await rm(dir, { recursive: true, force: true });
    } catch (error) {
      if (!IN_USE.has((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= deadline) {
        console.error(`[nema] could not remove ${dir} after a component check`, error);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

function contractEnv(home: string, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...windowsRuntimeEnv(process.env),
    PATH: process.env.PATH ?? "",
    LANG: process.env.LANG ?? "",
    HOME: home,
    PYTHONDONTWRITEBYTECODE: "1",
    PYTHONNOUSERSITE: "1",
    GRAPHIFY_BACKEND: "none",
    GRAPHIFY_QUERY_LOG_DISABLE: "1",
    ...extra,
  };
}

function run(launcher: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal | undefined): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = execFile(
      launcher,
      args,
      { cwd, timeout: timeoutMs, windowsHide: true, env, signal },
      (error, stdout, stderr) => {
        // A cancel (which killed the command) is a cancelled install, not a failed self-check, and
        // no further command starts. It is reported only once the killed command has exited
        // (SIGTERM, a 5 s grace, then SIGKILL; see `afterChildExit`).
        if (signal?.aborted) {
          afterChildExit(child, () => reject(abortError()));
          return;
        }
        if (error) {
          const text = `${stderr ?? ""}`.trim() || error.message;
          reject(new ComponentInstallError("self-check", `graphify ${args[0] ?? ""} failed: ${text.slice(0, 500)}`));
          return;
        }
        resolve(`${stdout ?? ""}`);
      },
    );
  });
}

/**
 * Run the fixture through the installed launcher. Throws `ComponentInstallError("self-check")` when
 * extract produces no readable graph or the query path cannot read it.
 */
export async function runGraphContract(launcher: string, o: GraphContractOptions = {}): Promise<void> {
  const own = o.home === undefined;
  const home = o.home ?? (await mkdtemp(path.join(os.tmpdir(), "nema-graph-contract-")));
  const env = contractEnv(home, o.env);
  const timeoutMs = o.timeoutMs ?? GRAPH_CONTRACT_TIMEOUT_MS;
  try {
    const src = path.join(home, "src");
    await mkdir(src, { recursive: true });
    await writeFile(path.join(src, "contract_probe.py"), GRAPH_CONTRACT_FIXTURE);
    await run(launcher, ["extract", src, "--code-only"], home, env, timeoutMs, o.signal);
    const graph = path.join(src, "graphify-out", "graph.json");
    const info = await lstat(graph).catch(() => null);
    if (!info?.isFile()) throw new ComponentInstallError("self-check", "graphify extract produced no graph.json; the bundle cannot serve the hub's graph path");
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFile(graph, "utf8"));
    } catch {
      throw new ComponentInstallError("self-check", "graphify extract produced an unreadable graph.json");
    }
    if (!parsed || typeof parsed !== "object") throw new ComponentInstallError("self-check", "graphify extract produced a graph.json that is not an object");
    // A graph with no trace of the fixture is useless to the hub even if it parses: require the
    // fixture symbol to appear in what extract wrote before accepting the query path.
    if (!JSON.stringify(parsed).includes(GRAPH_CONTRACT_QUERY)) {
      throw new ComponentInstallError("self-check", "graphify extract produced a graph that does not contain the fixture symbol");
    }
    // The hub's read path: `query <text> --graph <snapshot>/src/graphify-out/graph.json`.
    const answer = await run(launcher, ["query", GRAPH_CONTRACT_QUERY, "--graph", graph], home, env, timeoutMs, o.signal);
    // A query that exits 0 but returns nothing identifying the fixture is not a usable read path.
    if (!answer.includes(GRAPH_CONTRACT_QUERY)) {
      throw new ComponentInstallError("self-check", "graphify query did not identify the fixture symbol; the bundle cannot serve the hub's graph path");
    }
  } finally {
    if (own) await removeCheckDir(home);
  }
}
