import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueuedTasks, WorkingAnnouncer, WorkingMessage } from "@/components/WorkingMessage";
import * as hub from "@/lib/hub";
import { I18nProvider, LOCALE_STORAGE_KEY } from "@/lib/i18n";
import type { Message, Task } from "@/lib/types";
import { useTaskActivity } from "@/lib/useTaskActivity";

vi.mock("@/lib/hub", () => ({ getActiveTask: vi.fn() }));
const task: Task = { id: "t1", workspaceId: "w1", messageId: "a", threadId: null, status: "running", error: null };
const stopTask = { states: {}, stop: vi.fn(), handleStopEvent: vi.fn() };
const T0 = new Date("2026-10-21T14:00:00Z").getTime();

beforeEach(() => { vi.useFakeTimers({ now: T0 }); });
afterEach(() => { vi.useRealTimers(); });

const row = (startedAt: number | null, progress = "") => <I18nProvider><WorkingMessage progress={progress} stopTask={stopTask} taskId="t1" startedAt={startedAt} /></I18nProvider>;

describe("working state (#392)", () => {
  it("counts the elapsed time outside the status region", () => {
    render(row(T0 - 12_000));
    expect(screen.getByRole("timer").textContent).toBe("· 12 s");
    act(() => { vi.advanceTimersByTime(53_000); });
    expect(screen.getByRole("timer").textContent).toBe("· 1 min 5 s");
    act(() => { vi.advanceTimersByTime(3_600_000); });
    expect(screen.getByRole("timer").textContent).toBe("· 1 h 1 min");
    expect(screen.getByRole("status").textContent).toBe("Organizing");
  });

  it("puts progress in the status region and shows no time when the start is unknown", () => {
    const { rerender } = render(row(null));
    const status = screen.getByRole("status");
    rerender(row(null, "Reading files"));
    expect(screen.getByRole("status")).toBe(status);
    expect(status.textContent).toBe("Organizing · Reading files");
    expect(screen.queryByRole("timer")).toBeNull();
  });

  it("announces the start and the end in a region that stays mounted", () => {
    const at = (running: boolean) => <I18nProvider><WorkingAnnouncer runningId={running ? "t1" : null} queued={[]} /></I18nProvider>;
    const { container, rerender } = render(at(false));
    const region = container.querySelector('[aria-live="polite"]')!;
    expect(region.textContent).toBe("");
    rerender(at(true));
    expect(region.textContent).toBe("Nema started working");
    rerender(at(false));
    expect(region.textContent).toBe("Nema finished working");
    expect(region.isConnected).toBe(true);
  });

  it("treats a requeued task as ended only when it leaves the queue without running", () => {
    const requeued: Task = { ...task, status: "queued" };
    const at = (runningId: string | null, queued: Task[]) => <I18nProvider><WorkingAnnouncer runningId={runningId} queued={queued} /></I18nProvider>;
    const { container, rerender } = render(at("t1", []));
    const region = container.querySelector('[aria-live="polite"]')!;
    rerender(at(null, [requeued]));
    expect(region.textContent).toBe("");
    rerender(at(null, []));
    expect(region.textContent).toBe("Nema finished working");
    // Another task that runs meanwhile is announced on its own, while the first one still waits.
    rerender(at("t1", []));
    rerender(at(null, [requeued]));
    rerender(at("t2", [requeued]));
    expect(region.textContent).toBe("Nema started working");
    rerender(at(null, [requeued]));
    expect(region.textContent).toBe("Nema finished working");
  });

  it("takes the start from the hub, live and after a reload, and shows none from an older hub", async () => {
    const started = { ...task, startedAt: new Date(T0).toISOString() };
    vi.mocked(hub.getActiveTask).mockResolvedValue({ running: started });
    const { result } = renderHook(() => useTaskActivity("w1", null));
    await act(async () => { await result.current.loadActive(); });
    expect(result.current.startedAt).toBe(T0);
    act(() => result.current.handleTaskEvent({ type: "task.updated", task: { ...started, startedAt: new Date(T0 + 9_000).toISOString() } }));
    expect(result.current.startedAt).toBe(T0 + 9_000);
    act(() => result.current.handleTaskEvent({ type: "task.updated", task }));
    expect(result.current.startedAt).toBeNull();
  });

  it("joins the running task's text from events and the snapshot, and reads once per gap (#482)", async () => {
    const reads: ((snapshot: Awaited<ReturnType<typeof hub.getActiveTask>>) => void)[] = [];
    vi.mocked(hub.getActiveTask).mockReset().mockImplementation(() => new Promise((resolve) => { reads.push(resolve); }));
    const { result } = renderHook(() => useTaskActivity("w1", null));
    const send = (event: Parameters<typeof result.current.handleTaskEvent>[0]) => act(() => result.current.handleTaskEvent(event));
    const write = (start: number, text: string, segment = 0, threadId: string | null = null) => send({ type: "task.output", taskId: "t1", threadId, segment, start, text });
    const answer = (n: number, text?: string, running: Task | null = task) => act(async () => reads[n]!({ running, ...(text ? { output: { taskId: "t1", segment: 0, text } } : {}) }));
    const shows = (text: string | null, count: number) => { expect(result.current.output).toBe(text); expect(reads).toHaveLength(count); };
    // Fragments before the first snapshot, which is too old to reach them: one more read once it settles.
    act(() => void result.current.loadActive());
    write(4, "ef");
    write(0, "other", 9, "thread");
    shows(null, 1);
    await answer(0, "ab");
    shows("ab", 2);
    write(6, "gh");
    await answer(1, "abcdef");
    shows("abcdefgh", 2);
    // The hub names another task: this one stays, its text goes, and the same gap is not read again.
    write(20, "x");
    shows("abcdefgh", 3);
    await answer(2, undefined, { ...task, id: "t2", threadId: "thread" });
    write(21, "y");
    shows(null, 3);
    expect(result.current.runningTask?.id).toBe("t1");
    write(0, "next", 1);
    shows("next", 3);
    // Neither a late fragment nor a snapshot asked for earlier brings back text the hub stopped or a run that ended.
    act(() => void result.current.loadActive());
    send({ type: "task.output", taskId: "t1", threadId: null, stopped: true });
    write(4, "!", 1);
    await answer(3, "stale");
    shows(null, 4);
    send({ type: "task.updated", task: { ...task, status: "done" } });
    write(0, "late", 2);
    send({ type: "task.updated", task });
    shows(null, 4);
    write(0, "again");
    shows("again", 4);
    // A later snapshot without text, as from a hub that stopped while this page was offline.
    act(() => void result.current.loadActive());
    await answer(4);
    shows(null, 5);
    write(0, "text of the earlier run", 1);
    send({ type: "task.updated", task: { ...task, startedAt: new Date(T0).toISOString() } });
    shows(null, 5);
  });

  it("does not go below zero when the browser clock is behind the hub", () => {
    render(row(T0 + 5_000));
    expect(screen.getByRole("timer").textContent).toBe("· 0 s");
  });

  it("animates the bar only when reduced motion is not requested", () => {
    const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");
    const guarded = /@media \(prefers-reduced-motion: no-preference\) \{\s*\.working \.bar2 \{ animation: [^}]*\}\s*\}/;
    expect(css).toMatch(guarded);
    expect(css.replace(guarded, "")).not.toMatch(/animation: working-bar/);
  });
});

describe("queued rows (#449)", () => {
  afterEach(() => localStorage.clear());
  const message = (id: string, content: string, extra: Partial<Message> = {}): Message =>
    ({ id, workspaceId: "w1", role: "user", content, meta: null, taskId: null, createdAt: "2026-10-21T14:00:00Z", editedAt: null, threadId: null, seq: 1, ...extra });
  const messages = [message("a", "first"), message("b", "second"), message("c", "third")];
  const rows = (ids: string[], states: Record<string, "pending" | { error: string }> = {}, list = messages) => (
    <I18nProvider>
      <QueuedTasks tasks={ids.map((id) => ({ ...task, id, messageId: id, status: "queued" }))} messages={list} stopTask={{ ...stopTask, states }} />
      <div className="composer"><textarea aria-label="input" /></div>
    </I18nProvider>
  );
  const names = () => screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));

  it.each([["en", "Cancel: "], ["zh", "取消："], ["ja", "キャンセル："]])("names each Cancel after the start of its message (%s)", (locale, prefix) => {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    const attachments = [{ name: "plan.pdf" }] as Message["attachments"];
    render(rows(["a", "b", "c"], {}, [message("a", "two\n lines"), message("b", "😀".repeat(41)), message("c", "", { attachments })]));
    expect(names()).toEqual([`${prefix}two lines`, `${prefix}${"😀".repeat(40)}…`, `${prefix}plan.pdf`]);
    expect(screen.getByText("plan.pdf", { selector: ".queued-text" })).toBeTruthy();
  });

  it("falls back to a general name when the message is not loaded", () => {
    render(rows(["a"], {}, []));
    expect(names()).toEqual(["Cancel the queued task"]);
  });

  it("moves the focus to the next Cancel, then the one before, then the input", () => {
    const { rerender } = render(rows(["a", "b", "c"]));
    const cancel = (id: string, before: string[]) => {
      const button = screen.getByRole("button", { name: `Cancel: ${messages.find((m) => m.id === id)!.content}` });
      button.focus();
      rerender(rows(before, { [id]: "pending" }));
      expect(document.activeElement).toBe(button);
      rerender(rows(before.filter((x) => x !== id)));
      return document.activeElement?.getAttribute("aria-label");
    };
    expect(cancel("b", ["a", "b", "c"])).toBe("Cancel: third");
    expect(cancel("c", ["a", "c"])).toBe("Cancel: first");
    expect(cancel("a", ["a"])).toBe("input");
  });

  it("leaves the focus alone when it is elsewhere, or when the row starts to run without a cancel", () => {
    const { rerender } = render(rows(["a", "b"], { a: "pending" }));
    screen.getByRole("textbox").focus();
    rerender(rows(["b", "c"]));
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    screen.getByRole("button", { name: "Cancel: second" }).focus();
    rerender(rows(["c"]));
    expect(document.activeElement).toBe(document.body);
  });

  it("gives an error the free width of the row, not that of a short message (#450)", () => {
    render(rows(["a"], { a: { error: "The hub is too old for this action." } }));
    expect(screen.getByRole("alert").parentElement!.className).toBe("queued-item");
    const css = readFileSync(resolve(__dirname, "../app/globals.css"), "utf8");
    expect(css).toMatch(/\.queued-item \{[^}]*grid-template-columns: minmax\(0, auto\) auto minmax\(0, 1fr\);/);
    expect(css).toMatch(/\.queued-item \.error \{ grid-column: 1 \/ -1; \}/);
  });

  it("does not cancel again while stopping, nor by holding Enter", () => {
    stopTask.stop.mockClear();
    render(rows(["a", "b"], { a: "pending" }));
    fireEvent.click(screen.getByRole("button", { name: "Stopping…" }));
    expect(stopTask.stop).not.toHaveBeenCalled();
    const next = screen.getByRole("button", { name: "Cancel: second" });
    expect(fireEvent.keyDown(next, { key: "Enter", repeat: true })).toBe(false);
    expect(fireEvent.keyDown(next, { key: "Enter" })).toBe(true);
  });
});
