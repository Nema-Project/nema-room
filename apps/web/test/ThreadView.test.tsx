import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadView } from "@/components/ThreadView";
import { I18nProvider } from "@/lib/i18n";
import * as hub from "@/lib/hub";
import * as threadUrls from "@/lib/threads";
import type { HubEvent, Message, Thread } from "@/lib/types";
import { FakeEventSource } from "./FakeEventSource";
import { stubResizeObserver } from "./stubResizeObserver";

vi.mock("@/lib/hub", () => ({ attachmentCapabilities: vi.fn(), uploadAttachment: vi.fn(), getThreadMessages: vi.fn(), getActiveTask: vi.fn(), postThreadMessage: vi.fn(), markThreadRead: vi.fn(), getMessage: vi.fn(), getEntry: vi.fn(), getHistory: vi.fn(), getWhy: vi.fn(), listMessages: vi.fn(), listEntries: vi.fn(), listRepos: vi.fn(), editMessage: vi.fn(), listMessageVersions: vi.fn(), withdrawEntry: vi.fn(), cancelTask: vi.fn(), eventsUrl: (id: string) => `http://hub/workspaces/${id}/events` }));
const thread: Thread = { id: "anchor", workspaceId: "w1", title: "Need details", openedBy: "user", replyCount: 1, unread: 1, lastReplyAt: null, createdAt: "2026-10-21T00:00:00Z" };
const msg = (id: string, seq: number, content = id, role: Message["role"] = "user"): Message => ({ id, workspaceId: "w1", role, content, meta: null, taskId: null, createdAt: "2026-10-21T00:00:00Z", editedAt: null, threadId: "anchor", seq });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [msg("r1", 3, "Reply")] });
  vi.mocked(hub.postThreadMessage).mockResolvedValue({ message: msg("r2", 4), task: { id: "task", workspaceId: "w1", messageId: "r2", status: "queued", error: null, threadId: "anchor" } });
  vi.mocked(hub.attachmentCapabilities).mockResolvedValue(null);
});
const mount = (props: Partial<React.ComponentProps<typeof ThreadView>> = {}) => render(<I18nProvider><ThreadView workspaceId="w1" threadId="anchor" {...props} /></I18nProvider>);
describe("ThreadView", () => {
  it("shows the anchor and thread messages", async () => { mount(); expect(await screen.findByText("Pinned question")).toBeTruthy(); expect(screen.getByText("Reply")).toBeTruthy(); });
  it("gives the reply box its own placeholder and name, unlike the main composer (#402)", async () => {
    mount({ floating: true });
    const box = await screen.findByRole("textbox", { name: "Reply in this thread…" });
    expect(box.getAttribute("placeholder")).toBe("Reply in this thread…");
  });
  const running = { id: "task", workspaceId: "w1", messageId: "r1", status: "running" as const, error: null, threadId: "anchor" };

  it("shows live progress in its own thread and ignores main-chat progress", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    mount();
    await screen.findByText("Reply");
    const source = FakeEventSource.forWorkspace("w1")!;
    act(() => {
      source.send({ type: "task.updated", task: { ...running, id: "main", threadId: null } });
      source.send({ type: "task.progress", taskId: "main", threadId: null, text: "Main chat only" });
    });
    expect(screen.queryByText(/Organizing|Main chat only/)).toBeNull();
    act(() => {
      source.send({ type: "task.updated", task: running });
      source.send({ type: "task.progress", taskId: running.id, threadId: running.threadId, text: "Reading thread context" });
    });
    expect(screen.getByText(/Reading thread context/)).toBeTruthy();
    act(() => source.send({ type: "task.updated", task: { ...running, status: "done" } }));
    expect(screen.queryByText(/Organizing|Reading thread context/)).toBeNull();
  });

  it.each([
    ["succeeds", "done" as const],
    ["is stopped", "failed" as const],
  ])("does not announce a requeued task as finished until it runs again and %s", async (_end, end) => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    const { container } = mount();
    await screen.findByText("Reply");
    const region = container.querySelector('.visually-hidden[aria-live="polite"]')!;
    const update = (status: "queued" | "running" | "done" | "failed") =>
      act(async () => FakeEventSource.forWorkspace("w1")!.send({ type: "task.updated", task: { ...running, status } }));
    await update("running");
    await update("queued");
    expect(region.textContent).toBe("");
    await update("running");
    expect(region.textContent).toBe("Nema started working");
    await update(end);
    expect(region.textContent).toBe("Nema finished working");
  });

  it("stops the thread's running task (#396)", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running });
    vi.mocked(hub.cancelTask).mockResolvedValue({ task: null });
    mount({ floating: true });
    await userEvent.click(await screen.findByRole("button", { name: "Stop the current task" }));
    expect(hub.cancelTask).toHaveBeenCalledWith("w1", "task");
    expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
    act(() => FakeEventSource.forWorkspace("w1")!.send({ type: "task.updated", task: { ...running, status: "failed" } }));
    expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull();
  });

  it("offers to cancel again when the snapshot after a reconnect shows that a stopped task was requeued", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running });
    vi.mocked(hub.cancelTask).mockReset().mockResolvedValue({ task: null });
    mount({ floating: true });
    const source = FakeEventSource.forWorkspace("w1")!;
    act(() => source.open());
    await userEvent.click(await screen.findByRole("button", { name: "Stop the current task" }));
    expect(screen.getByRole("button", { name: "Stopping…" })).toBeTruthy();
    vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running: null, queued: [{ ...running, status: "queued" }] });
    await act(async () => source.open());
    expect(screen.getByRole("button", { name: /^Cancel: / })).toBeTruthy();
  });

  it("shows and cancels only its own queued task (#396)", async () => {
    const queued = { ...running, status: "queued" as const };
    vi.mocked(hub.getActiveTask).mockResolvedValueOnce({ running: null, queued: [{ ...queued, id: "main", threadId: null }, queued] });
    vi.mocked(hub.cancelTask).mockReset().mockResolvedValue({ task: { ...queued, status: "failed" } });
    mount({ floating: true });
    await userEvent.click(await screen.findByRole("button", { name: "Cancel: Reply" }));
    expect(vi.mocked(hub.cancelTask).mock.calls).toEqual([["w1", "task"]]);
    expect(screen.queryByText("Queued")).toBeNull();
    // The whole activity area is gone with its last row, so the focus goes to this thread's input (#449).
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Reply in this thread…" }));
  });

  it("says in a strip that it works, has queued tasks and has unread replies (#447)", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running, queued: [{ ...running, id: "next", status: "queued" }] });
    mount({ floating: true, strip: true, active: false });
    const line = () => document.querySelector(".thread-header span")!.textContent;
    await vi.waitFor(() => expect(line()).toBe("Organizing · 1 queued · 1 unread"));
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running: null, queued: [] });
    act(() => {
      const source = FakeEventSource.forWorkspace("w1")!;
      for (const id of [running.id, "next"]) source.send({ type: "task.updated", task: { ...running, id, status: "done" } });
      source.send({ type: "thread.updated", thread: { ...thread, unread: 0 } });
    });
    expect(line()).toBe("1 reply");
  });

  it("shows the active task when opened mid-run and then displays new progress", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running });
    mount({ floating: true });
    expect(await screen.findByText("Organizing")).toBeTruthy();
    act(() => FakeEventSource.forWorkspace("w1")!.send({
      type: "task.progress", taskId: running.id, threadId: running.threadId, text: "Continuing in the thread",
    }));
    expect(screen.getByText(/Continuing in the thread/)).toBeTruthy();
  });

  it("keeps progress received while the active-task snapshot is pending", async () => {
    let resolveSnapshot!: (snapshot: { running: typeof running }) => void;
    vi.mocked(hub.getActiveTask).mockReturnValue(new Promise((resolve) => { resolveSnapshot = resolve; }));
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    mount();
    await screen.findByText("Reply");
    act(() => FakeEventSource.forWorkspace("w1")!.send({
      type: "task.progress", taskId: running.id, threadId: running.threadId, text: "Reading during load",
    }));
    await act(async () => resolveSnapshot({ running }));
    expect(screen.getByText(/Reading during load/)).toBeTruthy();
  });

  it("sends in the thread", async () => { const { container } = mount(); const box = await screen.findByRole("textbox");
    fireEvent.change(box, { target: { value: "more" } });
    // The attachment tray holds a send back while its capabilities read is in flight, and a
    // Shift+Enter landing in that window is dropped, not queued, so wait until the send
    // button enables before pressing it. The keystroke goes through fireEvent like the
    // rest of this suite: userEvent's click-to-focus typing intermittently never lands
    // in CI (activeElement stays BODY, the textarea stays empty), while the composer's
    // Shift+Enter binding itself is covered in Composer.test.
    await vi.waitFor(() => expect((container.querySelector("button.send") as HTMLButtonElement).disabled).toBe(false), { timeout: 10000 });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    await vi.waitFor(() => expect(hub.postThreadMessage).toHaveBeenCalledWith("w1", "anchor", "more", undefined, [], []), { timeout: 10000 }); });
  it("sends attachment ids with a thread reply", async () => {
    vi.mocked(hub.attachmentCapabilities).mockResolvedValue({ adapter: "codex-direct", image: "native", pdf: "native", text: "text" });
    vi.mocked(hub.uploadAttachment).mockResolvedValue({ id: "att9", kind: "text", mime: "text/plain", name: "err.log", size: 5, sha256: "b".repeat(64), messageId: null, status: "staged", deletedAt: null });
    mount();
    await screen.findByText("Pinned question");
    await userEvent.upload(await screen.findByLabelText("Choose files to attach"), new File(["boom\n"], "err.log"));
    const send = screen.getByRole("button", { name: /Send/ }) as HTMLButtonElement;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    await userEvent.click(send);
    expect(hub.postThreadMessage).toHaveBeenCalledWith("w1", "anchor", "", undefined, ["att9"], []);
  });
  it("marks rendered messages read on open with throughSeq", async () => { mount(); await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "anchor", 3)); });
  it("retains an SSE message that arrives while the initial fetch is pending", async () => {
    let finish!: (result: { thread: Thread; anchor: Message; messages: Message[] }) => void;
    vi.mocked(hub.getThreadMessages).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    mount(); await vi.waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const arrival = msg("arrived", 4, "Arrived during loading");
    FakeEventSource.instances[0]!.send({ type: "message.created", message: arrival } satisfies HubEvent);
    await act(async () => finish({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [msg("r1", 3, "Reply")] }));
    expect(await screen.findByText("Arrived during loading")).toBeTruthy();
  });
  it("reloads a standalone thread after reconnect", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    let loads = 0;
    vi.mocked(hub.getThreadMessages).mockImplementation(async () => { loads += 1; return { thread, anchor: msg("anchor", 2, "Pinned question"), messages: [msg("r1", 3, "Reply"), ...(loads > 1 ? [msg("reconnected", 4, "Recovered reply")] : [])] }; });
    mount(); await vi.waitFor(() => expect(hub.getThreadMessages).toHaveBeenCalledTimes(1));
    const source = FakeEventSource.instances[0]!; source.open(); source.open();
    expect(await screen.findByText("Recovered reply")).toBeTruthy();
    expect(hub.getThreadMessages).toHaveBeenCalledTimes(2);
  });
  it("does not repeat a successful acknowledgement for an identical sequence after thread.updated", async () => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    mount(); await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledTimes(1));
    FakeEventSource.instances[0]!.send({ type: "thread.updated", thread: { ...thread, replyCount: 2 } } satisfies HubEvent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hub.markThreadRead).toHaveBeenCalledTimes(1);
  });
  it("retries a failed read acknowledgement after focus returns", async () => {
    vi.mocked(hub.markThreadRead).mockRejectedValueOnce(new Error("temporary")).mockResolvedValue(undefined);
    mount({ floating: true }); await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledTimes(1));
    act(() => window.dispatchEvent(new Event("blur"))); act(() => window.dispatchEvent(new Event("focus")));
    await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledTimes(2));
    expect(hub.markThreadRead).toHaveBeenLastCalledWith("w1", "anchor", 3);
  });
  it("does not acknowledge an unrendered arrival while the window is backgrounded", async () => { vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset(); mount({ floating: true }); await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "anchor", 3)); vi.mocked(hub.markThreadRead).mockClear(); act(() => window.dispatchEvent(new Event("blur"))); FakeEventSource.instances[0]!.send({ type: "message.created", message: msg("r2", 4, "Later") } satisfies HubEvent); expect(hub.markThreadRead).not.toHaveBeenCalledWith("w1", "anchor", 4); act(() => window.dispatchEvent(new Event("focus"))); await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "anchor", 4)); });
  it("opens entry and history chips from the standalone view", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-7", kind: "requirement", status: "active", title: "Feature", body: "", related: [], sourceMessages: [], quotes: [], businessDate: null } as never);
    vi.mocked(hub.getHistory).mockResolvedValue([]); vi.mocked(hub.getWhy).mockResolvedValue([]); vi.mocked(hub.listMessages).mockResolvedValue([]); vi.mocked(hub.listEntries).mockResolvedValue([]); vi.mocked(hub.listRepos).mockResolvedValue([]);
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r1", 3, "Reply", "agent"), meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "update" }], askedQuestion: null } }] });
    mount(); await userEvent.click(await screen.findByRole("button", { name: "History" })); expect(await screen.findByRole("tab", { name: /History/, selected: true })).toBeTruthy(); expect(hub.getHistory).toHaveBeenCalledWith("w1", "R-7");
  });
  it("opens an entry from a standalone message chip", async () => {
    vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-7", kind: "requirement", status: "active", title: "Feature", body: "", related: [], sourceMessages: [], quotes: [], businessDate: null } as never);
    vi.mocked(hub.getHistory).mockResolvedValue([]); vi.mocked(hub.getWhy).mockResolvedValue([]); vi.mocked(hub.listMessages).mockResolvedValue([]); vi.mocked(hub.listEntries).mockResolvedValue([]); vi.mocked(hub.listRepos).mockResolvedValue([]);
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r1", 3, "Reply", "agent"), meta: { changes: [{ entryId: "R-7", kind: "requirement", title: "Feature", op: "add" }], askedQuestion: null } }] });
    mount(); await userEvent.click(await screen.findByRole("button", { name: "Feature" }));
    expect(await screen.findByText("R-7", { selector: ".kid" })).toBeTruthy();
    expect(hub.getEntry).toHaveBeenCalledWith("w1", "R-7");
  });
  it("opens another thread for a quoted source jump", async () => {
    const onOpenThread = vi.fn(); vi.mocked(hub.getMessage).mockResolvedValue({ ...msg("outside", 8), threadId: "other" });
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r1", 3, "Reply", "agent"), meta: { changes: [], askedQuestion: null, quote: { messageId: "outside", role: "user", excerpt: "Quoted source" } } }] });
    mount({ onOpenThread }); await userEvent.click(await screen.findByRole("button", { name: /Quoted source/ })); expect(onOpenThread).toHaveBeenCalledWith("w1", "other", "outside");
  });
  it("scrolls to an already-rendered same-thread quote target", async () => {
    const scroll = vi.fn(); Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    vi.mocked(hub.getMessage).mockResolvedValue(msg("r1", 3, "Reply"));
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r2", 4, "Another reply", "agent"), meta: { changes: [], askedQuestion: null, quote: { messageId: "r1", role: "user", excerpt: "Jump to reply" } } }] });
    mount(); await userEvent.click(await screen.findByRole("button", { name: /Jump to reply/ }));
    expect(scroll).toHaveBeenCalled();
  });
  it("fetches, renders, and scrolls to a same-thread target outside the loaded batch", async () => {
    const scroll = vi.fn(); Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    vi.mocked(hub.getMessage).mockResolvedValue(msg("older", 1, "Older reply"));
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r2", 4, "Another reply", "agent"), meta: { changes: [], askedQuestion: null, quote: { messageId: "older", role: "user", excerpt: "Jump to old reply" } } }] });
    mount(); await userEvent.click(await screen.findByRole("button", { name: /Jump to old reply/ }));
    expect(await screen.findByText("Older reply")).toBeTruthy(); expect(scroll).toHaveBeenCalled();
  });
  it("routes a standalone jump to a main-conversation message", async () => {
    const onOpenMainMessage = vi.fn(); const main = { ...msg("main", 1, "Main message"), threadId: null };
    vi.mocked(hub.getMessage).mockResolvedValue(main);
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r2", 4, "Another reply", "agent"), meta: { changes: [], askedQuestion: null, quote: { messageId: "main", role: "user", excerpt: "Go to main" } } }] });
    mount({ onOpenMainMessage }); await userEvent.click(await screen.findByRole("button", { name: /Go to main/ }));
    expect(onOpenMainMessage).toHaveBeenCalledWith("w1", main);
  });
  it("uses the standalone main-message URL fallback when no desktop callback exists", async () => {
    const main = { ...msg("main", 1, "Main message"), threadId: null };
    const urlBuilder = vi.spyOn(threadUrls, "mainMessageUrl");
    vi.mocked(hub.getMessage).mockResolvedValue(main);
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [{ ...msg("r2", 4, "Another reply", "agent"), meta: { changes: [], askedQuestion: null, quote: { messageId: "main", role: "user", excerpt: "Go to main" } } }] });
    mount();
    await userEvent.click(await screen.findByRole("button", { name: /Go to main/ }));
    expect(urlBuilder).toHaveBeenCalledWith("w1", "main");
    expect(urlBuilder).toHaveReturnedWith("/w/w1#workspace=w1&message=main");
  });
  it.each([ ["main conversation", null, "w1"], ["other thread", "different", "w1"], ["other workspace", "anchor", "w2"] ] as const)("rejects a deep-link target from the %s", async (_label, targetThreadId, targetWorkspaceId) => {
    vi.mocked(hub.getMessage).mockResolvedValue({ ...msg("foreign", 99, "Foreign reply"), workspaceId: targetWorkspaceId, threadId: targetThreadId });
    mount({ focusMessageId: "foreign" });
    await vi.waitFor(() => expect(hub.getMessage).toHaveBeenCalledWith("w1", "foreign"));
    expect(screen.queryByText("Foreign reply")).toBeNull();
    expect(hub.markThreadRead).not.toHaveBeenCalledWith("w1", "anchor", 99);
  });
  it("scrolls each newly selected target in the same mounted thread window", async () => {
    const scroll = vi.fn(); Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread, anchor: msg("anchor", 2, "Pinned question"), messages: [msg("target-a", 3, "Target A"), msg("target-b", 4, "Target B")] });
    const view = render(<I18nProvider><ThreadView workspaceId="w1" threadId="anchor" focusMessageId="target-a" /></I18nProvider>);
    await screen.findByText("Target A");
    await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
    scroll.mockClear();
    view.rerender(<I18nProvider><ThreadView workspaceId="w1" threadId="anchor" focusMessageId="target-b" /></I18nProvider>);
    await vi.waitFor(() => expect(scroll).toHaveBeenCalled());
  });
  /** jsdom does no layout: a 1000px body in a 200px window, in place before the thread loads. */
  const openLong = async (props: Parameters<typeof mount>[0] = {}) => {
    vi.stubGlobal("EventSource", FakeEventSource); FakeEventSource.reset();
    const el = mount(props).container.querySelector<HTMLElement>(".thread-scroll")!;
    let top = 0;
    Object.defineProperties(el, { scrollHeight: { value: 1000 }, clientHeight: { value: 200, writable: true }, scrollTop: { get: () => top, set: (v: number) => { top = Math.min(v, 800); } } });
    await screen.findByText("Reply");
    return { el, scrollTo: (v: number) => { el.scrollTop = v; fireEvent.scroll(el); } };
  };
  const arrive = (id: string, seq: number) => act(() => FakeEventSource.forWorkspace("w1")!.send({ type: "message.created", message: msg(id, seq) }));
  it("opens at the newest message, follows there, and stays put further up (#394)", async () => {
    const { el, scrollTo } = await openLong();
    expect(el.scrollTop).toBe(800);
    scrollTo(750); arrive("r2", 4);
    expect(el.scrollTop).toBe(800);
    scrollTo(100); arrive("r3", 5);
    expect(el.scrollTop).toBe(100);
    fireEvent.click(screen.getByRole("button", { name: "New messages ↓" }));
    expect(el.scrollTop).toBe(800);
    expect(screen.queryByRole("button", { name: "New messages ↓" })).toBeNull();
  });
  it("shows the answer among the messages while Stop stays in the row below (#407)", async () => {
    const { el } = await openLong();
    const send = (event: object) => act(() => FakeEventSource.forWorkspace("w1")!.send(event));
    const write = (threadId: string | null, text: string) => send({ type: "task.output", taskId: "t9", threadId, segment: 0, start: 0, text });
    send({ type: "task.updated", task: { id: "t9", workspaceId: "w1", messageId: "r1", threadId: "anchor", status: "running", error: null } });
    const agents = document.querySelectorAll(".av.ai").length;
    write(null, "elsewhere");
    expect(screen.queryByText("elsewhere")).toBeNull();
    write("anchor", "Writing");
    expect(el.contains(screen.getByText("Writing"))).toBe(true);
    expect(document.querySelectorAll(".av.ai")).toHaveLength(agents);
    expect(el.contains(screen.getByRole("button", { name: "Stop the current task" }))).toBe(false);
  });
  it("shows the user's own message even when its event arrives before the send returns (#394)", async () => {
    vi.mocked(hub.postThreadMessage).mockImplementation(async () => { arrive("r2", 4); return { message: msg("r2", 4), task: null as never }; });
    const { el, scrollTo } = await openLong();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "more" } });
    const send = screen.getByRole<HTMLButtonElement>("button", { name: /Send/ });
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    scrollTo(100); fireEvent.click(send);
    await vi.waitFor(() => expect(el.scrollTop).toBe(800));
  });
  it("keeps following when task rows shrink the message area before the resize is seen (#402)", async () => {
    const resized = stubResizeObserver();
    const { el } = await openLong();
    Object.assign(el, { clientHeight: 74 });
    fireEvent.scroll(el); // the event of the scroll that opened the thread, delivered after the rows appeared
    el.scrollTop = 700;
    act(resized.fire);
    expect(el.scrollTop).toBe(800);
  });
  it("is not pulled down while it scrolls to a requested older message (#394)", async () => {
    vi.mocked(hub.getMessage).mockResolvedValue(msg("old", 1));
    const { el, scrollTo } = await openLong({ focusMessageId: "old" });
    scrollTo(780); arrive("r2", 4);
    expect(el.scrollTop).toBe(780);
  });
  it("has no /thread command in its composer", async () => { mount(); const box = await screen.findByRole("textbox"); await userEvent.type(box, "/thread"); expect(screen.queryByRole("option", { name: /thread/ })).toBeNull(); });
});
