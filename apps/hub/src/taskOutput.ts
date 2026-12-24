import type { PartialAnswer } from "@nema/shared";

/** The segment a running task is writing now, up to what has arrived. For display only: never logged, and stored only as `partialAnswer`. */
export type TaskOutput = { segment: number; text: string };

/** Longest segment shown while it is being written; the final reply has no such limit. */
export const MAX_OUTPUT_CHARS = 200_000;
export const MAX_PARTIAL_CHARS = 20_000;

/**
 * The text kept with a stopped or failed task's notice (#407 D-7). jsonb refuses U+0000 and half a surrogate pair, and
 * the notice must be stored in any case: a half at the end is dropped, any other such character becomes U+FFFD.
 */
export function partialAnswer(output: TaskOutput | null): { partial?: PartialAnswer } {
  if (!output?.text.trim()) return {};
  const text = output.text.slice(0, MAX_PARTIAL_CHARS).replace(/[\ud800-\udbff]$/, "").replace(/\p{Surrogate}|\0/gu, "\ufffd");
  return { partial: { text, ...(output.text.length > MAX_PARTIAL_CHARS ? { truncated: true } : {}) } };
}

/**
 * Collects one running task's `task.output` fragments (#407 D-5). Only the current segment is kept. After a
 * fragment that does not fit, or a segment over the limit, it takes nothing more for the rest of the task.
 */
export class TaskOutputBuffer {
  current: Readonly<TaskOutput> | null = null;
  private stopped = false;

  /** Adds a fragment and says whether to relay it. Positions count UTF-16 code units, as `String.length` does. */
  accept({ segment, start, text }: TaskOutput & { start: number }): boolean {
    if (this.stopped) return false;
    // A late fragment of a segment that was already replaced is dropped; the current one goes on.
    if (this.current && segment < this.current.segment) return false;
    const written = this.current?.segment === segment ? this.current.text : "";
    if (start !== written.length || written.length + text.length > MAX_OUTPUT_CHARS) {
      this.stopped = true;
      this.current = null;
      return false;
    }
    this.current = { segment, text: written + text };
    return true;
  }
}
