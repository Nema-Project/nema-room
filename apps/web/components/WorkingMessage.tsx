"use client";

import { useEffect, useState } from "react";
import { AgentAvatar } from "@/components/MessageItem";
import { StopTaskButton, type StopTask } from "@/components/StopTaskButton";
import { useT } from "@/lib/i18n";

type Props = { progress: string; drawingDiagram?: boolean; stopTask: StopTask; taskId: string; startedAt: number | null };

/** Outside the status region, and a timer is not live by default, so screen readers do not read each tick. */
function Elapsed({ since }: { since: number }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const m = Math.floor(s / 60);
  const text = m === 0
    ? t("chat.elapsedSeconds", { s })
    : m < 60 ? t("chat.elapsedMinutes", { m, s: s % 60 }) : t("chat.elapsedHours", { h: Math.floor(m / 60), m: m % 60 });
  return <span className="elapsed" role="timer">· {text}</span>;
}

/**
 * Tells screen readers that work started or ended. It stays mounted, because a live region that appears
 * together with its text is often not read, and the working row is gone when the task ends.
 */
export function WorkingAnnouncer({ running }: { running: boolean }) {
  const t = useT();
  const [started, setStarted] = useState(running);
  if (running && !started) setStarted(true);
  return <div className="visually-hidden" aria-live="polite">{running ? t("chat.workStarted") : started ? t("chat.workEnded") : ""}</div>;
}

export function WorkingMessage({ progress, drawingDiagram = false, stopTask, taskId, startedAt }: Props) {
  const t = useT();
  const label = t(drawingDiagram && !progress ? "chat.drawingDiagram" : "chat.working");
  return (
    <div className="msg">
      <AgentAvatar />
      <div>
        <div className="who">Nema</div>
        <div className="working">
          <span className="bar2" />
          <span role="status" aria-live="polite">{progress ? `${label} · ${progress}` : label}</span>
          {startedAt !== null && <Elapsed key={startedAt} since={startedAt} />}
          <StopTaskButton stopTask={stopTask} taskId={taskId} />
        </div>
      </div>
    </div>
  );
}
