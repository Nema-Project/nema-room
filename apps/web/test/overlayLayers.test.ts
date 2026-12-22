import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const bodies = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(",").some((s) => s.trim() === selector)).map((m) => m[2]);
const layer = (selector: string) => Number(bodies(selector).join(";").match(/z-index:\s*(\d+)/)?.[1]);

describe("overlay layers in globals.css", () => {
  it("keeps everything modal or full-page above the thread windows", () => {
    const order = [".thread-windows", ".drawer-scrim", ".know-col", ".app-settings", ".menu", ".scrim", ".desktop-titlebar"].map(layer);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(order.length);
    expect(css).toMatch(/body:has\(\.app-settings, \.drawer-scrim\) \.thread-windows \{ visibility: hidden; \}/);
  });

  it("does not transition the visibility of an opening drawer, which would make focus() do nothing", () => {
    for (const col of [".side-col", ".know-col"]) {
      const [open] = bodies(`${col}.is-drawer-open`);
      expect(open).toMatch(/visibility:\s*visible/);
      expect(open).toMatch(/transition:\s*transform [^,;]*;/);
    }
  });
});
