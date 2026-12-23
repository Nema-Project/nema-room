"use client";

import { useSyncExternalStore } from "react";

/** The key that sends in every composer (#405); the other one of Enter / Shift+Enter adds a line. */
export type SendKey = "shift-enter" | "enter";
export const SEND_KEYS: readonly SendKey[] = ["shift-enter", "enter"];
export const SEND_KEY_STORAGE_KEY = "nema.sendKey";

const listeners = new Set<() => void>();
/** A choice that could not be stored: it still applies until this window reloads. */
let unsaved: SendKey | null = null;

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener); // another window of this browser or desktop app changed it
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function snapshot(): SendKey {
  try {
    return (unsaved ?? localStorage.getItem(SEND_KEY_STORAGE_KEY)) === "enter" ? "enter" : "shift-enter";
  } catch {
    return "shift-enter";
  }
}

export function setSendKey(key: SendKey) {
  try {
    localStorage.setItem(SEND_KEY_STORAGE_KEY, key);
    unsaved = null;
  } catch {
    unsaved = key;
  }
  for (const listener of listeners) listener();
}

export const useSendKey = (): SendKey => useSyncExternalStore(subscribe, snapshot, () => "shift-enter");
