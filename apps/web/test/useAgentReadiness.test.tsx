import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentReadinessResponse, DaemonStatusSnapshot } from "@nema/shared";
import { HubError } from "@/lib/hub";
import { hasFirstReadyMark, writeFirstReadyMark } from "@/lib/agentReadiness";
import { FOCUS_THROTTLE_MS, recheckAgentReadiness, useAgentReadiness, type AgentReadinessDeps } from "@/lib/useAgentReadiness";

const HUB = "http://hub.test";

type Deferred<T> = { promise: Promise<T>; resolve: (value: T) => void; reject: (error: unknown) => void };
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function reply(state: "configured" | "not_signed_in", daemonId = "d_1", connectionId = "c_1"): AgentReadinessResponse {
  return {
    access: "full",
    current: "codex-direct",
    checkedAt: "2026-11-28T00:00:00.000Z",
    daemon: { id: daemonId, connectionId, label: null },
    runtimes: [{ runtime: "codex-direct", state, account: { id: "implicit", implicit: true, authMode: "siwc" } }],
  };
}

const status = (daemonId: string | null, connectionId: string | null, connected = true): DaemonStatusSnapshot => ({ connected, daemonId, connectionId });
const OFFLINE: DaemonStatusSnapshot = { connected: false, daemonId: null, connectionId: null };

/** A fake hub: every readiness call and status snapshot waits until the test answers it. */
function fakeHub(userId = "usr_1") {
  const readiness: Array<{ force: boolean | undefined; answer: Deferred<AgentReadinessResponse> }> = [];
  const snapshots: Array<Deferred<{ connected: boolean; daemonId: string | null; connectionId: string | null }>> = [];
  const deps: AgentReadinessDeps = {
    getAgentReadiness: vi.fn((force?: boolean) => {
      const answer = deferred<AgentReadinessResponse>();
      readiness.push({ force, answer });
      return answer.promise;
    }),
    getDaemonStatus: vi.fn(() => {
      const answer = deferred<{ connected: boolean; daemonId: string | null; connectionId: string | null }>();
      snapshots.push(answer);
      return answer.promise;
    }),
    getMe: vi.fn(async () => ({ userId })),
    hubOrigin: () => HUB,
    now: () => Date.now(),
  };
  return { deps, readiness, snapshots };
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
}

function mount(hub: ReturnType<typeof fakeHub>, initial: DaemonStatusSnapshot | null) {
  return renderHook(({ s }: { s: DaemonStatusSnapshot | null }) => useAgentReadiness(s, hub.deps), { initialProps: { s: initial } });
}

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useAgentReadiness: when it checks", () => {
  it("checks once on page load with a connected daemon, and not while offline or before any status", async () => {
    const offline = fakeHub();
    const a = mount(offline, OFFLINE);
    const none = fakeHub();
    const b = mount(none, null);
    await flush();
    expect(offline.readiness).toHaveLength(0);
    expect(none.readiness).toHaveLength(0);
    expect(a.result.current.overall).toBe("unknown");
    expect(b.result.current.overall).toBe("unknown");

    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    expect(hub.readiness).toHaveLength(1);
    expect(hub.readiness[0]?.force).toBe(false);
    expect(result.current.checking).toBe(true);
    hub.readiness[0]!.answer.resolve(reply("not_signed_in"));
    await flush();
    expect(result.current.overall).toBe("needs_setup");
    expect(result.current.checking).toBe(false);
  });

  it("checks when the daemon connects, when its daemonId changes, and when the same daemon reconnects", async () => {
    const hub = fakeHub();
    const { rerender } = mount(hub, OFFLINE);
    await flush();
    rerender({ s: status("d_1", "c_1") });
    await flush();
    expect(hub.readiness).toHaveLength(1);
    rerender({ s: status("d_1", "c_1") }); // the same connection again: nothing new
    await flush();
    expect(hub.readiness).toHaveLength(1);
    rerender({ s: status("d_2", "c_2") }); // true → true, another daemon
    await flush();
    expect(hub.readiness).toHaveLength(2);
    rerender({ s: status("d_2", "c_3") }); // the same daemon reconnected
    await flush();
    expect(hub.readiness).toHaveLength(3);
  });

  it("throttles focus to one check per 30 s and catches a focus inside the window once, at its end", async () => {
    vi.useFakeTimers();
    const hub = fakeHub();
    mount(hub, status("d_1", "c_1"));
    await flush();
    expect(hub.readiness).toHaveLength(1); // page load
    await act(async () => { vi.advanceTimersByTime(5_000); window.dispatchEvent(new Event("focus")); });
    await act(async () => { vi.advanceTimersByTime(5_000); window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(hub.readiness).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(FOCUS_THROTTLE_MS - 10_000 - 1); });
    expect(hub.readiness).toHaveLength(1);
    await act(async () => { vi.advanceTimersByTime(1); });
    await flush();
    expect(hub.readiness).toHaveLength(2); // one trailing check for two focuses
    await act(async () => { vi.advanceTimersByTime(FOCUS_THROTTLE_MS * 3); });
    await flush();
    expect(hub.readiness).toHaveLength(2); // and only one
    window.dispatchEvent(new Event("focus")); // a full window later: right away
    await flush();
    expect(hub.readiness).toHaveLength(3);
    expect(hub.readiness.every((call) => call.force === false)).toBe(true);
  });

  it("ignores focus while offline", async () => {
    const hub = fakeHub();
    mount(hub, OFFLINE);
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(hub.readiness).toHaveLength(0);
  });

  it("rechecks with force from the button and without it from recheckAgentReadiness()", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    act(() => result.current.recheck());
    await flush();
    expect(hub.readiness[1]?.force).toBe(true);
    act(() => recheckAgentReadiness());
    await flush();
    expect(hub.readiness).toHaveLength(3);
    expect(hub.readiness[2]?.force).toBe(false);
  });
});

describe("useAgentReadiness: which answers count", () => {
  it("drops every reply while no daemonId is confirmed: unknown, no snapshot, no mark", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status(null, null)); // connected, but a status without ids
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(result.current.reply).toBeNull();
    expect(result.current.overall).toBe("unknown");
    expect(hub.snapshots).toHaveLength(0);
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("drops a reply from another connection than the one the status channel names", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured", "d_1", "c_old"));
    await flush();
    expect(result.current.overall).toBe("unknown");
    expect(hub.snapshots).toHaveLength(0);
  });

  it("makes requests in flight stale on a disconnect", async () => {
    const hub = fakeHub();
    const { result, rerender } = mount(hub, status("d_1", "c_1"));
    await flush();
    rerender({ s: OFFLINE });
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(result.current.reply).toBeNull();
    expect(result.current.overall).toBe("unknown");
    expect(hub.snapshots).toHaveLength(0);
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("refreshes on a same-daemon reconnect and drops the old connection's ready even though daemon.id matches", async () => {
    const hub = fakeHub();
    const { result, rerender } = mount(hub, status("d_1", "c_1"));
    await flush();
    rerender({ s: status("d_1", "c_2") });
    await flush();
    expect(hub.readiness).toHaveLength(2);
    hub.readiness[0]!.answer.resolve(reply("configured", "d_1", "c_1"));
    await flush();
    expect(result.current.reply).toBeNull();
    expect(hub.snapshots).toHaveLength(0);
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
    hub.readiness[1]!.answer.resolve(reply("not_signed_in", "d_1", "c_2"));
    await flush();
    expect(result.current.overall).toBe("needs_setup");
  });

  it("drops a direct replacement's old answer and failure alike", async () => {
    const hub = fakeHub();
    const { result, rerender } = mount(hub, status("d_1", "c_1"));
    await flush();
    rerender({ s: status("d_2", "c_2") });
    await flush();
    hub.readiness[0]!.answer.reject(new HubError(503, "daemon offline"));
    hub.readiness[1]!.answer.resolve(reply("not_signed_in", "d_2", "c_2"));
    await flush();
    expect(result.current.failure).toBeNull();
    expect(result.current.overall).toBe("needs_setup");
  });

  it("keeps a newer answer of the same connection over an older one that arrives later", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    act(() => result.current.recheck());
    await flush();
    hub.readiness[1]!.answer.resolve(reply("not_signed_in"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(result.current.overall).toBe("needs_setup");
    expect(hub.snapshots).toHaveLength(0);
  });

  it("reads every failure as unknown", async () => {
    for (const [error, kind] of [
      [new HubError(503, "daemon offline"), "offline"],
      [new HubError(503, "readiness_stale"), "stale"],
      [new HubError(501, "readiness_unsupported"), "unsupported"],
      [new HubError(502, "readiness_daemon_error"), "error"],
      [new TypeError("network"), "error"],
    ] as const) {
      const hub = fakeHub();
      const { result, unmount } = mount(hub, status("d_1", "c_1"));
      await flush();
      hub.readiness[0]!.answer.reject(error);
      await flush();
      expect(result.current.failure).toEqual({ kind });
      expect(result.current.overall).toBe("unknown");
      unmount();
    }
  });
});

describe("useAgentReadiness: the first-run mark (D-4, D-6)", () => {
  it("is written only after a snapshot fetched after the ready reply names the same daemon and connection", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    expect(hub.snapshots).toHaveLength(0); // never asked before the reply
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(result.current.overall).toBe("ready");
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false); // the reply alone is not enough
    expect(hub.snapshots).toHaveLength(1);
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(true);
    expect(result.current.firstReadyDone).toBe(true);
  });

  it("is not written when the snapshot names another connection, even if a (late) status event matched the reply", async () => {
    const hub = fakeHub();
    // The prop holds d_1/c_1 from an event that may have been sent before the reply and arrived late.
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_1", connectionId: "c_2" });
    await flush();
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
    expect(result.current.reply).toBeNull(); // the snapshot says c_1 is no longer current: its ready is void
    expect(result.current.overall).toBe("unknown");
  });

  it("voids the old connection's ready once the snapshot shows it was replaced or went offline, but never a newer cycle's answer", async () => {
    for (const snapshot of [
      { connected: true, daemonId: "d_2", connectionId: "c_9" },
      { connected: false, daemonId: null, connectionId: null },
    ]) {
      localStorage.clear();
      const hub = fakeHub();
      const { result, unmount } = mount(hub, status("d_1", "c_1"));
      await flush();
      hub.readiness[0]!.answer.resolve(reply("configured"));
      await flush();
      expect(result.current.overall).toBe("ready");
      hub.snapshots[0]!.resolve(snapshot);
      await flush();
      expect(result.current.reply).toBeNull();
      expect(result.current.overall).toBe("unknown");
      expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
      unmount();
    }

    // A confirmation of the previous cycle that comes back late does not clear what the new connection answered.
    const hub = fakeHub();
    const { result, rerender } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    rerender({ s: status("d_2", "c_2") });
    await flush();
    hub.readiness[1]!.answer.resolve(reply("not_signed_in", "d_2", "c_2"));
    await flush();
    hub.snapshots[0]?.resolve({ connected: true, daemonId: "d_2", connectionId: "c_2" });
    await flush();
    expect(result.current.overall).toBe("needs_setup");
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("is not written by an old connection's confirmed ready once a replacement took over before the user was known", async () => {
    const hub = fakeHub();
    const me = deferred<{ userId: string }>();
    hub.deps.getMe = vi.fn(() => me.promise);
    const { result, rerender } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    // Whenever the confirming snapshot is asked for, it matches A.
    hub.snapshots[0]?.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    rerender({ s: status("d_2", "c_2") });
    await flush();
    hub.readiness[1]!.answer.resolve(reply("not_signed_in", "d_2", "c_2"));
    await flush();
    expect(result.current.overall).toBe("needs_setup");
    me.resolve({ userId: "usr_1" });
    await flush();
    hub.snapshots[0]?.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
    expect(result.current.firstReadyDone).toBe(false);
  });

  it("is not written by an older ready of the same connection once a newer request answered needs_setup", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(hub.snapshots).toHaveLength(1);
    act(() => result.current.recheck());
    await flush();
    hub.readiness[1]!.answer.resolve(reply("not_signed_in"));
    await flush();
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    expect(result.current.overall).toBe("needs_setup");
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("skips the confirming snapshot when the mark already exists, even if the user is known only after the ready reply", async () => {
    writeFirstReadyMark(HUB, "usr_1");
    const hub = fakeHub();
    const me = deferred<{ userId: string }>();
    hub.deps.getMe = vi.fn(() => me.promise);
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    me.resolve({ userId: "usr_1" });
    await flush();
    expect(hub.deps.getDaemonStatus).toHaveBeenCalledTimes(0);
    expect(result.current.overall).toBe("ready");
    expect(result.current.firstReadyDone).toBe(true);
  });

  it("is not written for an in-flight old daemon's ready after a replacement whose status event has not arrived", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    // The hub replaced d_1 with d_2; the browser has not heard yet, so the old reply still matches its ids.
    hub.readiness[0]!.answer.resolve(reply("configured", "d_1", "c_1"));
    await flush();
    expect(result.current.overall).toBe("ready");
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_2", connectionId: "c_9" });
    await flush();
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("is not written when the snapshot is refused or fails", async () => {
    for (const error of [new HubError(403, "forbidden"), new TypeError("network")]) {
      localStorage.clear();
      const hub = fakeHub();
      const { unmount } = mount(hub, status("d_1", "c_1"));
      await flush();
      hub.readiness[0]!.answer.resolve(reply("configured"));
      await flush();
      hub.snapshots[0]!.reject(error);
      await flush();
      expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
      unmount();
    }
  });

  it("is not written when the connection cycle changed while the snapshot was in flight", async () => {
    const hub = fakeHub();
    const { rerender } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    rerender({ s: OFFLINE });
    await flush();
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("waits for a slow user lookup while the reply stays current, then confirms and writes", async () => {
    const hub = fakeHub();
    const me = deferred<{ userId: string }>();
    hub.deps.getMe = vi.fn(() => me.promise);
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(hub.snapshots).toHaveLength(0); // whose mark it is (and whether it exists) is settled first
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
    me.resolve({ userId: "usr_1" });
    await flush();
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(true);
    expect(result.current.firstReadyDone).toBe(true);
  });

  it("is never written for needs_setup", async () => {
    const hub = fakeHub();
    mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("not_signed_in"));
    await flush();
    expect(hub.snapshots).toHaveLength(0);
    expect(hasFirstReadyMark(HUB, "usr_1")).toBe(false);
  });

  it("belongs to one hub and user: another user does not inherit it", async () => {
    writeFirstReadyMark(HUB, "usr_1");
    const other = fakeHub("usr_2");
    const { result } = mount(other, status("d_1", "c_1"));
    await flush();
    expect(result.current.firstReadyDone).toBe(false);
    const same = fakeHub("usr_1");
    const mine = mount(same, status("d_1", "c_1"));
    await flush();
    expect(mine.result.current.firstReadyDone).toBe(true);
    // A known mark skips the confirming snapshot altogether.
    same.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    expect(same.snapshots).toHaveLength(0);
  });

  it("survives storage that throws", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("configured"));
    await flush();
    hub.snapshots[0]!.resolve({ connected: true, daemonId: "d_1", connectionId: "c_1" });
    await flush();
    expect(result.current.overall).toBe("ready");
    expect(result.current.firstReadyDone).toBe(false);
    expect(() => act(() => { result.current.dismiss(); result.current.dismissForever(); })).not.toThrow();
  });

  it("remembers a dismissal and a 'don't show again' per user", async () => {
    const hub = fakeHub();
    const { result } = mount(hub, status("d_1", "c_1"));
    await flush();
    hub.readiness[0]!.answer.resolve(reply("not_signed_in"));
    await flush();
    expect(result.current.dismissed).toBe(false);
    act(() => result.current.dismiss());
    expect(result.current.dismissed).toBe(true);
    expect(result.current.firstReadyDone).toBe(false);
    act(() => result.current.dismissForever());
    expect(result.current.firstReadyDone).toBe(true);
  });
});
