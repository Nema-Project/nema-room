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

describe("desktop title bar (#473)", () => {
  it("inverts the black logo in the dark theme only", () => {
    expect(ruleFor(':root[data-theme="dark"] .desktop-titlebar-brand img')).toMatch(/filter:\s*invert\(1\)/);
    expect(() => ruleFor(".desktop-titlebar-brand img")).toThrow();
  });
});

describe("narrow widths (#448)", () => {
  it("keeps the thread row's count, badge and time on one line and moves them below a long title", () => {
    const fixed = ruleFor(".thread-row > :not(b)");
    expect(fixed).toMatch(/white-space:\s*nowrap/);
    expect(fixed).toMatch(/flex:\s*none/);
    expect(ruleFor(".thread-row")).toMatch(/flex-wrap:\s*wrap/);
  });

  it("wraps the app settings tabs instead of scrolling them out of sight", () => {
    expect(css).toMatch(/@media \(max-width: 720px\) \{\n(?: {2}.*\n)*? {2}\.app-settings-tabs \{[^}]*flex-wrap:\s*wrap/);
  });

  it("separates the display name field from its button", () => {
    expect(px(ruleFor(".app-settings-section > form"), "gap")).toBeGreaterThan(0);
  });
});

describe("scrolling (#464)", () => {
  it.each([".stream", ".thread-scroll"])("%s contains its hidden buttons, so a jump scrolls nothing around it", (selector) => {
    expect(ruleFor(selector)).toMatch(/position:\s*relative/);
  });

  it.each([".know-col .detail-body", ".know-col > .drawer > .drawer-body"])("%s reserves the room of docked threads, also for keyboard focus", (selector) => {
    expect(ruleFor(selector)).toMatch(/padding-bottom:\s*calc\(\d+px \+ var\(--docked-threads, 0px\)\)/);
    expect(ruleFor(selector)).toMatch(/scroll-padding-bottom:\s*var\(--docked-threads, 0px\)/);
  });
});

describe("hidden buttons (#506)", () => {
  it("keep their place in the layout, and showing them changes nothing but their opacity", () => {
    expect(ruleFor(".quiet").trim()).toBe("opacity: 0;");
    for (const state of [".msg:hover .quiet", ".sysmsg:hover .quiet", ".msg:focus-within .quiet", ".sysmsg:focus-within .quiet"]) {
      expect(ruleFor(state).trim()).toBe("opacity: 1;");
    }
  });
});

describe("long unbroken words (#519)", () => {
  it.each([".detail-title", ".ktitle", ".chip-link", ".wp-task-title", ".ask .q", ".search-hit-open", ".ws-name", ".share", ".thread-header > div:first-child", ".chat > .bar h1", ".confirm p"])("%s wraps them", (selector) => {
    expect(ruleFor(selector)).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("keeps the workspace name in the bar to two lines, so its buttons stay in the window", () => {
    expect(ruleFor(".chat > .bar h1")).toMatch(/-webkit-line-clamp:\s*2/);
    expect(ruleFor(".chat > .bar > :not(h1)")).toMatch(/flex:\s*none/);
  });
});

describe("chat chips (#519)", () => {
  it("never breaks the id", () => {
    expect(ruleFor(".chip b")).toMatch(/white-space:\s*nowrap/);
    expect(ruleFor(".chip b")).toMatch(/flex:\s*none/);
  });

  it("never breaks its buttons, and breaks the kind only at spaces", () => {
    expect(ruleFor(".chip > button:not(.chip-link)")).toMatch(/white-space:\s*nowrap/);
    expect(ruleFor(".chip i")).toMatch(/word-break:\s*keep-all/);
  });
});

describe("smallest sidebar width (#519)", () => {
  it("keeps each language name on one line and lets the buttons take their own row", () => {
    expect(ruleFor(".lang button")).toMatch(/white-space:\s*nowrap/);
    expect(ruleFor(".foot-switch")).toMatch(/flex-wrap:\s*wrap/);
  });
});

describe("plugin tags (#519)", () => {
  it("wrap to a second row in a narrow window, each tag whole", () => {
    expect(ruleFor(".plugin-status")).not.toMatch(/flex:\s*none/);
    expect(ruleFor(".plugin-status > *")).toMatch(/white-space:\s*nowrap/);
  });
});

describe("spacing (#519)", () => {
  it("keeps the confirm link apart from what follows it by the gap that is above it", () => {
    const link = ruleFor(".detail-body > .editbtn");
    expect(link).toMatch(/display:\s*block/);
    expect(px(link, "margin-bottom")).toBe(px(ruleFor(".defs"), "margin-bottom"));
  });

  it("gives the tag filter gaps and the side margin of the rows below it, and wraps long tags", () => {
    const filter = ruleFor(".tag-filter");
    const side = (body: string) => body.match(/padding:\s*\S+ (\d+px)/)?.[1];
    expect(filter).toMatch(/flex-wrap:\s*wrap/);
    expect(filter).toMatch(/gap:\s*\d+px \d+px/);
    expect(side(filter)).toBe(side(ruleFor(".kp-body")));
    expect(ruleFor(".tag-filter > *")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it.each([".plugin-block > .sp", ".mcp-controls > .sp"])("%s keeps the text actions of the plugin settings apart", (selector) => {
    expect(px(ruleFor(selector), "margin-right")).toBeGreaterThan(0);
  });
});
