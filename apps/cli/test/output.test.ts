import { expect, test } from "vitest";
import { TaskOutputStream, type OutputFragment } from "../src/daemon/output.js";

test("merges, numbers and sends in order; the end sends the rest, a stop drops it, and no timer is left (#407)", () => {
  for (const how of ["end", "stop"] as const) {
    const sent: OutputFragment[] = [];
    let due: (() => void) | null = null;
    const output = new TaskOutputStream((f) => sent.push(f), (_ms, fn) => { due = fn; return () => { due = null; }; });
    for (const piece of ["a", "\ud83d", "\ude00"]) output.write(piece);
    expect(sent).toEqual([{ segment: 0, start: 0, text: "a" }]);
    due!();
    output.write("b");
    output.newSegment();
    output.write("c");
    output[how]();
    output.write("late");
    output.end();
    expect(sent.slice(1)).toEqual([{ segment: 0, start: 1, text: "😀" }, { segment: 0, start: 3, text: "b" }, ...(how === "end" ? [{ segment: 1, start: 0, text: "c" }] : [])]);
    expect(due).toBeNull();
  }
});
