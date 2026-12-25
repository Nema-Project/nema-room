import { expect, test } from "vitest";
import { MAX_OUTPUT_CHARS, MAX_PARTIAL_CHARS, partialAnswer, TaskOutputBuffer } from "../src/taskOutput.js";

const at = (segment: number, start: number, text: string) => ({ segment, start, text });

test("fragments join by UTF-16 position, even through a split emoji; a new segment replaces the last", () => {
  const buffer = new TaskOutputBuffer();
  expect(buffer.current).toBeNull();
  expect(buffer.accept(at(0, 0, "ok \ud83d"))).toBe(true);
  expect(buffer.accept(at(0, 4, "\ude00!"))).toBe(true);
  expect(buffer.current).toEqual({ segment: 0, text: "ok 😀!" });
  expect(buffer.accept(at(2, 0, "next"))).toBe(true);
  expect(buffer.accept(at(1, 0, "late"))).toBe(false);
  expect(buffer.accept(at(2, 4, "."))).toBe(true);
  expect(buffer.current).toEqual({ segment: 2, text: "next." });
  expect(buffer.accept(at(3, 0, "x".repeat(MAX_OUTPUT_CHARS)))).toBe(true);
});

test("a blank segment replaces an abandoned text, so a stop keeps nothing (#494)", () => {
  const buffer = new TaskOutputBuffer();
  buffer.accept(at(0, 0, "half"));
  expect(buffer.accept(at(1, 0, "\n"))).toBe(true);
  expect(partialAnswer(buffer.current)).toEqual({});
});

test.each([
  ["a gap", at(0, 3, "x")],
  ["an overlap", at(0, 1, "x")],
  ["a new segment that does not start at 0", at(1, 2, "x")],
  ["a segment over the limit", at(0, 2, "x".repeat(MAX_OUTPUT_CHARS - 1))],
])("%s stops the output for the rest of the task", (_name, bad) => {
  const buffer = new TaskOutputBuffer();
  expect(buffer.accept(at(0, 0, "ab"))).toBe(true);
  expect(buffer.accept(bad)).toBe(false);
  expect(buffer.current).toBeNull();
  expect(buffer.accept(at(5, 0, "fresh"))).toBe(false);
});

test("the kept text is cut at the limit, never through a pair, and has only characters jsonb accepts", () => {
  const keep = (text: string) => partialAnswer({ segment: 0, text }).partial;
  const [full, almost] = ["x".repeat(MAX_PARTIAL_CHARS), "x".repeat(MAX_PARTIAL_CHARS - 1)];
  expect([partialAnswer(null), keep(" \n")]).toEqual([{}, undefined]);
  expect([keep(full), keep(full + "y")]).toEqual([{ text: full }, { text: full, truncated: true }]);
  expect(keep(almost + "😀")).toEqual({ text: almost, truncated: true });
  expect(keep("ok 😀 \ud83d")).toEqual({ text: "ok 😀 " });
  expect(keep("a\0b\ude00c\ud83dd")).toEqual({ text: "a\ufffdb\ufffdc\ufffdd" });
});
