"use client";

import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { HUB_ERROR } from "@nema/shared";
import { hubErrorText } from "@/lib/errorText";
import { cancelTask } from "@/lib/hub";
import { useT } from "@/lib/i18n";
import type { HubEvent, Task } from "@/lib/types";
import type { QueueSnapshot } from "@/lib/useTaskActivity";

/** A 409 `task.not-cancellable` can be the short gap between claim and assignment (#395), so it is tried again. */
const NOT_CANCELLABLE_RETRIES = 2;
const NOT_CANCELLABLE_RETRY_MS = 400;

/** A number is when the hub accepted the stop (`performance.now()`). */
type StopState = "pending" | number | { error: string };
export type StopTask = ReturnType<typeof useStopTask>;

/**
 * Owns the cancel requests of one conversation, by task id, so a request and its "Stopping…" state survive
 * the task moving from the waiting row to the running row (#396). `onFinished` gets a task the hub already ended.
 */
export function useStopTask(workspaceId: string, snapshot: QueueSnapshot | null, onFinished: (task: Task) => void) {
  const t = useT();
  const [states, setStates] = useState<Record<string, StopState | undefined>>({});
  const [seen, setSeen] = useState(snapshot);
  if (snapshot && snapshot !== seen) {
    setSeen(snapshot);
    // Its requeue event can be missed while the stream is down. A snapshot asked for before the stop was accepted proves nothing.
    const requeued = snapshot.queued.filter(({ id }) => {
      const state = states[id];
      return typeof state === "number" && state < snapshot.requestedAt;
    });
    if (requeued.length > 0) setStates({ ...states, ...Object.fromEntries(requeued.map(({ id }) => [id, undefined])) });
  }

  async function stop(taskId: string) {
    const set = (state: StopState) => setStates((cur) => ({ ...cur, [taskId]: state }));
    set("pending");
    for (let attempt = 0; ; attempt++) {
      try {
        const { task } = await cancelTask(workspaceId, taskId);
        set(performance.now());
        if (task?.status === "done" || task?.status === "failed") onFinished(task);
        return;
      } catch (e) {
        if ((e as { code?: unknown }).code !== HUB_ERROR.taskNotCancellable || attempt >= NOT_CANCELLABLE_RETRIES) {
          // `daemon.no-cancel` and `task.not-cancellable` have localised texts (error.<code>).
          return set({ error: hubErrorText(e, t) });
        }
        await new Promise((resolve) => setTimeout(resolve, NOT_CANCELLABLE_RETRY_MS));
      }
    }
  }

  /** A task that is queued again after an accepted stop can be stopped again. */
  const handleStopEvent = useCallback((e: HubEvent) => {
    if (e.type !== "task.updated" || e.task.status !== "queued") return;
    setStates((cur) => (typeof cur[e.task.id] === "number" ? { ...cur, [e.task.id]: undefined } : cur));
  }, []);

  return { states, stop, handleStopEvent };
}

/** Enough of the message to tell queued tasks apart by ear. */
const SUBJECT_LENGTH = 40;

export function shortSubject(subject: string): string {
  const chars = Array.from(subject.replace(/\s+/g, " ").trim());
  return chars.length > SUBJECT_LENGTH ? `${chars.slice(0, SUBJECT_LENGTH).join("")}…` : chars.join("");
}

/** Focus moves to the next Cancel of the queued list, else the one before, else the input of the same conversation. */
function focusAfterCancel(button: HTMLElement) {
  const cancels = [...(button.closest(".msg")?.querySelectorAll<HTMLElement>(".working button") ?? [])];
  const at = cancels.indexOf(button);
  let target: HTMLElement | null = cancels[at + 1] ?? cancels[at - 1] ?? null;
  for (let el = button.parentElement; el && !target; el = el.parentElement) target = el.querySelector<HTMLElement>(".composer textarea");
  target?.focus();
}

/**
 * Stops the task on its activity row; reads "Stopping…" until the task's end removes the row (#396).
 * A queued task's button is named after `subject`, the text of its message (#449).
 */
export function StopTaskButton({ stopTask, taskId, queued = false, subject = "" }: { stopTask: StopTask; taskId: string; queued?: boolean; subject?: string }) {
  const t = useT();
  const ref = useRef<HTMLButtonElement>(null);
  // The cleanup runs while the row is still in the document, also when the whole list goes with its last row.
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (queued && button?.getAttribute("aria-disabled") === "true" && button === document.activeElement) focusAfterCancel(button);
    };
  }, [queued]);
  const text = shortSubject(subject);
  const label = !queued ? t("chat.stopLabel") : text ? t("chat.cancelQueuedMessageLabel", { text }) : t("chat.cancelQueuedLabel");
  const state = stopTask.states[taskId];
  const stopping = state === "pending" || typeof state === "number";
  return <>
    <button
      ref={ref}
      type="button"
      className="chip"
      // `disabled` would drop the keyboard focus, which has to move on when the queued row goes.
      disabled={stopping && !queued}
      aria-disabled={(stopping && queued) || undefined}
      aria-label={stopping ? undefined : label}
      // Holding Enter must not cancel the rows that get the focus next.
      onKeyDown={(e) => { if (queued && e.repeat && e.key === "Enter") e.preventDefault(); }}
      onClick={() => { if (!stopping) void stopTask.stop(taskId); }}
    >
      {t(stopping ? "chat.stopping" : queued ? "chat.cancelQueued" : "chat.stop")}
    </button>
    {typeof state === "object" && <small className="error" role="alert">{state.error}</small>}
  </>;
}
