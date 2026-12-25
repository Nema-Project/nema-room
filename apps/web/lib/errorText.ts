import { ATTACHMENT_REFUSAL_SUPPORT, DAEMON_ERROR, decodeStoredError, EXCLUSION_REASONS, isErrorCode, readCodeParams, TASK_ERROR, type CodeParams, type CodedText } from "@nema/shared";
import { accountName, accountNames } from "./accountName";
import { graphifyErrorText } from "./graphifyText";
import type { HubError } from "./hub";
import type { useT } from "./i18n";

type T = ReturnType<typeof useT>;

/**
 * `t(key, params)` when the catalog has the key, else null. `t` answers a missing key with the key itself,
 * which must never reach the page: the caller shows its fallback text instead (#299 batch 1).
 */
export function lookup(t: T, key: string, params?: CodeParams): string | null {
  const text = t(key, params);
  return text === key ? null : text;
}

/** Codes shown with a message that already exists elsewhere in the catalog (#297's component copy), instead of an `error.` key. */
export const ERROR_KEY: Readonly<Record<string, string>> = {
  [DAEMON_ERROR.componentOfferChanged]: "components.reason.offerChanged",
  [DAEMON_ERROR.componentUpdateCheckFailed]: "components.reason.updateCheckFailed",
  // #299 batch 6: a repository's stored fetch failure, worded as the settings page already words a repo without origin.
  [DAEMON_ERROR.repoNoOrigin]: "code.noOrigin",
};

/**
 * `error.<code>` (or its `ERROR_KEY`) in the page's language when the code is well formed and the catalog knows
 * it, else `fallback`: the text stored or sent beside the code.
 */
export function codedErrorText(code: unknown, params: unknown, fallback: string, t: T): string {
  if (!isErrorCode(code)) return fallback;
  return lookup(t, ERROR_KEY[code] ?? `error.${code}`, readCodeParams(params)) ?? fallback;
}

/**
 * A coded error kept in a text column (#299 batch 6, `workspace_repos.last_fetch_error`): the JSON of
 * `{ code, params?, text }` is shown in the page's language, falling back to its `text`; a plain value (every
 * row from before batch 6, and failures with no code) is shown as stored.
 */
export function storedErrorText(stored: string, t: T): string {
  const item = decodeStoredError(stored);
  return codedErrorText(item.code, item.params, item.text, t);
}

/**
 * The text to show for a failed hub request, in the page's language when the hub sent a code the catalog
 * knows (`error.<code>`), else the hub's own message. Errors from older hubs and daemons carry no code and
 * are shown exactly as before.
 */
export function hubErrorText(err: unknown, t: T): string {
  if (!(err instanceof Error)) return String(err);
  // Read by shape rather than `instanceof HubError`, so a caller's own error class (or a test double of the
  // hub client) works too. A code is only used when it is well formed and the catalog knows it, so a Node
  // `code` such as ENOENT falls through to the message.
  const { graphifyError, code, params } = err as Partial<Pick<HubError, "graphifyError" | "code" | "params">>;
  if (graphifyError) return graphifyErrorText(graphifyError, t);
  return codedErrorText(code, params, err.message, t);
}

const NEEDS: ReadonlySet<string> = new Set(["image", "pdf"]);

/**
 * The params an error's message is filled with, in the page's language, or null when they cannot be read.
 *
 * Params are flat, so a refusal that lists accounts by reason or names the attachment kinds sends them as plain
 * values and the words are added here (#299 batch 3a), the way `progressText` words a switch's reason:
 *   - `route.refusal.no-candidate-excluded`: one param per `EXCLUSION_REASONS` entry, holding account names,
 *     becomes `{excluded}`, each group worded by `route.exclusion.<reason>`;
 *   - `route.refusal.no-capable-account`: `needs` (`image`, `pdf`, `image,pdf`) is worded by `route.need.<need>`;
 *   - `attachment.*` with `names` (#299 batch 3b): each name quoted and joined in the page's language;
 *   - `attachment.refused-kinds`: one sentence per refused kind, joined into `{reasons}`.
 * The built-in account's name in `account` or a list of names is put in the page's language (#507).
 * An unknown value or a missing entry returns null, so the caller shows the stored text instead.
 */
export function expandErrorParams(code: string, params: CodeParams, t: T): CodeParams | null {
  if (code === TASK_ERROR.routeNoCandidateExcluded) {
    const groups: (string | null)[] = [];
    for (const reason of EXCLUSION_REASONS) {
      const accounts = params[reason];
      if (typeof accounts === "string" && accounts !== "") groups.push(lookup(t, `route.exclusion.${reason}`, { accounts: accountNames(accounts, t) }));
    }
    if (groups.length === 0 || groups.includes(null)) return null;
    return { ...params, excluded: groups.join(t("progress.separator")) };
  }
  if (code === TASK_ERROR.routeNoCapableAccount) {
    const needs = typeof params.needs === "string" ? params.needs.split(",") : [];
    if (needs.length === 0 || !needs.every((need) => NEEDS.has(need))) return null;
    const words = needs.map((need) => lookup(t, `route.need.${need}`));
    if (words.includes(null)) return null;
    return { ...params, needs: words.join(t("route.need.separator")), ...(typeof params.accounts === "string" ? { accounts: accountNames(params.accounts, t) } : {}) };
  }
  if (code === TASK_ERROR.attachmentRefusedKinds) return attachmentRefusals(params, t);
  if (code.startsWith("attachment.") && "names" in params) {
    const names = attachmentNames(params.names, t);
    return names === null ? null : { ...params, names };
  }
  return typeof params.account === "string" ? { ...params, account: accountName(params.account, t) } : params;
}

const ATTACHMENT_KINDS = ["image", "pdf", "text"] as const;
const REFUSAL_SUPPORT: ReadonlySet<string> = new Set(ATTACHMENT_REFUSAL_SUPPORT);

/**
 * An attachment `names` param (display names joined by "/", which a display name cannot contain, maybe ending
 * in a `+N` count of names cut for length) quoted and joined in the page's language (#299 batch 3b).
 */
function attachmentNames(value: string | number | undefined, t: T): string | null {
  if (typeof value !== "string" || value === "") return null;
  const parts = value.split("/");
  const words = parts.map((part, i) => i === parts.length - 1 && /^\+\d+$/.test(part)
    ? lookup(t, "attachment.error.more", { count: Number(part.slice(1)) })
    : lookup(t, "attachment.error.name", { name: part }));
  if (words.includes(null)) return null;
  return words.join(t("attachment.error.separator"));
}

/**
 * `attachment.refused-kinds` as `{reasons}`: each refused kind worded by its own one-kind sentence
 * (`error.attachment.unsupported.<kind>` / `error.attachment.support-unknown.<kind>`), the same sentence a
 * one-kind refusal shows. Null when a value is unknown or a sentence is missing.
 */
function attachmentRefusals(params: CodeParams, t: T): CodeParams | null {
  if (typeof params.adapter !== "string") return null;
  const sentences: (string | null)[] = [];
  for (const kind of ATTACHMENT_KINDS) {
    const support = params[kind];
    if (support === undefined) continue;
    if (typeof support !== "string" || !REFUSAL_SUPPORT.has(support)) return null;
    const names = attachmentNames(params[`${kind}Names`], t);
    if (names === null) return null;
    const key = `error.attachment.${support === "unknown" ? "support-unknown" : "unsupported"}.${kind}`;
    sentences.push(lookup(t, key, { adapter: params.adapter, names }));
  }
  if (sentences.length === 0 || sentences.includes(null)) return null;
  return { ...params, reasons: sentences.join(t("attachment.error.sentenceSeparator")) };
}

/** One localisable line: `progress.<code>` when the catalog has it, else the fallback text. */
export function codedText(item: CodedText, t: T): string {
  return (item.code && lookup(t, `progress.${item.code}`, item.params)) || item.text;
}

/** What a running task's progress line carries; `text` is always there. */
export type ProgressLine = { text: string; code?: string; params?: CodeParams; items?: CodedText[] };

/** A route failure as a phrase ("was rate limited"); an unknown reason reads as a plain failure. */
function routeFailure(reason: string | number | undefined, t: T): string {
  return lookup(t, `route.failure.${String(reason)}`) ?? t("route.failure.unknown");
}

/**
 * A progress line in the page's language. A line without a code, or one whose code the catalog does not
 * know, is shown as the daemon wrote it. A list line (`items`) renders each item the same way and joins them.
 */
export function progressText(line: ProgressLine, t: T): string {
  if (!line.code) return line.text;
  const params: CodeParams = { ...line.params };
  // The account switch reuses the route failure phrases the message route line already shows.
  if (line.code === "route.switch") {
    params.reason = routeFailure(line.params?.reason, t);
    for (const key of ["from", "to"]) if (typeof params[key] === "string") params[key] = accountName(params[key], t);
  }
  if (line.items) params.items = line.items.map((item) => codedText(item, t)).join(t("progress.separator"));
  return lookup(t, `progress.${line.code}`, params) ?? line.text;
}
