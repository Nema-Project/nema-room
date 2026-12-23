import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ThreadWindowsProvider, useThreadWindows } from "@/components/ThreadWindowsProvider";
import { clearDrafts, hasStoredWindows, storeWindows } from "@/lib/drafts";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";
import { FakeEventSource } from "./FakeEventSource";

vi.mock("@/lib/hub", () => ({ hubUrl: () => "http://hub.test", getMe: vi.fn(), getThreadMessages: vi.fn(), markThreadRead: vi.fn(), listSkills: vi.fn(async () => []), eventsUrl: (id: string) => `http://hub/workspaces/${id}/events` }));
const stored = (threadId: string, more = {}) => ({ workspaceId: "w1", threadId, x: 0, y: 0, docked: true, front: false, ...more });
const ids = () => [...document.querySelectorAll<HTMLElement>(".thread-floating")].map((e) => e.dataset.windowId);
const host = (id: string) => document.querySelector<HTMLElement>(`[data-window-id="w1:${id}"]`)!;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));
const column = Object.assign(document.createElement("div"), { className: "know-col" });
column.getBoundingClientRect = () => new DOMRect(1060, 0, 380, 900);
let unmount = () => {};
function Opener() {
  const { open } = useThreadWindows();
  return <><button onClick={() => open("w1", "t3")}>open t3</button><input aria-label="chat" /></>;
}
function load() {
  unmount();
  ({ unmount } = render(<I18nProvider><ThreadWindowsProvider><Opener /></ThreadWindowsProvider></I18nProvider>));
}
const leave = () => fireEvent(window, new Event("pagehide"));
beforeEach(async () => {
  await import("@/components/ThreadWindows"); // so that its load time is not part of a test
  Object.defineProperties(window, { innerWidth: { configurable: true, value: 1440 }, innerHeight: { configurable: true, value: 900 } });
  document.body.append(column);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  FakeEventSource.reset(); vi.stubGlobal("EventSource", FakeEventSource);
  vi.mocked(hub.getMe).mockResolvedValue({ userId: "u1", displayName: null });
  vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => {
    if (id === "gone") throw Object.assign(new Error("gone"), { status: 404 });
    if (id === "down") throw Object.assign(new Error("down"), { status: 503 });
    const message = { id, workspaceId, role: "user" as const, content: id, meta: null, taskId: null, createdAt: "2026-10-21T00:00:00Z", editedAt: null, threadId: id, seq: 3 };
    return { thread: { id, workspaceId, title: id, openedBy: "user", replyCount: 1, unread: 1, lastReplyAt: null, createdAt: "2026-10-21T00:00:00Z" }, anchor: message, messages: [{ ...message, id: `${id}-r` }] };
  });
});
afterEach(() => { unmount(); unmount = () => {}; column.remove(); sessionStorage.clear(); vi.mocked(hub.markThreadRead).mockReset(); vi.unstubAllGlobals(); });

it("brings the windows back as they were, without focus or a read mark, and drops missing threads", async () => {
  storeWindows("u1", [stored("t1", { front: true }), stored("gone"), stored("down"), stored("t2", { docked: false, x: 5000, y: 100 })]);
  load();
  screen.getByLabelText("chat").focus();
  await settle();
  expect(ids()).toEqual(["w1:t1", "w1:down", "w1:t2"]);
  expect([host("t1"), host("down")].map((e) => e.classList.contains("strip"))).toEqual([false, true]);
  expect([host("t2").style.left, host("t2").style.top]).toEqual(["912px", "100px"]); // back inside the viewport
  expect(document.activeElement).toBe(screen.getByLabelText("chat"));
  expect(hub.markThreadRead).not.toHaveBeenCalled();
  expect(hasStoredWindows()).toBe(false); // a duplicated tab finds nothing
  leave(); load(); await settle();
  expect(ids()).toEqual(["w1:t1", "w1:down", "w1:t2"]);
  expect(host("t1").classList.contains("strip")).toBe(false);
});
it("starts as strips while an entry needs the height", async () => {
  column.append(Object.assign(document.createElement("div"), { className: "drawer" }));
  storeWindows("u1", [stored("t1", { front: true }), stored("t2")]);
  load(); await settle();
  expect(["t1", "t2"].map((id) => host(id).classList.contains("strip"))).toEqual([true, true]);
  column.replaceChildren();
});
it("keeps a thread opened meanwhile in front, and what is stored if the page is left too early", async () => {
  let answer!: (me: { userId: string; displayName: null }) => void;
  vi.mocked(hub.getMe).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  storeWindows("u1", [stored("t1", { front: true })]);
  load(); await settle();
  fireEvent.click(screen.getByText("open t3")); await settle();
  leave();
  expect(hasStoredWindows()).toBe(true);
  answer({ userId: "u1", displayName: null }); await settle();
  expect(ids()).toEqual(["w1:t1", "w1:t3"]);
  expect(host("t3").classList.contains("active")).toBe(true);
});
it.each([["below 900px", 899, "u1"], ["for another user", 1440, "u2"]])("opens nothing %s", async (_name, innerWidth, userId) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: innerWidth });
  storeWindows(userId, [stored("t1")]);
  load(); await settle();
  expect(ids()).toEqual([]);
  expect(hasStoredWindows()).toBe(false);
});
it("leaves a thread's own page alone, and keeps the windows for later", async () => {
  window.history.replaceState(null, "", "/w/w1/t/t1");
  storeWindows("u1", [stored("t2")]);
  load(); await settle(); leave();
  window.history.replaceState(null, "", "/");
  expect(ids()).toEqual([]);
  expect(hasStoredWindows()).toBe(true);
});
// Last: sign-out blocks storing for the rest of the page's life, here the rest of this file.
it("does not remember a deleted workspace, or anything after sign-out", async () => {
  storeWindows("u1", [stored("t1"), stored("t2", { workspaceId: "w2" })]);
  load(); await settle();
  clearDrafts("w2"); leave();
  load(); await settle();
  expect(ids()).toEqual(["w1:t1"]);
  leave(); clearDrafts();
  expect(hasStoredWindows()).toBe(false);
  leave();
  expect(hasStoredWindows()).toBe(false);
});
