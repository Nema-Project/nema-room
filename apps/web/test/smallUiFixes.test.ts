import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");

function ruleFor(selector: string): string {
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1].split(",").map((s) => s.trim()).includes(selector)) return m[2];
  }
  throw new Error(`no ${selector} rule in globals.css`);
}

function px(body: string, property: string): number {
  return Number(body.match(new RegExp(`(?:^|[;\\s])${property}:\\s*([\\d.]+)px`))?.[1]);
}

describe("small UI fixes (#393)", () => {
  it("keeps the Japanese avatar label on one line, in a smaller font than other avatars", () => {
    const body = ruleFor(".av.me:lang(ja)");
    expect(body).toMatch(/white-space:\s*nowrap/);
    expect(px(body, "font-size")).toBeLessThan(px(ruleFor(".av"), "font-size"));
  });

  it("separates the tag from the entry title with a left margin", () => {
    expect(px(ruleFor(".kmain > .atag"), "margin-left")).toBeGreaterThan(0);
  });

  it.each([".readiness-card a", ".readiness-banner a"])("%s is underlined and does not use --accent", (selector) => {
    const body = ruleFor(selector);
    expect(body).not.toContain("--accent");
    expect(body).toMatch(/text-decoration(?:-line)?:\s*underline/);
  });
});
