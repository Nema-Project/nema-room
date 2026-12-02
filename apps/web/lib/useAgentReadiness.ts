"use client";

/**
 * First-run agent readiness state for the web (#302 task 6; spec D-4, D-6, D-8). No polling: a check runs on
 * page load, when the daemon connects or its current connection changes (including `true → true` and the same
 * daemon reconnecting), when the window regains focus (throttled to one per 30 s, with one trailing check), and
 * on an explicit recheck.
 *
 * Invariants, each pinned by `test/useAgentReadiness.test.tsx`:
 * - Every connection cycle (a disconnect, or a new `daemonId` or `connectionId`) clears the state and makes every
 *   request in flight stale. Only the latest request of the current cycle is accepted.
 * - A successful reply is accepted only when its `daemon.id` and `daemon.connectionId` equal the newest ids the
 *   browser holds from a status event or snapshot. Without a confirmed `daemonId` every reply is dropped and the
 *   overall state is `unknown`.
 * - The permanent "first-run ready" mark is written only for a `ready` reply whose daemon and connection ids both
 *   match a status snapshot fetched after that reply arrived, while that reply is still the latest request of the
 *   current cycle. Neither the reply alone nor a pushed status event (which may have been sent before the reply
 *   and arrive late) is enough; a failed or refused snapshot writes nothing. A user who already has the mark gets
 *   no snapshot at all.
 * - A snapshot naming another connection, or none, voids the reply it was fetched for: the state reads `unknown`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AgentReadinessResponse, DaemonStatusSnapshot } from "@nema/shared";
import { READINESS_STALE } from "@nema/shared";
import { HubError, LOCAL_HUB_MODE, getAgentReadiness, getDaemonStatus, getMe, hubUrl } from "@/lib/hub";
import {
  currentRow,
  hasFirstReadyMark,
  isDismissed,
  overall as overallOf,
  rememberDismissal,
  writeFirstReadyMark,
  type ReadinessFailure,
  type ReadinessOverall,
} from "@/lib/agentReadiness";

/** Two focus-triggered checks are at least this far apart (D-4). */
export const FOCUS_THROTTLE_MS = 30_000;

type StatusReader = () => Promise<{ connected: boolean; daemonId?: string | null; connectionId?: string | null }>;

export type AgentReadinessDeps = {
  getAgentReadiness: (force?: boolean) => Promise<AgentReadinessResponse>;
  getDaemonStatus: StatusReader;
  getMe: () => Promise<{ userId: string }>;
  /** Which hub the marks belong to. */
  hubOrigin: () => string;
  now: () => number;
};

/** The hub this page talks to: the desktop app's own origin, or the configured hub address. */
export function readinessHubOrigin(): string {
  if (LOCAL_HUB_MODE) return typeof window !== "undefined" ? window.location.origin : "local";
  return hubUrl();
}

// Built on use, not at import: settings import `recheckAgentReadiness` from here without needing the hub client.
const defaultDeps = (): AgentReadinessDeps => ({
  getAgentReadiness,
  getDaemonStatus,
  getMe,
  hubOrigin: readinessHubOrigin,
  now: () => Date.now(),
});

// Rechecks asked for outside the component that owns the hook: settings saves and a desktop sign-in (task 8).
const recheckListeners = new Set<() => void>();

/**
 * Asks every mounted `useAgentReadiness` to check again now (no `force`: the daemon's cache holds only successful
 * `--version` results, so a fresh install is never hidden by it). A no-op when no landing is mounted.
 */
export function recheckAgentReadiness(): void {
  for (const listener of [...recheckListeners]) listener();
}

export type AgentReadinessState = {
  overall: ReadinessOverall;
  /** The accepted reply of the current connection cycle, or null. */
  reply: AgentReadinessResponse | null;
  failure: ReadinessFailure | null;
  checking: boolean;
  /** Whether the permanent first-run mark exists for this hub and user; null until the user is known. */
  firstReadyDone: boolean | null;
  /** Whether the current runtime's `(runtime, state, reason)` was dismissed for now (D-6). */
  dismissed: boolean;
  /** The "Check again" button: bypasses the daemon's `--version` cache. */
  recheck: () => void;
  /** Dismisses the current triple only; any change to it brings the guidance back. */
  dismiss: () => void;
  /** "Don't show again": the same permanent mark a confirmed `ready` writes. */
  dismissForever: () => void;
};

type Identity = { connected: boolean; daemonId: string | null; connectionId: string | null };
/** Connection ids are minted per accepted connection, so the pair names one cycle of a connected daemon. */
type Tagged<T> = T & { daemonId: string | null; connectionId: string | null };

function identityOf(status: DaemonStatusSnapshot | null): Identity | null {
  if (!status) return null;
  return status.connected
    ? { connected: true, daemonId: status.daemonId ?? null, connectionId: status.connectionId ?? null }
    : { connected: false, daemonId: null, connectionId: null };
}

function failureOf(error: unknown): ReadinessFailure {
  if (error instanceof HubError) {
    if (error.status === 501) return { kind: "unsupported" };
    if (error.status === 503) return { kind: error.message === READINESS_STALE ? "stale" : "offline" };
  }
  return { kind: "error" };
}

/**
 * @param status The newest daemon status the page holds, from a `daemon.status` event or a
 *   `GET /api/daemon/status` snapshot; null while none has arrived.
 */
export function useAgentReadiness(status: DaemonStatusSnapshot | null, deps?: Partial<AgentReadinessDeps>): AgentReadinessState {
  // Dependencies are read when a check runs, so a caller passing a fresh object each render restarts nothing.
  const [initialDeps] = useState<AgentReadinessDeps>(() => ({ ...defaultDeps(), ...deps }));
  const depsRef = useRef(initialDeps);
  useEffect(() => {
    depsRef.current = { ...defaultDeps(), ...deps };
  });
  const hubOrigin = deps?.hubOrigin ?? readinessHubOrigin;

  // Every result and pending check is tagged with the connection it was asked under, and a render shows it only
  // while that connection is still the current one. A new cycle therefore hides the old state without a reset.
  const [result, setResult] = useState<Tagged<{ reply: AgentReadinessResponse | null; failure: ReadinessFailure | null }> | null>(null);
  const [pending, setPending] = useState<Tagged<{ request: number }> | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [markTick, setMarkTick] = useState(0);

  const identityRef = useRef<Identity | null | undefined>(undefined);
  const cycleRef = useRef(0);
  const requestRef = useRef(0);
  const lastCheckAtRef = useRef<number | null>(null);
  const trailingRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const userIdRef = useRef<string | null>(null);
  // A "don't show again" click that lands before /me resolves is kept and applied when it does.
  const dismissPendingRef = useRef(false);
  const userLookup = useRef<Promise<string | null> | null>(null);
  const liveRef = useRef(true);

  useEffect(() => {
    liveRef.current = true;
    let live = true;
    const lookup = Promise.resolve().then(() => depsRef.current.getMe()).then((me) => {
      if (!me || typeof me.userId !== "string") return null;
      if (live) {
        userIdRef.current = me.userId;
        setUserId(me.userId);
        if (dismissPendingRef.current) {
          dismissPendingRef.current = false;
          writeFirstReadyMark(depsRef.current.hubOrigin(), me.userId);
          setMarkTick((n) => n + 1);
        }
      }
      return me.userId;
    }).catch(() => null); // without a user there is no key: nothing is read or written, and the mark reads as absent
    userLookup.current = lookup;
    return () => {
      live = false;
      liveRef.current = false;
    };
  }, []);

  /**
   * Writes the mark if a snapshot fetched now names the same daemon and connection as the `ready` reply.
   * `current` is the reply's own validity (mounted, same cycle, still the latest request); it is re-checked after
   * every wait, and the write follows the last check with no wait in between.
   */
  const confirmAndMark = useCallback(async (accepted: AgentReadinessResponse, current: () => boolean) => {
    // Whose mark it is comes first: a user who already has one needs no snapshot, and without a user there is no
    // key to write under. Waiting here is fine while the reply stays current.
    const user = userIdRef.current ?? await userLookup.current;
    if (!user || !current()) return;
    if (hasFirstReadyMark(depsRef.current.hubOrigin(), user)) return;
    let snapshot: Awaited<ReturnType<StatusReader>>;
    try {
      snapshot = await depsRef.current.getDaemonStatus();
    } catch {
      return; // refused (a 403) or failed: no confirmation, no mark
    }
    if (!current()) return;
    if (!snapshot?.connected || snapshot.daemonId !== accepted.daemon.id || snapshot.connectionId !== accepted.daemon.connectionId) {
      // The snapshot is newer than the reply and says its connection is gone (offline or replaced): the page must
      // not keep showing that connection's ready until a status event catches up. `current()` above keeps a late
      // confirmation from touching a newer cycle's or request's result.
      setResult((held) => held && held.reply === accepted ? { ...held, reply: null, failure: null } : held);
      return;
    }
    const origin = depsRef.current.hubOrigin();
    if (hasFirstReadyMark(origin, user)) return;
    writeFirstReadyMark(origin, user);
    setMarkTick((n) => n + 1);
  }, []);

  const check = useCallback((force: boolean) => {
    const identity = identityRef.current;
    if (!identity?.connected) return;
    const cycle = cycleRef.current;
    const request = ++requestRef.current;
    const tag = { daemonId: identity.daemonId, connectionId: identity.connectionId };
    lastCheckAtRef.current = depsRef.current.now();
    setPending({ ...tag, request });
    const current = () => liveRef.current && cycle === cycleRef.current && request === requestRef.current;
    void Promise.resolve().then(() => depsRef.current.getAgentReadiness(force)).then((answer) => {
      if (!current()) return;
      setPending(null);
      const held = identityRef.current;
      // The status channel is the authority on which connection is current (D-4): a reply from any other
      // connection, or any reply before an id is confirmed, is dropped.
      if (!held?.connected || !held.daemonId || !answer?.daemon
        || answer.daemon.id !== held.daemonId || answer.daemon.connectionId !== held.connectionId) {
        setResult({ ...tag, reply: null, failure: null });
        return;
      }
      setResult({ ...tag, reply: answer, failure: null });
      if (overallOf(answer, true) === "ready") void confirmAndMark(answer, current);
    }, (error: unknown) => {
      if (!current()) return;
      setPending(null);
      setResult({ ...tag, reply: null, failure: failureOf(error) });
    });
  }, [confirmAndMark]);

  const clearTrailing = useCallback(() => {
    if (trailingRef.current !== null) clearTimeout(trailingRef.current);
    trailingRef.current = null;
  }, []);

  // Page load, connect, and every change of the current connection start a new cycle.
  const connected = status?.connected ?? null;
  const daemonId = status?.daemonId ?? null;
  const connectionId = status?.connectionId ?? null;
  useEffect(() => {
    const next = identityOf(connected === null ? null : { connected, daemonId, connectionId });
    const prev = identityRef.current;
    identityRef.current = next;
    const same = prev !== undefined && (prev === null ? next === null
      : next !== null && prev.connected === next.connected && prev.daemonId === next.daemonId && prev.connectionId === next.connectionId);
    if (same) return;
    // A new cycle: everything in flight is stale from here on, and the tagged state of the previous cycle no
    // longer matches the props, so nothing of it renders.
    cycleRef.current += 1;
    clearTrailing();
    if (next?.connected) check(false);
  }, [connected, daemonId, connectionId, check, clearTrailing]);

  // Focus: throttled, and a focus inside the window is not lost but checked once when the window ends.
  useEffect(() => {
    const onFocus = () => {
      if (!identityRef.current?.connected) return;
      const last = lastCheckAtRef.current;
      const elapsed = last === null ? Infinity : depsRef.current.now() - last;
      if (elapsed >= FOCUS_THROTTLE_MS) {
        clearTrailing();
        check(false);
        return;
      }
      if (trailingRef.current !== null) return;
      trailingRef.current = setTimeout(() => {
        trailingRef.current = null;
        check(false);
      }, FOCUS_THROTTLE_MS - elapsed);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      clearTrailing();
    };
  }, [check, clearTrailing]);

  useEffect(() => {
    const listener = () => check(false);
    recheckListeners.add(listener);
    return () => { recheckListeners.delete(listener); };
  }, [check]);

  const recheck = useCallback(() => check(true), [check]);

  const live = <T extends Tagged<object>>(tagged: T | null): T | null =>
    tagged && connected === true && tagged.daemonId === daemonId && tagged.connectionId === connectionId ? tagged : null;
  const shown = live(result);
  const reply = shown?.reply ?? null;
  const failure = shown?.failure ?? null;
  const checking = live(pending) !== null;

  // `markTick` re-reads storage after this hook wrote to it.
  const { firstReadyDone, dismissed } = useMemo(() => {
    void markTick;
    const origin = hubOrigin();
    const row = reply ? currentRow(reply) : null;
    return {
      firstReadyDone: userId === null ? null : hasFirstReadyMark(origin, userId),
      dismissed: userId !== null && row !== null && isDismissed(origin, userId, row),
    };
  }, [hubOrigin, reply, userId, markTick]);

  const dismiss = useCallback(() => {
    const user = userIdRef.current;
    const current = reply ? currentRow(reply) : null;
    if (!user || !current) return;
    rememberDismissal(depsRef.current.hubOrigin(), user, current);
    setMarkTick((n) => n + 1);
  }, [reply]);

  const dismissForever = useCallback(() => {
    const user = userIdRef.current;
    if (!user) { dismissPendingRef.current = true; return; }
    writeFirstReadyMark(depsRef.current.hubOrigin(), user);
    setMarkTick((n) => n + 1);
  }, []);

  return {
    overall: overallOf(reply ?? failure, connected === true),
    reply,
    failure,
    checking,
    firstReadyDone,
    dismissed,
    recheck,
    dismiss,
    dismissForever,
  };
}
