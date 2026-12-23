import { useEffect } from "react";

/** Unsaved edits by target, in this page's memory only: closing an editor, entry or window with Escape loses none. */
export const editDrafts = new Map<string, { base: string; value: string }>();

/** Keeps `value` while the editor is open and it differs from `base`, the text it started from. */
export function useKeepDraft(key: string, open: boolean, base: string, value: string) {
  useEffect(() => {
    if (!open) return;
    if (value === base) editDrafts.delete(key);
    else editDrafts.set(key, { base, value });
  }, [key, open, base, value]);
}
