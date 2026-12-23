import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkingAnnouncer, WorkingMessage } from "@/components/WorkingMessage";
import * as hub from "@/lib/hub";
import { I18nProvider } from "@/lib/i18n";
import type { Task } from "@/lib/types";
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
