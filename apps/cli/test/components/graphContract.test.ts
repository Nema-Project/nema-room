// The graph-contract self-check (#280 §6): extract a fixture, then read the produced graph through
// the same query path the hub uses. The launcher is a shell script, so these run on POSIX.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { GRAPH_CONTRACT_FIXTURE, GRAPH_CONTRACT_QUERY, runGraphContract } from "../../src/components/graphContract.js";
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

  test("the fixture is a tiny Python module the code-only extractor can index", () => {
    expect(GRAPH_CONTRACT_FIXTURE).toContain("def nema_graph_contract_probe");
  });
});
