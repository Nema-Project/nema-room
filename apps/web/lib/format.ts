import type { Locale } from "./i18n";

export type { Locale };

const TAGS: Record<Locale, string> = { zh: "zh-CN", ja: "ja-JP", en: "en-US" };

export function formatDay(date: Date, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(TAGS[locale], { month: "long", day: "numeric", weekday: "short", timeZone }).format(date);
}

export function formatTime(date: Date, locale: Locale, timeZone?: string): string {
  return new Intl.DateTimeFormat(TAGS[locale], { hour: "2-digit", minute: "2-digit", timeZone }).format(date);
}

/** Day and time in UTC, and saying so: for a page whose server is in another zone than its reader. An unreadable date stays as it is. */
export function formatUtc(iso: string, locale: Locale): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : `${formatDay(date, locale, "UTC")} ${formatTime(date, locale, "UTC")} UTC`;
}
