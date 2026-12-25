import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThreadWindows, type ThreadWindowsHandle } from "@/components/ThreadWindows";
import { I18nProvider } from "@/lib/i18n";
import * as hub from "@/lib/hub";
import type { HubEvent, Message, Thread } from "@/lib/types";
import { FakeEventSource } from "./FakeEventSource";

vi.mock("@/lib/hub", () => ({ getThreadMessages: vi.fn(), postThreadMessage: vi.fn(), markThreadRead: vi.fn(), getMessage: vi.fn(), getEntry: vi.fn(), getHistory: vi.fn(async () => []), getWhy: vi.fn(async () => []), listMessages: vi.fn(async () => []), listEntries: vi.fn(async () => []), editMessage: vi.fn(), listMessageVersions: vi.fn(), withdrawEntry: vi.fn(), listSkills: vi.fn(async () => []), searchMentionContext: vi.fn(async () => ({ status: "ok", entries: [{ id: "R-1", kind: "requirement", title: "Export", status: "active" }], attachments: [], threads: [], truncated: false })), eventsUrl: (id: string) => `http://hub/workspaces/${id}/events` }));
const message = (workspaceId: string, threadId: string, id: string, seq: number): Message => ({ id, workspaceId, role: "user", content: id, meta: null, taskId: null, createdAt: "2026-10-21T00:00:00Z", editedAt: null, threadId, seq });
const thread = (workspaceId: string, id: string): Thread => ({ id, workspaceId, title: id, openedBy: "user", replyCount: 1, unread: 1, lastReplyAt: null, createdAt: "2026-10-21T00:00:00Z" });
beforeEach(() => { vi.spyOn(document, "hasFocus").mockReturnValue(true); FakeEventSource.reset(); vi.stubGlobal("EventSource", FakeEventSource); });
afterEach(() => { vi.unstubAllGlobals(); });
function mount() {
  const ref = createRef<ThreadWindowsHandle>();
  render(<I18nProvider><ThreadWindows ref={ref} /></I18nProvider>);
  return ref;
}
describe("ThreadWindows", () => {
  it("loads a cross-workspace target using the requested workspace id", async () => {
    vi.mocked(hub.getThreadMessages).mockResolvedValue({ thread: thread("w2", "t2"), anchor: message("w2", "t2", "t2", 2), messages: [message("w2", "t2", "r2", 7)] });
    const ref = mount();
    act(() => ref.current!.open("w2", "t2"));
    await vi.waitFor(() => expect(hub.getThreadMessages).toHaveBeenCalledWith("w2", "t2"));
    await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w2", "t2", 7));
  });
  it("keeps a background thread unread until it becomes active", async () => {
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3)] }));
    const ref = mount();
    act(() => ref.current!.open("w1", "t1"));
    await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "t1", 3));
    act(() => ref.current!.open("w1", "t2"));
    await vi.waitFor(() => expect(hub.getThreadMessages).toHaveBeenCalledWith("w1", "t2"));
    await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "t2", 3));
    vi.mocked(hub.markThreadRead).mockClear();
    FakeEventSource.forWorkspace("w1")!.send({ type: "message.created", message: message("w1", "t1", "later", 4) } satisfies HubEvent);
    expect(hub.markThreadRead).not.toHaveBeenCalled();
    act(() => ref.current!.focus("w1", "t1"));
    await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "t1", 4));
  });
  it("keeps focus in a child when keyboard focus activates an inactive window", async () => {
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3)] }));
    const ref = mount(); act(() => ref.current!.open("w1", "t1")); act(() => ref.current!.open("w1", "t2"));
    await vi.waitFor(() => expect(document.querySelector('[data-thread-id="t1"] textarea')).toBeTruthy());
    const textarea = document.querySelector('[data-thread-id="t1"] textarea')!;
    const wrapper = textarea.closest(".thread-floating") as HTMLElement;
    const wrapperFocus = vi.spyOn(wrapper, "focus"); wrapperFocus.mockClear();
    const activeElement = vi.spyOn(document, "activeElement", "get").mockReturnValue(textarea);
    act(() => fireEvent.focusIn(textarea));
    await vi.waitFor(() => expect(wrapper.classList.contains("active")).toBe(true));
    expect(wrapperFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textarea);
    activeElement.mockRestore();
  });
  it("keeps a select focused while the click that opens it is inside the window", async () => {
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3)] }));
    const ref = mount();
    act(() => ref.current!.open("w1", "t1"));
    await vi.waitFor(() => expect(document.querySelector('[data-thread-id="t1"] textarea')).toBeTruthy());
    const wrapper = document.querySelector('[data-thread-id="t1"]')!.closest(".thread-floating") as HTMLElement;
    const select = document.createElement("select");
    select.innerHTML = "<option>alpha</option><option>beta</option>";
    wrapper.appendChild(select);
    select.focus();
    const wrapperFocus = vi.spyOn(wrapper, "focus");
    fireEvent.mouseDown(select);
    expect(wrapperFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(select);
    wrapperFocus.mockClear();
    fireEvent.mouseDown(wrapper.querySelector(".thread-drag")!);
    expect(wrapperFocus).toHaveBeenCalled();
  });
  it("stops acknowledging when focus moves outside all floating windows", async () => {
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3)] }));
    const ref = mount(); act(() => ref.current!.open("w1", "t1"));
    await vi.waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "t1", 3));
    vi.mocked(hub.markThreadRead).mockClear();
    fireEvent.pointerDown(document.body);
    FakeEventSource.forWorkspace("w1")!.send({ type: "message.created", message: message("w1", "t1", "outside-focus", 4) } satisfies HubEvent);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(hub.markThreadRead).not.toHaveBeenCalledWith("w1", "t1", 4);
    expect(document.querySelector('[data-thread-id="t1"]')).toBeTruthy();
  });
  it("delivers rapid messages to inactive windows and opens subscriptions per workspace", async () => {
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3)] }));
    const ref = mount(); act(() => ref.current!.open("w1", "t1")); act(() => ref.current!.open("w2", "t2"));
    await vi.waitFor(() => expect(hub.getThreadMessages).toHaveBeenCalledWith("w2", "t2"));
    expect(FakeEventSource.instances.map((source) => source.url)).toEqual(expect.arrayContaining([expect.stringContaining("w1"), expect.stringContaining("w2")]));
    const source = FakeEventSource.forWorkspace("w1")!;
    source.send({ type: "message.created", message: message("w1", "t1", "burst-user", 4) } satisfies HubEvent);
    source.send({ type: "message.created", message: message("w1", "t1", "burst-agent", 5) } satisfies HubEvent);
    source.send({ type: "thread.updated", thread: { ...thread("w1", "t1"), replyCount: 3 } } satisfies HubEvent);
    await vi.waitFor(() => expect(document.querySelector('[data-thread-id="t1"]')?.textContent).toContain("burst-agent"));
    expect(document.querySelector('[data-thread-id="t1"]')?.textContent).toContain("burst-user");
    expect(hub.markThreadRead).not.toHaveBeenCalledWith("w1", "t1", 5);
  });
  it("reloads a floating thread on reconnect without discarding a newer event", async () => {
    let loads = 0;
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => { loads += 1; return { thread: { ...thread(workspaceId, id), replyCount: loads > 1 ? 2 : 1 }, anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3), ...(loads > 1 ? [message(workspaceId, id, "from-reconnect", 4)] : [])] }; });
    const ref = mount(); act(() => ref.current!.open("w1", "t1"));
    await vi.waitFor(() => expect(hub.getThreadMessages).toHaveBeenCalledTimes(1));
    const source = FakeEventSource.forWorkspace("w1")!; source.open(); source.open();
    await vi.waitFor(() => expect(hub.getThreadMessages).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(document.querySelector('[data-thread-id="t1"]')?.textContent).toContain("from-reconnect"));
  });
  it("keeps the active floating window above three overlapping windows", async () => {
    const ref = mount(); act(() => ref.current!.open("w1", "t1")); act(() => ref.current!.open("w1", "t2")); act(() => ref.current!.open("w1", "t3"));
    const first = document.querySelector('[data-thread-id="t1"]')!.closest(".thread-floating") as HTMLElement;
    const third = document.querySelector('[data-thread-id="t3"]')!.closest(".thread-floating") as HTMLElement;
    act(() => ref.current!.focus("w1", "t1"));
    expect(Number(first.style.zIndex)).toBeGreaterThan(Number(third.style.zIndex));
  });
  it("keeps controls inside a small viewport after opening, dragging, and resizing", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 780 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 437 });
    vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [] }));
    const ref = mount();
    act(() => { ref.current!.open("w1", "t1"); ref.current!.open("w1", "t2"); ref.current!.open("w1", "t3"); });
    const assertReachable = () => {
      for (const host of document.querySelectorAll<HTMLElement>(".thread-floating")) {
        const left = Number.parseFloat(host.style.left);
        const top = Number.parseFloat(host.style.top);
        const width = Math.min(520, window.innerWidth - 32);
        const height = Math.min(680, window.innerHeight - 32);
        expect(left).toBeGreaterThanOrEqual(8);
        expect(left + width).toBeLessThanOrEqual(window.innerWidth - 8);
        expect(top).toBeGreaterThanOrEqual(8);
        expect(top + height).toBeLessThanOrEqual(window.innerHeight - 8);
        expect(top + 44).toBeLessThanOrEqual(window.innerHeight);
        expect(host.querySelector(".thread-header button")).toBeTruthy();
      }
    };
    assertReachable();
    const third = document.querySelector('[data-window-id="w1:t3"]')!;
    const dragHandle = third.querySelector(".thread-drag")!;
    fireEvent.pointerDown(dragHandle, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(dragHandle, { pointerId: 1, clientX: -1000, clientY: -1000 });
    fireEvent.pointerUp(dragHandle, { pointerId: 1 });
    assertReachable();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 300 });
    fireEvent(window, new Event("resize"));
    assertReachable();
  });
  describe("Escape", () => {
    const openThread = async () => {
      vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [] }));
      const ref = mount();
      act(() => ref.current!.open("w1", "t1"));
      const input = document.querySelector<HTMLTextAreaElement>(".composer textarea")!;
      await waitFor(() => expect(input.disabled).toBe(false));
      return input;
    };
    const host = () => document.querySelector<HTMLElement>(".thread-floating");
    it.each([["/", "/dia"], ["@", "@R-1"]])("closes only the %s menu and keeps the draft; the next one closes the window", async (_menu, typed) => {
      const input = await openThread();
      await userEvent.type(input, `draft\n${typed}`);
      await screen.findByRole("listbox");
      await userEvent.keyboard("{Escape}");
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(host()).toBeTruthy();
      expect(input.value).toBe(`draft\n${typed}`);
      await userEvent.keyboard("{Escape}");
      expect(host()).toBeNull();
    });
    it.each([["isComposing", { isComposing: true }], ["keyCode 229", { keyCode: 229 }]])("does not close the window when it cancels an IME composition (%s)", async (_name, init) => {
      const input = await openThread();
      fireEvent.keyDown(input, { key: "Escape", ...init });
      expect(host()).toBeTruthy();
      fireEvent.keyDown(input, { key: "Escape" });
      expect(host()).toBeNull();
    });
    it.each(["the editor", "the window"])("cancels a message edit first and keeps its text, with focus on %s", async (focus) => {
      await openThread();
      await userEvent.click(screen.getByRole("button", { name: "Edit" }));
      const box = document.querySelector<HTMLTextAreaElement>(".editbox textarea")!;
      await userEvent.type(box, " more");
      fireEvent.keyDown(box, { key: "Escape", isComposing: true });
      expect(box.isConnected).toBe(true);
      if (focus === "the window") act(() => host()!.focus());
      await userEvent.keyboard("{Escape}");
      expect(document.querySelector(".editbox")).toBeNull();
      expect(host()).toBeTruthy();
      await userEvent.click(screen.getByRole("button", { name: "Continue editing" }));
      expect(document.querySelector<HTMLTextAreaElement>(".editbox textarea")!.value).toBe("t1 more");
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
      fireEvent.keyDown(host()!, { key: "Escape" });
      expect(host()).toBeNull();
    });
    it("closes the entry form, then the entry, then the window, and keeps the form's text", async () => {
      vi.mocked(hub.getEntry).mockResolvedValue({ id: "R-1", kind: "requirement", title: "Export", status: "active", businessDate: null, tags: [], related: [], sourceMessages: [], body: "", basis: null, ingestedAt: null, confirmedAt: null, confirmedRevision: null, sourceRefs: [], quotes: [] });
      await openThread();
      const reply = { ...message("w1", "t1", "a1", 3), role: "agent" as const, meta: { changes: [{ entryId: "R-1", op: "update", kind: "requirement", title: "Export" }], askedQuestion: null } } as Message;
      act(() => FakeEventSource.forWorkspace("w1")!.send({ type: "message.created", message: reply } satisfies HubEvent));
      await userEvent.click(await screen.findByRole("button", { name: "Export" }));
      const entry = () => document.querySelector<HTMLElement>(".thread-entry");
      await userEvent.click(await within(entry()!).findByRole("button", { name: "Edit" }));
      await userEvent.type(screen.getByLabelText("Title"), " all{Escape}");
      await userEvent.click(within(entry()!).getByRole("button", { name: "Continue editing" }));
      expect(screen.getByLabelText<HTMLInputElement>("Title").value).toBe("Export all");
      await userEvent.keyboard("{Escape}{Escape}");
      expect(entry()).toBeNull();
      expect(host()).toBeTruthy();
      await userEvent.keyboard("{Escape}");
      expect(host()).toBeNull();
    });
    it("leaves the window open while a dialog inside it is open, even with focus on the window", async () => {
      await openThread();
      const dialog = document.createElement("div");
      dialog.setAttribute("aria-modal", "true");
      host()!.append(dialog);
      fireEvent.keyDown(host()!, { key: "Escape" });
      expect(host()).toBeTruthy();
      dialog.remove();
      fireEvent.keyDown(host()!, { key: "Escape" });
      expect(host()).toBeNull();
    });
  });
  describe("docking over the knowledge column (#402)", () => {
    const column = Object.assign(document.createElement("div"), { className: "know-col" });
    const setViewport = (innerWidth: number, innerHeight: number) => Object.defineProperties(window, { innerWidth: { configurable: true, value: innerWidth }, innerHeight: { configurable: true, value: innerHeight } });
    const setColumn = (left: number, width: number) => { column.getBoundingClientRect = () => new DOMRect(left, 0, width, 900); };
    const host = (id: string) => document.querySelector<HTMLElement>(`[data-window-id="w1:${id}"]`)!;
    const box = (id: string) => { const { left, top, width, height } = host(id).style; return [left, top, width, height].map((v) => v === "" ? null : Number.parseFloat(v)); };
    beforeEach(() => {
      setViewport(1440, 900);
      setColumn(1060, 380);
      document.body.append(column);
      vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [] }));
    });
    afterEach(() => column.remove());
    it("opens inside the column, keeps a strip of the others, and follows the column", async () => {
      const ref = mount();
      act(() => { ref.current!.open("w1", "t1"); ref.current!.open("w1", "t2"); });
      expect(box("t1")).toEqual([1065, 220, 375, 44]);
      expect(box("t2")).toEqual([1065, 264, 375, 636]);
      act(() => ref.current!.focus("w1", "t1"));
      setColumn(880, 560);
      fireEvent(window, new Event("resize"));
      expect(box("t1")).toEqual([885, 220, 555, 636]);
      fireEvent.pointerDown(host("t2"));
      expect(box("t2")).toEqual([885, 856, 555, 44]); // does not move under the pointer
      fireEvent.pointerUp(host("t2"));
      await vi.waitFor(() => expect(box("t2")).toEqual([885, 264, 555, 636]));
    });
    it("closes the open docked window, then the strip, and no dragged one (#473)", async () => {
      const ref = mount();
      act(() => { for (const id of ["t1", "t2", "t3"]) ref.current!.open("w1", id); });
      const bar = host("t3").querySelector(".thread-drag")!;
      fireEvent.pointerDown(bar, { clientX: 1200, clientY: 300 });
      fireEvent.pointerMove(bar, { clientX: 700, clientY: 200 });
      fireEvent.pointerUp(bar);
      await act(async () => { await new Promise((r) => setTimeout(r)); }); // the press ends after the click
      act(() => ref.current!.focus("w1", "t1"));
      act(() => ref.current!.fold());
      const close = () => { let closed; act(() => { closed = ref.current!.closeDocked(); }); return [closed, ...["t1", "t2", "t3"].filter((id) => host(id))]; };
      expect([close(), close(), close()]).toEqual([[true, "t2", "t3"], [true, "t3"], [false, "t3"]]);
    });
    const covers = (id: string, x: number, y: number) => { const [left, top, width, height] = box(id); return x >= left! && x <= left! + (width ?? 520) && y >= top! && y <= top! + (height ?? window.innerHeight - 32); };
    const topmost = (ids: string[], x: number, y: number) => ids.filter((id) => covers(id, x, y)).sort((a, b) => Number(host(b).style.zIndex) - Number(host(a).style.zIndex))[0];
    const reachable = (ids: string[]) => ids.filter((id) => Array.from({ length: 120 }, (_, i) => i * 12).some((x) => topmost(ids, x, box(id)[1]! + 18) === id));
    it.each([[2, 900], [3, 900], [2, 440], [3, 440], [3, 620]])("keeps every header reachable with %i windows after shrinking to height %i", (count, height) => {
      const ids = ["t1", "t2", "t3"].slice(0, count), ref = mount();
      act(() => ids.forEach((id) => ref.current!.open("w1", id)));
      setViewport(height < 900 ? 1000 : 1440, height);
      setColumn(window.innerWidth - 380, 380);
      fireEvent(window, new Event("resize"));
      for (const id of [...ids, "t1"]) {
        act(() => ref.current!.focus("w1", id));
        expect(reachable(ids)).toEqual(ids);
        expect(box(id)[3] ?? 440).toBeGreaterThanOrEqual(440);
      }
    });
    it("floats at its free size once dragged, but not on a plain click", () => {
      const ref = mount();
      act(() => ref.current!.open("w1", "t1"));
      const handle = host("t1").querySelector(".thread-drag")!;
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 1100, clientY: 230 });
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 1101, clientY: 230 });
      expect(box("t1")).toEqual([1065, 220, 375, 680]);
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 700, clientY: 130 });
      expect(box("t1")).toEqual([665, 120, null, null]);
    });
    it.each([["is collapsed", 1440, 12], ["is a drawer", 899, 380]])("floats when the column %s", (_name, innerWidth, width) => {
      setViewport(innerWidth, 900);
      setColumn(innerWidth - width, width);
      const ref = mount();
      act(() => ref.current!.open("w1", "t1"));
      expect(box("t1")).toEqual([innerWidth - 520 - 24, 196, null, null]);
    });
    describe("with an entry open and little height (#446)", () => {
      const frame = document.createElement("div");
      const setEntry = async (open: boolean) => { frame.className = open ? "frame entry-open" : "frame"; await act(async () => {}); };
      const press = async (element: Element) => { fireEvent.pointerDown(element); fireEvent.pointerUp(element); await act(() => new Promise((resolve) => setTimeout(resolve, 5))); };
      const heights = () => ["t1", "t2"].map((id) => box(id)[3]);
      beforeEach(async () => { setViewport(1280, 720); document.body.append(frame); frame.append(column); column.getBoundingClientRect = () => new DOMRect(720, 0, 560, 720); await setEntry(false); });
      afterEach(() => { frame.remove(); column.replaceChildren(); });
      it("folds to strips when the user turns to the column, and not for a press elsewhere", async () => {
        const ref = mount(), content = Object.assign(document.createElement("aside"), { className: "know", innerHTML: "<button></button>" });
        column.replaceChildren(content);
        act(() => { ref.current!.open("w1", "t1"); ref.current!.open("w1", "t2"); });
        const input = await waitFor(() => host("t1").querySelector("textarea")!);
        fireEvent.change(input, { target: { value: "draft" } });
        await press(content);
        expect(heights()).toEqual([44, 556]); // the plain list
        act(() => ref.current!.fold());
        await setEntry(true);
        expect([box("t1"), box("t2")]).toEqual([[725, 632, 555, 44], [725, 676, 555, 44]]);
        fireEvent.pointerDown(host("t1"));
        expect(heights()).toEqual([44, 44]); // not under the pointer
        await press(host("t1"));
        expect(heights()).toEqual([556, 44]);
        await press(document.body);
        await press(column); // its edge, where the resize handle is
        expect(heights()).toEqual([556, 44]);
        fireEvent.pointerDown(content);
        expect(heights()).toEqual([556, 44]); // the click still lands on what was visible
        await press(content);
        expect(heights()).toEqual([44, 44]);
        act(() => host("t1").querySelector("textarea")!.focus());
        expect(heights()).toEqual([556, 44]);
        act(() => content.querySelector("button")!.focus());
        expect(heights()).toEqual([44, 44]);
        expect(host("t1").querySelector("textarea")).toBe(input);
        expect(input.value).toBe("draft");
        await setEntry(false);
        expect(heights()).toEqual([44, 556]);
      });
      it("reserves room in the column for what covers it, and none without a docked thread (#464)", async () => {
        const room = () => column.style.getPropertyValue("--docked-threads");
        await setEntry(true);
        const ref = mount();
        expect(room()).toBe("");
        act(() => { ref.current!.open("w1", "t1"); ref.current!.open("w1", "t2"); });
        expect(room()).toBe("88px");
        act(() => ref.current!.fold());
        expect(room()).toBe("88px");
        const handle = host("t2").querySelector(".thread-drag")!;
        fireEvent.pointerDown(handle, { pointerId: 1, clientX: 800, clientY: 690 });
        fireEvent.pointerMove(handle, { pointerId: 1, clientX: 400, clientY: 90 });
        fireEvent.pointerUp(handle, { pointerId: 1 });
        await waitFor(() => expect(room()).toBe("44px"));
        fireEvent.click(within(host("t1")).getByRole("button", { name: "Close" }));
        expect(room()).toBe("");
      });
      it("opens a thread at once when asked for, and leaves a folded one unread", async () => {
        vi.mocked(hub.getThreadMessages).mockImplementation(async (workspaceId, id) => ({ thread: thread(workspaceId, id), anchor: message(workspaceId, id, id, 2), messages: [message(workspaceId, id, `${id}-reply`, 3)] }));
        await setEntry(true);
        const ref = mount();
        act(() => ref.current!.open("w1", "t1"));
        expect(box("t1")[3]).toBe(600);
        await waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "t1", 3));
        act(() => ref.current!.fold());
        expect(box("t1")[3]).toBe(44);
        vi.mocked(hub.markThreadRead).mockClear();
        act(() => FakeEventSource.forWorkspace("w1")!.send({ type: "message.created", message: message("w1", "t1", "later", 4) }));
        expect(hub.markThreadRead).not.toHaveBeenCalled();
        act(() => ref.current!.open("w1", "t1"));
        expect(box("t1")[3]).toBe(600);
        await waitFor(() => expect(hub.markThreadRead).toHaveBeenCalledWith("w1", "t1", 4));
      });
      it("leaves the windows open when the entry keeps enough height", async () => {
        setViewport(1280, 1100);
        column.getBoundingClientRect = () => new DOMRect(720, 0, 560, 1100);
        await setEntry(true);
        const ref = mount();
        act(() => ref.current!.open("w1", "t1"));
        expect(box("t1")).toEqual([725, 420, 555, 680]);
        expect(column.style.getPropertyValue("--docked-threads")).toBe("680px");
      });
    });
  });
});
