import { MAX_PARAM_LENGTH, type CodeParams } from "@nema/shared";

/**
 * An attachment failure that ends a task (#299 batch 3b): the Chinese sentence stays the fallback text, and the
 * code and flat params let the web word it in the reader's language.
 */
export type AttachmentFailure = { error: string; code: string; params: CodeParams };

/**
 * An attachment's name as a param: its last path segment. Display names are basenames already
 * (`sanitizeAttachmentName`); this keeps a stray path out of stored params even if one ever arrives.
 */
export function nameParam(name: string): string {
  return name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
}

/**
 * Several names as one param, joined by "/" (which a basename cannot contain) so the web can quote each and
 * join them in its own language. Cut at a whole name within the hub's per-param bound; what was cut is
 * counted as a last `+N` item rather than dropped silently.
 */
export function namesParam(names: readonly string[]): string {
  const budget = MAX_PARAM_LENGTH - 16;
  let out = "";
  for (let i = 0; i < names.length; i += 1) {
    const name = nameParam(names[i]!);
    const next = out === "" ? name : `${out}/${name}`;
    if (next.length > budget) return `${out}/+${names.length - i}`;
    out = next;
  }
  return out;
}
