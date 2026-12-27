export const REDACTED = "[redacted]";
/** Shorter values are left alone: a placeholder such as "EMPTY" would mark ordinary words. */
export const MIN_SECRET_LENGTH = 8;
/** This many characters in a row that also stand in the credential are a part of it, wherever a text was cut. */
const MIN_PART_LENGTH = 12;
/** A longer text is cut to this. Leaves room for a status, code and request id within the 4,096 characters a param may have. */
const MAX_CLEANED_LENGTH = 3800;

/** The credential as it is, and as JSON, a URL or Base64 write it. */
function writtenForms(secret: string): Set<string> {
  const json = JSON.stringify(secret).slice(1, -1);
  let url = secret;
  try { url = encodeURIComponent(secret); } catch { /* A lone surrogate has no URL form. */ }
  const base64 = Buffer.from(secret).toString("base64").replace(/=+$/, "");
  return new Set([
    secret, json, json.replaceAll("/", "\\/"),
    url, url.replace(/%../g, (hex) => hex.toLowerCase()),
    base64, base64.replaceAll("+", "-").replaceAll("/", "_"),
  ]);
}

/**
 * Replaces the given credentials in an error text by a fixed mark; it never guesses by pattern. A shortened form
 * ("sk-abc...wxyz") stays unless it shows more than the last 4 characters. Call it before cutting a text.
 */
export function withoutSecrets(text: string, secrets: readonly string[]): string {
  const known = secrets.filter((s) => s.length >= MIN_SECRET_LENGTH);
  if (known.length === 0 || text === "") return text;
  const hidden = new Uint8Array(text.length);
  for (const form of new Set(known.flatMap((s) => [...writtenForms(s)]))) {
    const size = Math.min(MIN_PART_LENGTH, form.length);
    const parts = new Set<string>();
    for (let i = 0; i + size <= form.length; i++) parts.add(form.slice(i, i + size));
    for (let i = 0; i + size <= text.length; i++) if (parts.has(text.slice(i, i + size))) hidden.fill(1, i, i + size);
  }
  let out = "";
  for (let i = 0; i < text.length; i++) {
    if (!hidden[i]) out += text[i];
    else if (!hidden[i - 1]) out += REDACTED;
  }
  // The end of the credential after a mask; leading x's belong to the mask.
  return out.replace(/(?<=\.\.|…|\*\*|••|[xX]{4})[\w+/=-]{5,}/g, (shown) => {
    const end = shown.replace(/^[xX]+/, "");
    return end.length >= 5 && known.some((s) => s.endsWith(end)) ? REDACTED : shown;
  });
}

/**
 * `withoutSecrets` for a text of any length: of a longer one only the start is cleaned and kept, and it ends in "…".
 * A credential the cut goes through leaves too few characters to be known, so that many are dropped as well.
 */
export function startWithoutSecrets(text: string, secrets: readonly string[]): string {
  if (text.length <= MAX_CLEANED_LENGTH) return withoutSecrets(text, secrets);
  const start = withoutSecrets(text.slice(0, MAX_CLEANED_LENGTH), secrets);
  const kept = start.endsWith(REDACTED) ? start : start.slice(0, 1 - MIN_PART_LENGTH);
  return `${kept.replace(/[\ud800-\udbff]$/, "")}…`; // never half of a character
}
