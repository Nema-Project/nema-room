import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");

function vars(selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  const block = css.slice(start, css.indexOf("}", start));
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{3,6})\s*;/gi)].map((m) => [m[1], m[2]]));
}

function luminance(hex: string): number {
  const h = hex.slice(1);
  const full = h.length === 3 ? [...h].map((c) => c + c).join("") : h;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function ruleFor(selector: string): string | undefined {
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    if (m[1].split(",").map((s) => s.trim()).includes(selector)) return m[2];
  }
  return undefined;
}

// WCAG 2.4.7: the composer textarea sets `outline: none`, so its frame must change on focus.
describe("composer focus indicator", () => {
  for (const selector of [".composer:focus-within", ".thread-floating .composer:focus-within"]) {
    it(`${selector} switches the border to --ink`, () => {
      const body = ruleFor(selector);
      expect(body, `${selector} rule in globals.css`).toBeDefined();
      expect(body).toMatch(/border-color:\s*var\(--ink\)/);
    });
  }

  for (const [selector, theme] of [[":root", "light"], [':root[data-theme="dark"]', "dark"]]) {
    it(`${theme}: focused border (--ink) is visible against --paper and the idle --composer-line`, () => {
      const v = vars(selector);
      // WCAG 1.4.11 non-text contrast: 3:1 against the background.
      expect(contrast(v["--ink"], v["--paper"])).toBeGreaterThanOrEqual(3);
      expect(contrast(v["--ink"], v["--composer-line"])).toBeGreaterThanOrEqual(3);
    });
  }
});
