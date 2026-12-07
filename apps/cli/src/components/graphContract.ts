// The graph-contract self-check (#280 §6). `--version` proves the tree starts; it does not prove the
// bundled tree can still produce a graph the hub can read. This runs the same two commands the hub's
// graph path uses — `extract --code-only` and a `query` against the produced graph — on a tiny fixture
// shipped in this file, before activation. A tree that installs but cannot produce a readable graph
// fails activation like any other self-check failure.
import { execFile } from "node:child_process";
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
};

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

function run(launcher: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    execFile(
      launcher,
      args,
      { cwd, timeout: timeoutMs, windowsHide: true, env },
      (error, stdout, stderr) => {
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
    await run(launcher, ["extract", src, "--code-only"], home, env, timeoutMs);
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
    const answer = await run(launcher, ["query", GRAPH_CONTRACT_QUERY, "--graph", graph], home, env, timeoutMs);
    // A query that exits 0 but returns nothing identifying the fixture is not a usable read path.
    if (!answer.includes(GRAPH_CONTRACT_QUERY)) {
      throw new ComponentInstallError("self-check", "graphify query did not identify the fixture symbol; the bundle cannot serve the hub's graph path");
    }
  } finally {
    if (own) await rm(home, { recursive: true, force: true });
  }
}
