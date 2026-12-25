"use client";

import { useEffect, useState } from "react";
import { LiveMarkdown } from "@/components/Markdown";
import { AgentAvatar } from "@/components/MessageItem";
import { StopTaskButton, type StopTask } from "@/components/StopTaskButton";
import { useT } from "@/lib/i18n";
import type { Message, Task } from "@/lib/types";

type Props = { progress: string; drawingDiagram?: boolean; stopTask: StopTask; taskId: string; startedAt: number | null; continued?: boolean };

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
 * An interrupted task that is back in the queue has not ended: the region is empty until it runs again,
 * another task starts, or it leaves the queue without running (cancelled), which is its end.
 */
export function WorkingAnnouncer({ runningId, queued }: { runningId: string | null; queued: Task[] }) {
  const t = useT();
  const [lastId, setLastId] = useState(runningId);
  if (runningId !== null && runningId !== lastId) setLastId(runningId);
  const ended = lastId !== null && !queued.some((task) => task.id === lastId);
  return <div className="visually-hidden" aria-live="polite">{runningId !== null ? t("chat.workStarted") : ended ? t("chat.workEnded") : ""}</div>;
}

/** The answer so far (#407), placed as the reply will be. Not a live region: screen readers hear only the start and the end. */
export function LiveAnswer({ text }: { text: string }) {
  return <div className="msg"><AgentAvatar /><div><div className="who">Nema</div><LiveMarkdown source={text} writing /></div></div>;
}

/** `continued`: a `LiveAnswer` above already shows who is working. */
export function WorkingMessage({ progress, drawingDiagram = false, stopTask, taskId, startedAt, continued = false }: Props) {
  const t = useT();
  const label = t(drawingDiagram && !progress ? "chat.drawingDiagram" : "chat.working");
  return (
    <div className="msg">
      {continued ? <div /> : <AgentAvatar />}
      <div>
        {!continued && <div className="who">Nema</div>}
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

/** The queued tasks of one conversation (#396). Each shows the start of its message, so several can be told apart. */
export function QueuedTasks({ tasks, messages, stopTask }: { tasks: Task[]; messages: Message[]; stopTask: StopTask }) {
  const t = useT();
  if (tasks.length === 0) return null;
  const label = ({ waitingReason: reason }: Task) =>
    !reason ? t("chat.queued")
      : reason.kind === "no-daemon-online" ? t("chat.waitingNoDaemon")
        : reason.kind === "no-member-daemon" ? t("chat.waitingNoMemberDaemon", { n: reason.onlineDaemons })
          : t("chat.waitingRepoNotHeld", { repos: reason.missingRepos.join(", ") });
  const subject = (task: Task) => {
    const message = messages.find((m) => m.id === task.messageId && m.role === "user");
    return message?.content.trim() || (message?.attachments ?? []).map((a) => a.name).join(", ");
  };
  return (
    <div className="msg">
      <AgentAvatar />
      <div>
        <div className="who">Nema</div>
        {tasks.map((task) => (
          <div className="working queued" key={task.id}>
            <span role="status">{label(task)}</span>
            <span className="queued-item">
              <span className="queued-text">{subject(task)}</span>
              <StopTaskButton stopTask={stopTask} taskId={task.id} queued subject={subject(task)} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
