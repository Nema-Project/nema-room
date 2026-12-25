/** Newly written answer text, as `task.output` carries it: `start` counts UTF-16 code units within the segment. */
export type OutputFragment = { segment: number; start: number; text: string };

/**
 * One task's answer while it is written (#407 D-3). Adapters say "new segment" and "more text"; this merges for
 * 100 ms, numbers and sends. The runner ends it before `task.finished`; a stop or timeout closes it unsent.
 */
export class TaskOutputStream {
  private segment = 0;
  private sent = 0;
  private pending = "";
  /** Set during the gap after a fragment; text that arrives meanwhile waits for it. */
  private cancelGap: (() => void) | null = null;
  private closed = false;

  constructor(private readonly send: (fragment: OutputFragment) => void, private readonly after = (ms: number, fn: () => void): (() => void) => {
    const id = setTimeout(fn, ms);
    return () => clearTimeout(id);
  }) {}

  /** What follows replaces the text so far. A segment that never got any text uses no number. */
  newSegment(): void {
    this.flush();
    if (this.sent > 0) this.segment += 1;
    this.sent = 0;
  }

  /**
   * The text so far was given up and what replaces it may not be streamed (#494). A segment cannot be empty, so a
   * line break replaces the text: it shows as nothing, and the hub keeps no blank text with a stopped task's notice.
   */
  discard(): void {
    this.pending = "";
    if (this.closed || this.sent === 0) return;
    this.newSegment();
    this.cancelGap?.();
    this.cancelGap = null;
    this.write("\n");
  }

  write(text: string): void {
    if (this.closed) return;
    this.pending += text;
    if (!this.cancelGap) this.flush();
  }

  end(): void { this.flush(); this.stop(); }
  stop(): void {
    this.closed = true;
    this.pending = "";
    this.cancelGap?.();
  }

  private flush(): void {
    if (this.pending === "") return;
    const fragment = { segment: this.segment, start: this.sent, text: this.pending };
    this.sent += fragment.text.length;
    this.pending = "";
    this.cancelGap?.();
    this.cancelGap = this.after(100, () => {
      this.cancelGap = null;
      this.flush();
    });
    this.send(fragment);
  }
}
