import { describe, expect, test } from "vitest";
import { isFinalTool, isSignInFailure, parseOpencodeLine } from "../../src/opencode/events.js";

// Shapes verified against OpenCode 2.3.2 on 2026-12-02 (`opencode run --format json`).
const stepStart = { type: "step_start", part: { type: "step-start" } };
const text = (value: string) => ({ type: "text", part: { type: "text", text: value } });
const finish = (reason: string) => ({ type: "step_finish", part: { type: "step-finish", reason, tokens: { input: 1, output: 2, reasoning: 0, cache: {} } } });
const tool = (o: { id?: string; tool: string; status?: string; input?: unknown; output?: string; error?: string; nested?: unknown }) => ({
  type: "tool_use",
  part: {
    type: "tool",
    ...(o.id ? { id: o.id } : {}),
    tool: o.tool,
    state: {
      status: o.status ?? "completed",
      input: o.input ?? {},
      ...(o.output !== undefined ? { output: o.output } : {}),
      ...(o.error !== undefined ? { error: o.error } : {}),
      ...(o.nested !== undefined ? { metadata: { metadata: { toolCalls: o.nested } } } : {}),
    },
  },
});

describe("OpenCode NDJSON parsing", () => {
  test("reads assistant text, step boundaries and a failure", () => {
    expect(parseOpencodeLine(JSON.stringify(stepStart))).toEqual({ kind: "ignore" });
    expect(parseOpencodeLine(JSON.stringify(text("hello")))).toEqual({ kind: "text", text: "hello" });
    expect(parseOpencodeLine(JSON.stringify(finish("stop")))).toEqual({ kind: "step", reason: "stop" });
    expect(parseOpencodeLine(JSON.stringify({ type: "error", error: { type: "provider.no-route", message: "Model unavailable: x" } }))).toEqual({
      kind: "failure", type: "provider.no-route", message: "Model unavailable: x",
    });
  });

  test("reads a tool call and the tools nested in the execute sandbox", () => {
    expect(parseOpencodeLine(JSON.stringify(tool({ id: "prt_1", tool: "execute", input: { code: "1" }, output: "ok" })))).toEqual({
      kind: "tool", id: "prt_1", tool: "execute", status: "completed", input: { code: "1" }, output: "ok", error: null, nested: [],
    });
    const nested = [{ tool: "room.ping", status: "completed" }, { tool: "room.list_tasks", status: "completed" }];
    expect(parseOpencodeLine(JSON.stringify(tool({ tool: "execute", nested })))).toMatchObject({ kind: "tool", nested });
  });

  test("reads a skill call and an error state", () => {
    expect(parseOpencodeLine(JSON.stringify(tool({ tool: "skill", input: { id: "web" }, output: "<skill_content>" })))).toMatchObject({
      kind: "tool", tool: "skill", status: "completed", input: { id: "web" }, output: "<skill_content>",
    });
    expect(parseOpencodeLine(JSON.stringify(tool({ tool: "execute", status: "error", error: "boom" })))).toMatchObject({
      kind: "tool", status: "error", error: "boom",
    });
  });

  test("ignores malformed lines and unknown events instead of failing the task", () => {
    for (const line of ["", "not json", "[]", "null", JSON.stringify({ type: "text" }), JSON.stringify({ type: "text", part: { text: 7 } }), JSON.stringify({ type: "tool_use", part: {} })]) {
      expect(parseOpencodeLine(line)).toEqual({ kind: "ignore" });
    }
  });

  test("a start and an end for one call: only the final status counts", () => {
    expect(isFinalTool("running")).toBe(false);
    expect(isFinalTool("pending")).toBe(false);
    expect(isFinalTool("completed")).toBe(true);
    expect(isFinalTool("error")).toBe(true);
    expect(isFinalTool(null)).toBe(true);
  });

  test("separates a missing sign-in or route from other failures, without repeating provider text", () => {
    expect(isSignInFailure("provider.no-route", null)).toBe(true);
    expect(isSignInFailure("provider.auth", null)).toBe(true);
    expect(isSignInFailure(null, "Not signed in")).toBe(true);
    expect(isSignInFailure(null, "Model unavailable: x")).toBe(true);
    expect(isSignInFailure("provider.free-limit", "free usage limit reached")).toBe(false);
    expect(isSignInFailure("unknown", "boom")).toBe(false);
    expect(isSignInFailure(null, null)).toBe(false);
  });
});
