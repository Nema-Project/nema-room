"use client";

import { useEffect, useRef, useState } from "react";
import { HUB_ERROR } from "@nema/shared";
import { hubErrorText } from "@/lib/errorText";
import { cancelTask } from "@/lib/hub";
import { useT } from "@/lib/i18n";

/** A 409 `task.not-cancellable` can be the short gap between claim and assignment (#395), so it is tried again. */
const NOT_CANCELLABLE_RETRIES = 2;
const NOT_CANCELLABLE_RETRY_MS = 400;

/**
 * Stops the task on its activity row (#396). After a click it reads "Stopping…" until the task's
 * `task.updated` removes the row; the hub posts the stopped notice into the conversation.
 */
export function StopTaskButton({ workspaceId, taskId, queued = false }: { workspaceId: string; taskId: string; queued?: boolean }) {
  const t = useT();
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function stop() {
    setStopping(true);
    setError(null);
    for (let attempt = 0; ; attempt++) {
      try {
        await cancelTask(workspaceId, taskId);
        return;
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        if (code === HUB_ERROR.taskNotCancellable && attempt < NOT_CANCELLABLE_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, NOT_CANCELLABLE_RETRY_MS));
          if (!mounted.current) return;
          continue;
        }
        if (!mounted.current) return;
        setStopping(false);
        // `daemon.no-cancel` and `task.not-cancellable` have localised texts (error.<code>).
        setError(hubErrorText(e, t));
        return;
      }
    }
  }

  return <>
    <button
      type="button"
      className="chip"
      disabled={stopping}
      aria-label={stopping ? undefined : t(queued ? "chat.cancelQueuedLabel" : "chat.stopLabel")}
      onClick={() => void stop()}
    >
      {t(stopping ? "chat.stopping" : queued ? "chat.cancelQueued" : "chat.stop")}
    </button>
    {error && <small className="error" role="alert">{error}</small>}
  </>;
}
