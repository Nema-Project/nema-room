"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { MentionChip } from "@/components/MentionMenu";
import { getMe, hubUrl } from "@/lib/hub";

// Unsent composer text, kept in this browser per hub, user, workspace and conversation (#444). Confidential
// workspaces too: their rule is that content never reaches another workspace, and the key prevents that.
// Storage can throw (blocked, full): the composer then works as it did without drafts.

/** `lost` names what cannot come back with the text: picked files and the quoted message. */
export type Draft = { text: string; chips: MentionChip[]; lost: string[] };

export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const hubPrefix = () => `nema.draft:${encodeURIComponent(hubUrl())}|`;
export const draftKey = (userId: string, workspaceId: string, threadId = "") =>
  hubPrefix() + [userId, workspaceId, threadId].map(encodeURIComponent).join("|");

/** Cleared workspaces ("" is all of them): a composer still on screen must not write its draft back. */
const cleared = new Set<string>();

function read(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function parse(raw: string | null): Draft | null {
  try {
    const d = JSON.parse(raw ?? "null") as Draft & { at: number };
    const valid = typeof d.text === "string" && Array.isArray(d.chips) && Array.isArray(d.lost) && Date.now() - d.at < DRAFT_MAX_AGE_MS;
    return valid ? { text: d.text, chips: d.chips, lost: d.lost } : null;
  } catch { return null; }
}

function removeWhere(gone: (key: string, userId: string, workspaceId: string) => boolean) {
  try {
    for (const key of Object.keys(localStorage).filter((k) => k.startsWith(hubPrefix()))) {
      const [, userId = "", workspaceId = ""] = key.split("|").map(decodeURIComponent);
      if (gone(key, userId, workspaceId)) localStorage.removeItem(key);
    }
  } catch { /* storage unavailable */ }
}

/** On sign-out (no argument) or when a workspace is deleted. Also forgets its open thread windows. */
export function clearDrafts(workspaceId = "") {
  cleared.add(workspaceId);
  removeWhere((_key, _user, ws) => workspaceId === "" || ws === workspaceId);
  if (workspaceId === "") storeWindows("", []);
}

/** An open thread window, without any content. `front` marks the open one among the docked. */
export type StoredWindow = { workspaceId: string; threadId: string; x: number; y: number; docked: boolean; front: boolean };
const windowsPrefix = () => `nema.windows:${encodeURIComponent(hubUrl())}|`;
const windowKeys = () => Object.keys(sessionStorage).filter((key) => key.startsWith(windowsPrefix()));

export function hasStoredWindows(): boolean {
  try { return windowKeys().length > 0; } catch { return false; }
}

export function readWindows(userId: string): StoredWindow[] {
  try {
    const list = JSON.parse(sessionStorage.getItem(windowsPrefix() + encodeURIComponent(userId)) ?? "[]") as StoredWindow[];
    return list.filter((w) => typeof w.workspaceId === "string" && typeof w.threadId === "string" && Number.isFinite(w.x) && Number.isFinite(w.y));
  } catch { return []; }
}

/** Replaces what this tab remembers for this hub, also another user's windows; an empty list forgets everything. */
export function storeWindows(userId: string, list: StoredWindow[]) {
  const kept = list.filter((w) => !cleared.has("") && !cleared.has(w.workspaceId));
  try {
    for (const key of windowKeys()) sessionStorage.removeItem(key);
    if (kept.length > 0) sessionStorage.setItem(windowsPrefix() + encodeURIComponent(userId), JSON.stringify(kept));
  } catch { /* storage unavailable */ }
}

/** The last record a composer stored or restored, and its exact stored string. */
type Own = { record: string; raw: string | null };

/** Stores a record, or removes the stored draft when the record is empty and that draft is this composer's own. */
function store(key: string, record: string, own: Own) {
  const d = JSON.parse(record) as Draft;
  if (cleared.has("") || cleared.has(decodeURIComponent(key.split("|")[2]!))) return;
  try {
    if (d.text.trim() !== "" || d.lost.length > 0) {
      const raw = JSON.stringify({ ...d, at: Date.now() });
      localStorage.setItem(key, raw);
      own.raw = raw;
    } else if (localStorage.getItem(key) === own.raw) localStorage.removeItem(key);
  } catch { /* storage unavailable */ }
}

/**
 * Keeps one composer's draft. With two windows on one conversation the last edit is what a reload brings back. Text on
 * screen never changes, an untouched composer never writes, and emptying or sending removes only this window's draft.
 */
export function useDraft(workspaceId: string | undefined, threadId: string | undefined, now: Draft, busy: () => boolean, restore: (draft: Draft) => void) {
  const [key, setKey] = useState<string | null>(null);
  const [lost, setLost] = useState<string[]>([]);
  const record = JSON.stringify({ ...now, lost: [...lost, ...now.lost] });
  const latest = useRef({ record, busy, restore });
  useLayoutEffect(() => { latest.current = { record, busy, restore }; });
  const own = useRef<Own>({ record: "", raw: null });

  useEffect(() => {
    if (!workspaceId) return;
    let live = true;
    // Without a known user there is no key, so nothing is read or written.
    void Promise.resolve().then(() => getMe()).then(({ userId }) => {
      const found = draftKey(userId, workspaceId, threadId);
      removeWhere((k, user) => user !== userId || parse(read(k)) === null);
      const load = () => {
        if (!live) return;
        if (latest.current.busy()) return void setTimeout(load, 200);
        const raw = read(found);
        const draft = parse(raw) ?? { text: "", chips: [], lost: [] };
        own.current = { record: JSON.stringify(draft), raw };
        latest.current.restore(draft);
        setLost(draft.lost);
        setKey(found);
      };
      load();
    }).catch(() => {});
    return () => { live = false; };
  }, [workspaceId, threadId]);

  useEffect(() => {
    if (!key || record === own.current.record) return;
    own.current.record = record;
    store(key, record, own.current);
  }, [key, record]);

  /** After a successful send, also when the composer is already gone: only text typed since then stays stored. */
  function markSent(sent: string) {
    setLost([]);
    const d = JSON.parse(latest.current.record) as Draft;
    const text = d.text.startsWith(sent) ? d.text.slice(sent.length).trimStart() : d.text;
    if (key && read(key) === own.current.raw) store(key, JSON.stringify({ ...d, text, lost: [] }), own.current);
  }
  return { lost, dismissLost: () => setLost([]), markSent };
}
