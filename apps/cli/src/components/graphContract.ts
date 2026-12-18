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
   * The install's cancel. On macOS and Linux it kills the running graphify command instead of
   * waiting for its timeout; on Windows the command finishes first (see `killSignalForCheck`).
   */
  signal?: AbortSignal;
  /** Test seam: the platform whose cancel behaviour applies; defaults to `process.platform`. */
  platform?: NodeJS.Platform;
};

/**
 * The signal a self-check command may be killed through. On Windows the shipped launcher
 * (scripts/desktop/graphify-launcher.c) starts python.exe with CreateProcessW and no job object,
 * so killing the launcher leaves Python running: the check would report the cancel at once and
 * the caller would then remove its working directory while the orphaned Python still uses it.
 * Windows therefore lets the running command finish (or reach its own timeout), and the install
 * reports the cancel right after; a cancel that lands before a command starts still stops it.
 * Killing the whole process tree on Windows is a follow-up that needs launcher changes.
 */
export function killSignalForCheck(signal: AbortSignal | undefined, platform: NodeJS.Platform = process.platform): AbortSignal | undefined {
  return platform === "win32" ? undefined : signal;
}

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
 * On macOS and Linux the abort sent SIGTERM. A command that ignores or traps it would keep the
 * cancel pending forever, so after `CANCEL_KILL_GRACE_MS` without an exit it gets SIGKILL, and the
 * cancel still settles only on its `exit`: SIGTERM, a 5 s grace, SIGKILL, wait for exit, settle.
 * Windows sends no signal on a cancel (see `killSignalForCheck`) and never escalates here.
 */
export function afterChildExit(child: ChildProcess, then: () => void, platform: NodeJS.Platform = process.platform): void {
  if (child.exitCode !== null || child.signalCode !== null) {
    then();
    return;
  }
  const escalate = platform === "win32" ? undefined : setTimeout(() => child.kill("SIGKILL"), cancelKillGrace.ms);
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

function run(launcher: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal | undefined, platform: NodeJS.Platform | undefined): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = execFile(
      launcher,
      args,
      { cwd, timeout: timeoutMs, windowsHide: true, env, signal: killSignalForCheck(signal, platform) },
      (error, stdout, stderr) => {
        // A cancel (which killed the command, or on Windows let it finish) is a cancelled
        // install, not a failed self-check, and no further command starts. It is reported only
        // once the killed command has exited (SIGTERM, a 5 s grace, then SIGKILL; see `afterChildExit`).
        if (signal?.aborted) {
          afterChildExit(child, () => reject(abortError()), platform);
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
    await run(launcher, ["extract", src, "--code-only"], home, env, timeoutMs, o.signal, o.platform);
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
    const answer = await run(launcher, ["query", GRAPH_CONTRACT_QUERY, "--graph", graph], home, env, timeoutMs, o.signal, o.platform);
    // A query that exits 0 but returns nothing identifying the fixture is not a usable read path.
    if (!answer.includes(GRAPH_CONTRACT_QUERY)) {
      throw new ComponentInstallError("self-check", "graphify query did not identify the fixture symbol; the bundle cannot serve the hub's graph path");
    }
  } finally {
    if (own) await rm(home, { recursive: true, force: true });
  }
}
