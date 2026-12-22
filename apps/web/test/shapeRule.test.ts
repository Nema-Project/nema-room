import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const ROUND = [".dot", ".help-tip summary", ".ws .badge", ".attention-badge", ".thread-row strong"];

function declarations(property: string) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selector, body]) =>
    [...body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, "g"))].map((m) => ({ selector: selector.trim(), value: m[1].trim() })));
}

// The shape rule at the top of globals.css (#402).
it("only dots, round icons and count badges have rounded corners", () => {
  expect(declarations("border-radius").filter((d) => d.value !== "0").map((d) => d.selector).sort()).toEqual([...ROUND].sort());
});

it("box-shadow is only an inset focus or selection mark, never a drop shadow", () => {
  expect(declarations("box-shadow").filter((d) => d.value !== "none" && !d.value.startsWith("inset "))).toEqual([]);
});

it("keeps the floating thread header compact enough to stay visible when windows stack", () => {
  expect(css).toMatch(/\.thread-floating \.thread-header b \{[^}]*white-space: nowrap/);
  expect(css).toMatch(/\.thread-floating \.thread-header \.account-picker \{[^}]*padding: 0/);
});
