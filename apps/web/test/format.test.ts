import { describe, expect, it } from "vitest";
import { formatDay, formatTime, formatUtc, type Locale } from "@/lib/format";

const d = new Date("2026-10-21T05:00:00Z");
const tags: Record<Locale, string> = { zh: "zh-CN", ja: "ja-JP", en: "en-US" };

describe("format", () => {
  for (const l of ["ja", "zh", "en"] as const) {
    it(`formatDay ${l}`, () => {
      expect(formatDay(d, l)).toBe(new Intl.DateTimeFormat(tags[l], { month: "long", day: "numeric", weekday: "short" }).format(d));
    });
    it(`formatTime ${l}`, () => {
      expect(formatTime(d, l)).toBe(new Intl.DateTimeFormat(tags[l], { hour: "2-digit", minute: "2-digit" }).format(d));
    });
  }
  it("formatUtc names its zone, and leaves an unreadable date alone", () => {
    const iso = "2026-12-24T20:30:00Z";
    expect(formatUtc(iso, "en")).toMatch(/^Thu, December 24 08:30\sPM UTC$/);
    expect(formatUtc(iso, "zh")).toBe("12月24日周四 20:30 UTC");
    expect(formatUtc(iso, "ja")).toBe("12月24日(木) 20:30 UTC");
    expect(formatUtc("soon", "en")).toBe("soon");
  });
});
