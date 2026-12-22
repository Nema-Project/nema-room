import type { Task } from "./types";

const PREFIX = "nema.taskStart.";

/**
 * When this browser saw a task start. The hub does not send `started_at`, so the running event's arrival is kept
 * here to survive a reload (#392). A workspace runs one task at a time, so it has one record.
 */
export function readTaskStart(workspaceId: string, taskId: string): number | null {
  try {
    const record = JSON.parse(localStorage.getItem(PREFIX + workspaceId) ?? "null") as { id?: unknown; at?: unknown } | null;
    return record?.id === taskId && typeof record.at === "number" ? record.at : null;
  } catch {
    return null;
  }
}

/** Records the first running event of a task; a task that ends or is queued again loses its record. */
export function trackTaskStart(task: Task): void {
  try {
    const known = readTaskStart(task.workspaceId, task.id) !== null;
    if (task.status === "running") {
      if (!known) localStorage.setItem(PREFIX + task.workspaceId, JSON.stringify({ id: task.id, at: Date.now() }));
    } else if (known) localStorage.removeItem(PREFIX + task.workspaceId);
  } catch {
    /* storage unavailable: no elapsed time */
  }
}
