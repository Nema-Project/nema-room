"use client";

import { useCallback, useState } from "react";
import { HUB_ERROR } from "@nema/shared";
import { hubErrorText } from "@/lib/errorText";
import { cancelTask } from "@/lib/hub";
import { useT } from "@/lib/i18n";
import type { HubEvent, Task } from "@/lib/types";

/** A 409 `task.not-cancellable` can be the short gap between claim and assignment (#395), so it is tried again. */
const NOT_CANCELLABLE_RETRIES = 2;
const NOT_CANCELLABLE_RETRY_MS = 400;

type StopState = "pending" | "accepted" | { error: string };
export type StopTask = ReturnType<typeof useStopTask>;

/**
 * Owns the cancel requests of one conversation, by task id, so a request and its "Stopping…" state survive
 * the task moving from the waiting row to the running row (#396). `onFinished` gets a task the hub already ended.
 */
export function useStopTask(workspaceId: string, onFinished: (task: Task) => void) {
  const t = useT();
  const [states, setStates] = useState<Record<string, StopState | undefined>>({});

  async function stop(taskId: string) {
    const set = (state: StopState) => setStates((cur) => ({ ...cur, [taskId]: state }));
    set("pending");
    for (let attempt = 0; ; attempt++) {
      try {
        const { task } = await cancelTask(workspaceId, taskId);
        set("accepted");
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
    setStates((cur) => (cur[e.task.id] === "accepted" ? { ...cur, [e.task.id]: undefined } : cur));
  }, []);

  return { states, stop, handleStopEvent };
}

/** Stops the task on its activity row; reads "Stopping…" until the task's end removes the row (#396). */
export function StopTaskButton({ stopTask, taskId, queued = false }: { stopTask: StopTask; taskId: string; queued?: boolean }) {
  const t = useT();
  const state = stopTask.states[taskId];
  const stopping = typeof state === "string";
  return <>
    <button
      type="button"
      className="chip"
      disabled={stopping}
      aria-label={stopping ? undefined : t(queued ? "chat.cancelQueuedLabel" : "chat.stopLabel")}
      onClick={() => void stopTask.stop(taskId)}
    >
      {t(stopping ? "chat.stopping" : queued ? "chat.cancelQueued" : "chat.stop")}
    </button>
    {typeof state === "object" && <small className="error" role="alert">{state.error}</small>}
  </>;
}
