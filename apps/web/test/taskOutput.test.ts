import { expect, test } from "vitest";
import { joinOutput, type LiveOutput } from "@/lib/taskOutput";

const at = (segment: number, start: number, text: string) => ({ segment, start, text });
const join = (...parts: ReturnType<typeof at>[]) => parts.reduce<LiveOutput | null>((cur, part) => joinOutput(cur, "t1", part), null);
const whole = (segment: number, text: string) => ({ taskId: "t1", segment, text, ahead: null });

test("the snapshot gives the same text wherever it lands among the fragments", () => {
  const fragments = [at(0, 0, "Hi \ud83d"), at(0, 4, "\ude00 th"), at(0, 8, "ere")];
  for (const snapshot of [at(0, 0, "Hi 😀 th"), at(0, 0, "Hi 😀 there")]) {
    for (let i = 0; i <= 3; i++) expect(join(...fragments.slice(0, i), snapshot, ...fragments.slice(i))).toEqual(whole(0, "Hi 😀 there"));
  }
});

test("an overlap is replaced, a new segment replaces the old one, and a late one is ignored", () => {
  expect(join(at(0, 0, "abcd"), at(0, 1, "XY"))).toEqual(whole(0, "aXYd"));
  expect(join(at(0, 0, "old"), at(1, 0, "new"), at(0, 3, "er"))).toEqual(whole(1, "new"));
  expect(joinOutput(join(at(4, 0, "one")), "t2", at(0, 0, "two"))).toEqual({ ...whole(0, "two"), taskId: "t2" });
});

test("text past a gap waits until a snapshot reaches it", () => {
  const gap = join(at(0, 0, "ab"), at(0, 4, "ef"), at(0, 6, "gh"));
  expect(gap).toEqual({ ...whole(0, "ab"), ahead: { start: 4, text: "efgh" } });
  expect(joinOutput(gap, "t1", at(0, 0, "abcde"))).toEqual(whole(0, "abcdefgh"));
});
