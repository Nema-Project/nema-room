import { expect, test, vi } from "vitest";
import { TASK_CANCELLED_TEXT, type TaskAssign } from "@nema/shared";
import { Runner, resolveAdapterName, type AgentAdapter, type AgentResult } from "../src/daemon/runner.js";
import type { NemaConfig } from "../src/config.js";

const cfg = (adapter: NemaConfig["adapter"]): NemaConfig => ({ adapter, reasoningEffort: "medium", authMode: "siwc" });
const task = (adapter: string): TaskAssign => ({ type: "task.assign", taskId: "t", workspaceId: "w", adapter, confidential: true, prompt: "p", runToken: "r", hubUrl: "h", pluginTools: [] });
const done = (r: Runner, t: TaskAssign) => new Promise((res) => r.enqueue(t, () => {}, res));

test("resolveAdapterName", () => {
  expect(resolveAdapterName("auto", cfg("codex-direct"))).toBe("codex-direct");
  expect(resolveAdapterName("codex", cfg("codex-direct"))).toBe("codex-direct");
  expect(resolveAdapterName("codex-cli", cfg("codex-direct"))).toBe("codex-direct");
});

test("runner resolves auto and the retired codex names to codex-direct", async () => {
  const run = vi.fn(async () => ({ ok: true as const, reply: "ok" }));
  const runner = new Runner([{ name: "codex-direct", run }], () => cfg("codex-direct"));
  expect(await done(runner, task("auto"))).toEqual({ ok: true, reply: "ok" });
  expect(await done(runner, task("codex"))).toEqual({ ok: true, reply: "ok" });
  expect(await done(runner, task("codex-cli"))).toEqual({ ok: true, reply: "ok" });
  expect(run).toHaveBeenCalledTimes(3);
});

test("runner reports unavailable resolved adapter without fallback", async () => {
  const run = vi.fn(async () => ({ ok: true as const, reply: "ok" }));
  const runner = new Runner([{ name: "other", run }], () => cfg("codex-direct"));
  const r = (await done(runner, task("auto"))) as { ok: boolean; error: string };
  expect(r.ok).toBe(false);
  expect(r.error).toContain("codex-direct");
  expect(r).toMatchObject({ code: "run.adapter-unavailable", params: { adapter: "codex-direct" } });
  expect(run).not.toHaveBeenCalled();
});

test("runner passes confidential tasks through to the adapter (guard lives in the adapter)", async () => {
  const run = vi.fn(async () => ({ ok: false as const, error: "refused" }));
  const a: AgentAdapter = { name: "codex-direct", run };
  const r = await done(new Runner([a], () => cfg("codex-direct")), task("auto"));
  expect(r).toEqual({ ok: false, error: "refused" });
  expect(run).toHaveBeenCalledTimes(1);
});

test("a Runner without a config getter uses the shared default (codex-direct)", async () => {
  const direct = vi.fn(async () => ({ ok: true as const, reply: "direct" }));
  const cli = vi.fn(async () => ({ ok: true as const, reply: "cli" }));
  const runner = new Runner([{ name: "codex-cli", run: cli }, { name: "codex-direct", run: direct }]);
  expect(await done(runner, task("auto"))).toEqual({ ok: true, reply: "direct" });
  expect(cli).not.toHaveBeenCalled();
});

test("an unreadable config reaches the chat as a Chinese message, not a raw zod/JSON error", async () => {
  const runner = new Runner([{ name: "codex-direct", run: vi.fn() }], () => {
    JSON.parse("{oops");
    return cfg("codex-direct");
  });
  const r = (await done(runner, task("auto"))) as { ok: boolean; error: string };
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/^配置文件 ~\/\.nema\/config\.json 无法读取：/);
});

test("stop aborts the active task, suppresses its callbacks, and skips queued work", async () => {
  let started!: () => void;
  const began = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => { release = resolve; });
  const run = vi.fn(async (_task, _event, signal?: AbortSignal) => {
    started();
    await cleanup;
    return { ok: true as const, reply: signal?.aborted ? "late" : "ok" };
  });
  const runner = new Runner([{ name: "codex-direct", run }], () => cfg("codex-direct"));
  const events = vi.fn();
  const dones = vi.fn();
  runner.enqueue(task("auto"), events, dones);
  runner.enqueue(task("auto"), events, dones);
  await began;

  const stopping = runner.stop();
  expect(run.mock.calls[0]?.[2]?.aborted).toBe(true);
  let stopped = false;
  void stopping.then(() => { stopped = true; });
  await Promise.resolve();
  expect(stopped).toBe(false);
  release();
  await stopping;
  expect(run).toHaveBeenCalledTimes(1);
  expect(events).not.toHaveBeenCalled();
  expect(dones).not.toHaveBeenCalled();
});

test("concurrent stop calls wait for the same active cleanup and reject later jobs", async () => {
  let release!: () => void;
  const cleanup = new Promise<void>((resolve) => { release = resolve; });
  const run = vi.fn(async () => { await cleanup; return { ok: true as const, reply: "ok" }; });
  const runner = new Runner([{ name: "codex-direct", run }], () => cfg("codex-direct"));
  runner.enqueue(task("auto"), () => {}, () => {});
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  const first = runner.stop();
  const second = runner.stop();
  let secondSettled = false;
  void second.then(() => { secondSettled = true; });
  await Promise.resolve();
  expect(secondSettled).toBe(false);
  const exclusive = vi.fn(async () => {});
  runner.exclusive(exclusive);
  runner.enqueue(task("auto"), () => {}, () => {});
  release();
  await Promise.all([first, second]);
  expect(run).toHaveBeenCalledTimes(1);
  expect(exclusive).not.toHaveBeenCalled();
});

test("cancel aborts the running task and reports it stopped; the next task still runs (#395)", async () => {
  const run = vi.fn((t: TaskAssign, _event, signal?: AbortSignal) => t.taskId === "a"
    ? new Promise<AgentResult>((resolve) => signal?.addEventListener("abort", () => resolve({ ok: false, error: "adapter aborted" }), { once: true }))
    : Promise.resolve<AgentResult>({ ok: true, reply: "next" }));
  const runner = new Runner([{ name: "codex-direct", run }], () => cfg("codex-direct"));
  const first = done(runner, { ...task("auto"), taskId: "a" });
  const second = done(runner, { ...task("auto"), taskId: "b" });
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(runner.cancel("missing")).toBe(false);
  expect(runner.cancel("a")).toBe(true);
  expect(await first).toEqual({ ok: false, error: TASK_CANCELLED_TEXT });
  expect(await second).toEqual({ ok: true, reply: "next" });
  expect(runner.cancel("a")).toBe(false);
});

test("cancel drops the answer text that is still waiting to be sent (#407)", async () => {
  const sent: string[] = [];
  const runner: Runner = new Runner([{ name: "codex-direct", run: async (_t, _e, _s, output) => { for (const text of ["a", "b"]) output?.write(text); runner.cancel("t"); output?.write("c"); return { ok: false, error: "x" }; } }], () => cfg("codex-direct"));
  await new Promise((resolve) => runner.enqueue({ ...task("auto"), streamOutput: true }, () => {}, resolve, (f) => sent.push(f.text)));
  expect(sent).toEqual(["a"]);
});

test("cancel skips a task still waiting behind another and reports it stopped (#395)", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const run = vi.fn(async () => { await gate; return { ok: true as const, reply: "ok" }; });
  const runner = new Runner([{ name: "codex-direct", run }], () => cfg("codex-direct"));
  const first = done(runner, { ...task("auto"), taskId: "a" });
  const second = done(runner, { ...task("auto"), taskId: "b" });
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1));
  expect(runner.cancel("b")).toBe(true);
  release();
  expect(await first).toEqual({ ok: true, reply: "ok" });
  expect(await second).toEqual({ ok: false, error: TASK_CANCELLED_TEXT });
  expect(run).toHaveBeenCalledTimes(1);
});

const KEY = "made-up-key-0123456789";
const failing = (read: () => string[], result: AgentResult): AgentAdapter => ({ name: "codex-direct", run: async (_t, _e, _s, _o, onCredential) => (onCredential?.(read), result) });

test("a failure's text and params are cleaned of the credential its adapter names; a reply is left alone", async () => {
  const run = (key: string, result: AgentResult) => done(new Runner([failing(() => [key], result)], () => cfg("codex-direct")), task("auto"));
  expect(await run(KEY, { ok: false, error: `x ${KEY}`, code: "c", params: { detail: KEY, n: 1 } })).toEqual({ ok: false, error: "x [redacted]", code: "c", params: { detail: "[redacted]", n: 1 } });
  expect(await run(`${KEY}\ud800`, { ok: false, error: `x ${KEY}\ud800` })).toEqual({ ok: false, error: "x [redacted]" });
  expect(await run(KEY, { ok: true, reply: KEY })).toEqual({ ok: true, reply: KEY });
});

test("when cleaning fails the task still ends, without the adapter's texts, and the next one runs", async () => {
  const route = { accountId: "a", accountName: "A", model: "m", mode: "manual", reason: "default" } as const;
  const read = vi.fn(() => [KEY]).mockImplementationOnce(() => { throw new Error(KEY); });
  const runner = new Runner([failing(read, { ok: false, error: `x ${KEY}`, code: "c", params: { detail: KEY, n: 1 }, route })], () => cfg("codex-direct"));
  const [first, second] = await Promise.all([done(runner, task("auto")), done(runner, { ...task("auto"), taskId: "next" })]);
  expect(first).toEqual({ ok: false, error: "The task failed, and its error text cannot be shown.", code: "c", params: { detail: "[redacted]", n: 1 }, route });
  expect(second).toMatchObject({ ok: false, error: "x [redacted]" });
});
