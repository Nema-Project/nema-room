import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");
const rule = (selector: string) => css.split("\n").find((line) => line.startsWith(`${selector} {`)) ?? "";

// jsdom has no layout, so this guards the rules that were checked in a browser at 240, 320 and 380 px (#519).
it("moves the knowledge switch below the title instead of breaking its words", () => {
  expect(rule(".kp-bar .seg")).toContain("white-space: nowrap");
  expect(rule(".kp-bar")).toContain("flex-wrap: wrap");
  expect(rule(".kp-bar")).toContain("height: auto");
});
