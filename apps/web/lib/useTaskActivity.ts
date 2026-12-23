"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { progressText } from "./errorText";
import { getActiveTask } from "./hub";
import { useT } from "./i18n";
import type { HubEvent, Task } from "./types";

type Progress = Extract<HubEvent, { type: "task.progress" }>;
type Activity = { task: Task | null; progress: Progress | null };
/** Events seen while a snapshot loads: they are newer than it. */
type Pending = { started: boolean; daemonChanged: boolean; ended: Set<string>; updated: Set<string> };
/** The queued tasks the hub listed, and when they were asked for (`performance.now()`). */
export type QueueSnapshot = { requestedAt: number; queued: Task[] };

/** The hub's order with the newer data of `updated` tasks; one that is no longer in `current` has left the queue. */
function mergeQueued(listed: Task[], current: Task[], updated: Set<string>): Task[] {
  const newer = current.filter((x) => updated.has(x.id));
  return [
    ...listed.flatMap((x) => (updated.has(x.id) ? newer.filter((y) => y.id === x.id) : [x])),
    ...newer.filter((x) => !listed.some((y) => y.id === x.id)),
  ];
}

export function useTaskActivity(workspaceId: string, threadId: string | null) {
  const t = useT();
  const [activity, setActivity] = useState<Activity>({ task: null, progress: null });
  /** The workspace's queued tasks, oldest first; filtered to this conversation below. */
  const [allQueued, setAllQueued] = useState<Task[]>([]);
  const queued = allQueued.filter((task) => task.workspaceId === workspaceId && task.threadId === threadId);
  const [queueSnapshot, setQueueSnapshot] = useState<QueueSnapshot | null>(null);
  const hasQueued = useRef(false);
  useEffect(() => { hasQueued.current = queued.length > 0; });
  const pendingSnapshot = useRef<Pending | null>(null);

  const setTask = useCallback((task: Task | null) => {
    const matching = task?.workspaceId === workspaceId && task.threadId === threadId ? task : null;
    setActivity((current) => ({
      task: matching,
      progress: matching && current.progress?.taskId === matching.id ? current.progress : null,
    }));
  }, [workspaceId, threadId]);

  const loadActive = useCallback(async function load() {
    // A later start supersedes this snapshot. Completion only invalidates the task it names.
    const pending: Pending = { started: false, daemonChanged: false, ended: new Set(), updated: new Set() };
    pendingSnapshot.current = pending;
    const requestedAt = performance.now();
    let listsOwn = false;
    try {
      const snapshot = await getActiveTask(workspaceId);
      const { running } = snapshot;
      if (pendingSnapshot.current === pending) {
        if (!pending.started && !(running && pending.ended.has(running.id))) setTask(running);
        const { queued: listed } = snapshot;
        if (listed) {
          listsOwn = listed.some((x) => x.workspaceId === workspaceId && x.threadId === threadId);
          setAllQueued((cur) => mergeQueued(listed, cur, pending.updated));
          setQueueSnapshot({ requestedAt, queued: listed });
        }
      }
      return snapshot;
    } catch {
      // Keep the current indicator until a later event or successful resync.
    } finally {
      if (pendingSnapshot.current === pending) {
        pendingSnapshot.current = null;
        // Once: the reload has its own Pending, so only another daemon event can ask for one more.
        if (pending.daemonChanged && (listsOwn || hasQueued.current)) void load();
      }
    }
  }, [workspaceId, threadId, setTask]);

  const handleTaskEvent = useCallback((event: HubEvent) => {
    // Why a task waits is not announced again when a daemon comes or goes or a run ends; the snapshot knows (#396).
    if (event.type === "daemon.status") {
      if (hasQueued.current) void loadActive();
      else if (pendingSnapshot.current) pendingSnapshot.current.daemonChanged = true;
    }
    if (event.type === "task.progress" && event.threadId === threadId) {
      // Progress can arrive after a view subscribes but before its HTTP snapshot resolves.
      setActivity((current) => current.task && current.task.id !== event.taskId ? current : { ...current, progress: event });
      return;
    }

    let stoppedId: string | null = null;
    if (event.type === "task.updated" && event.task.workspaceId === workspaceId) {
      const { task } = event;
      pendingSnapshot.current?.updated.add(task.id);
      setAllQueued((cur) =>
        task.status !== "queued" ? cur.filter((x) => x.id !== task.id)
          : cur.some((x) => x.id === task.id) ? cur.map((x) => (x.id === task.id ? task : x)) : [...cur, task]);
      if (task.status === "running") {
        if (pendingSnapshot.current) pendingSnapshot.current.started = true;
        setTask(task);
        return;
      }
      stoppedId = task.id;
      if (!task.waitingReason && (hasQueued.current || (task.status === "queued" && task.threadId === threadId))) void loadActive();
    } else if (event.type === "message.created" && event.message.workspaceId === workspaceId && event.message.role !== "user") {
      // A final reply can be routed into a newly created thread, so clear by task id.
      stoppedId = event.message.taskId;
    }

    if (stoppedId === null) return;
    pendingSnapshot.current?.ended.add(stoppedId);
    setActivity((current) => {
      if (current.task?.id === stoppedId) return { task: null, progress: null };
      if (current.progress?.taskId === stoppedId) return { ...current, progress: null };
      return current;
    });
  }, [workspaceId, threadId, setTask, loadActive]);

  const runningTask = activity.task?.workspaceId === workspaceId && activity.task.threadId === threadId ? activity.task : null;
  // Rendered here so a locale switch re-renders the line; a line without a known code shows the daemon's text.
  const progress = runningTask && activity.progress?.taskId === runningTask.id && activity.progress.threadId === threadId
    ? progressText(activity.progress, t)
    : "";
  const startedAt = runningTask?.startedAt ? Date.parse(runningTask.startedAt) : null;
  return { runningTask, queued, queueSnapshot, progress, startedAt, loadActive, handleTaskEvent };
}
