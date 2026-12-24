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

// WCAG 2 AA: 4.5:1 for normal text, 3:1 for non-text UI such as the daemon status dot.
const pairs: [fg: string, bg: string, min: number][] = [
  ["--ink-3", "--paper", 4.5],
  ["--ink-3", "--paper-2", 4.5],
  ["--ink-3", "--side", 4.5],
  ["--ink-3", "--ask-bg", 4.5],
  ["--side-ink-2", "--side", 4.5],
  ["--ok", "--side", 3],
];

describe("theme secondary colors meet WCAG AA contrast", () => {
  for (const [selector, theme] of [[":root", "light"], [':root[data-theme="dark"]', "dark"]]) {
    const v = vars(selector);
    for (const [fg, bg, min] of pairs) {
      it(`${theme}: ${fg} on ${bg} >= ${min}:1`, () => {
        expect(v[fg] && v[bg], `${fg} and ${bg} defined in ${selector}`).toBeTruthy();
        expect(contrast(v[fg], v[bg])).toBeGreaterThanOrEqual(min);
      });
    }
  }
});

/** Declarations of every rule whose selector list matches `selector`. */
function rules(selector: RegExp): string[] {
  return [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => selector.test(m[1])).map((m) => m[2]);
}

// The pairs above cover --ink-3 on each background, so these only need to use it at full opacity (#451).
describe("placeholders and inactive entries use a readable color", () => {
  it("placeholder text is --ink-3 at full opacity", () => {
    const found = rules(/::placeholder/);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/color:\s*var\(--ink-3\)/);
    expect(found[0]).toMatch(/opacity:\s*1\s*;/);
  });

  it("app settings fields sit on --paper, not on the browser's field color", () => {
    expect(rules(/\.app-settings-section input:is\(\[type="text"\], \[type="url"\]\)/).join()).toMatch(/background:\s*var\(--paper\)/);
  });

  it("inactive rows are not faded and their id and title are --ink-3", () => {
    const found = rules(/\.krow\.dim/);
    expect(found.join()).not.toMatch(/opacity/);
    for (const part of [/\.krow\.dim \.kid/, /\.krow\.dim \.ktitle(?=\s*$|,)/]) {
      expect(rules(part).join()).toMatch(/color:\s*var\(--ink-3\)/);
    }
  });

  it("inactive titles have the regular weight", () => {
    expect(rules(/\.krow\.dim \.ktitle\s*$/).join()).toMatch(/font-weight:\s*400/);
  });

  it("only dropped and superseded titles are struck, also on hover; resolved ones are not", () => {
    expect(rules(/\.krow\.dim:not\(\.resolved\) \.ktitle\s*$/).join()).toMatch(/text-decoration:\s*line-through/);
    expect(rules(/\.krow\.dim:not\(\.resolved\) \.ktitle:hover/).join()).toMatch(/line-through/);
    // Any other row rule with a strike would reach resolved questions too.
    expect(rules(/^(?![\s\S]*:not\(\.resolved\))[\s\S]*\.(krow|ktitle)/).join()).not.toMatch(/line-through/);
  });
});
