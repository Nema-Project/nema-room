import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { runVersion } from "../../src/agentClis.js";
import { MIN_CLAUDE_SKILLS_VERSION, claudeSkillsSupported, claudeVersionRunner, parseClaudeVersion, versionAtLeast } from "../../src/skills/claudeVersion.js";

test("the version is the first x.y.z", () => {
  expect(parseClaudeVersion("2.1.309 (Claude Code)\n")).toBe("2.1.309");
  expect(parseClaudeVersion("Claude Code")).toBeNull();
  expect(MIN_CLAUDE_SKILLS_VERSION).toBe("2.1.309");
});

test("parts compare as numbers", () => {
  expect(versionAtLeast("2.1.309")).toBe(true);
  expect(versionAtLeast("2.1.308")).toBe(false);
  expect(versionAtLeast("2.0.999")).toBe(false);
  expect(versionAtLeast("2.10.0")).toBe(true);
  expect(versionAtLeast("3.0.0")).toBe(true);
});

test("claude --version runs once and its answer is kept", async () => {
  let runs = 0;
  const run = async () => {
    runs++;
    return "2.1.309 (Claude Code)";
  };
  expect(await claudeSkillsSupported(run)).toEqual({ ok: true, version: "2.1.309" });
  expect(await claudeSkillsSupported(run)).toEqual({ ok: true, version: "2.1.309" });
  expect(runs).toBe(1);
});

test("too old, unparseable or failing means not supported", async () => {
  expect(await claudeSkillsSupported(async () => "2.1.308 (Claude Code)")).toEqual({ ok: false, version: "2.1.308" });
  expect(await claudeSkillsSupported(async () => "Claude Code")).toEqual({ ok: false, version: null });
  expect(await claudeSkillsSupported(async () => Promise.reject(new Error("ENOENT")))).toEqual({ ok: false, version: null });
});

/** A fake `claude`: logs its pid for each run, then runs `body`, which sees the run's number as `n`. */
function fake(body: string) {
  const dir = mkdtempSync(join(tmpdir(), "nema-claude-version-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "log");
  const bin = join(dir, "claude.cjs");
  writeFileSync(bin, `const fs = require("node:fs"); process.on("SIGTERM", () => {}); fs.appendFileSync(${JSON.stringify(log)}, process.pid + "\\n"); const n = fs.readFileSync(${JSON.stringify(log)}, "utf8").trim().split("\\n").length; ${body}`);
  return { bin, pids: () => { try { return readFileSync(log, "utf8").trim().split("\n").map(Number); } catch { return []; } } };
}
const HANG = "setInterval(() => {}, 1000);";
const GOOD = { ok: true, version: "2.1.309" };
const gone = (pid: number) => { try { process.kill(pid, 0); return false; } catch { return true; } };

test("a failed check is tried again, a good one is kept (#492)", async () => {
  const { bin, pids } = fake('if (n === 1) process.exit(1); console.log("2.1.309");');
  const run = claudeVersionRunner(bin);
  expect(await claudeSkillsSupported(run)).toEqual({ ok: false, version: null });
  expect(await claudeSkillsSupported(run)).toEqual(GOOD);
  expect(await claudeSkillsSupported(run)).toEqual(GOOD);
  expect(pids()).toHaveLength(2);
});

test("a check that hangs and ignores SIGTERM ends at its time limit (#492)", async () => {
  const { bin, pids } = fake(HANG);
  expect(await claudeSkillsSupported((signal) => runVersion(bin, 1000, signal))).toEqual({ ok: false, version: null });
  await vi.waitFor(() => expect(pids().every(gone)).toBe(true));
});

test("callers share one check; it ends only when the last one stops (#492)", async () => {
  const { bin, pids } = fake(`if (n === 1) ${HANG} else setTimeout(() => console.log("2.1.309"), 500);`);
  const run = claudeVersionRunner(bin);
  const [a, b, c] = [new AbortController(), new AbortController(), new AbortController()];
  const first = claudeSkillsSupported(run, a.signal);
  const second = claudeSkillsSupported(run, b.signal);
  await vi.waitFor(() => expect(pids()).toHaveLength(1), 5000);
  a.abort();
  expect((await first).ok).toBe(false);
  expect(gone(pids()[0]!)).toBe(false);
  b.abort();
  expect((await second).ok).toBe(false);
  await vi.waitFor(() => expect(gone(pids()[0]!)).toBe(true));
  const stopped = claudeSkillsSupported(run, c.signal);
  const kept = claudeSkillsSupported(run);
  c.abort();
  expect((await stopped).ok).toBe(false);
  expect(await kept).toEqual(GOOD);
  expect(pids()).toHaveLength(2);
});
