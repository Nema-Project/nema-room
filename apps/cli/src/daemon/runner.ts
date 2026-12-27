import { TASK_CANCELLED_TEXT, TASK_ERROR, type CodeParams, type RouteDecision, type TaskAssign, type TaskEvent } from "@nema/shared";
import { configError, DEFAULT_CONFIG, type NemaConfig } from "../config.js";
import { failureFields } from "../routing/messages.js";
import { REDACTED, withoutSecrets } from "../secrets/errorText.js";
import { TaskOutputStream, type OutputFragment } from "./output.js";

/**
 * What an adapter reports back. `route` says which account and model ran the task, on success and on failure
 * alike: a failed task has no reply to carry it, and "which account failed" is what the user asks next.
 */
export type AgentResult =
  | { ok: true; reply: string; route?: RouteDecision }
  /**
   * `error` is the fallback text the hub stores. `code` and `params` (#299 batch 3a) let the UI show it in the
   * user's language; both optional, so an adapter that sets neither is reported exactly as before.
   */
  | { ok: false; error: string; route?: RouteDecision; code?: string; params?: CodeParams };

/** Reads the credential of one account the task ran on; an adapter names one per account. Called only when a task failed. */
export type CredentialReader = () => string[] | Promise<string[]>;

export interface AgentAdapter {
  name: string;
  /** `output` is there only when the hub asked for the answer while it is written; an adapter may ignore it. */
  run(task: TaskAssign, onEvent: (e: TaskEvent) => void, signal?: AbortSignal, output?: TaskOutputStream, onCredential?: (read: CredentialReader) => void): Promise<AgentResult>;
}

/**
 * The one place every adapter's failure passes: its text and params without the credentials of the task's accounts.
 * Never throws. When the cleaning itself fails, no text of the adapter is passed on; code, numbers and route stay.
 */
async function cleanFailure(result: Extract<AgentResult, { ok: false }>, readers: readonly CredentialReader[]): Promise<AgentResult> {
  const withTexts = (error: string, clean: (text: string) => string): AgentResult => {
    const params = result.params && Object.fromEntries(Object.entries(result.params).map(([k, v]) => [k, typeof v === "string" ? clean(v) : v]));
    return { ...result, error, ...(params ? { params } : {}) };
  };
  try {
    const secrets = (await Promise.all(readers.map((read) => read()))).flat();
    const clean = (text: string) => withoutSecrets(text, secrets);
    return withTexts(clean(result.error), clean);
  } catch {
    return withTexts("The task failed, and its error text cannot be shown.", () => REDACTED);
  }
}

/** "auto" -> the configured adapter. "codex" and "codex-cli" are the retired CLI names; both run codex-direct. */
export function resolveAdapterName(requested: string, config: NemaConfig): string {
  if (requested === "auto") return config.adapter;
  if (requested === "codex" || requested === "codex-cli") return "codex-direct";
  return requested;
}

/** Runs tasks one at a time, globally, in enqueue order. */
export class Runner {
  private chain: Promise<void> = Promise.resolve();
  private stopped = false;
  private stopping?: Promise<void>;
  private activeController?: AbortController;
  private activeTaskId?: string;
  /** Enqueued tasks that have not started yet; a cancelled one is moved to `cancelled` and skipped when its turn comes. */
  private readonly waiting = new Set<string>();
  private readonly cancelled = new Set<string>();

  constructor(
    private readonly adapters: AgentAdapter[],
    private readonly getConfig: () => NemaConfig = () => ({ ...DEFAULT_CONFIG }),
  ) {}

  get adapterNames(): string[] {
    return this.adapters.map((a) => a.name);
  }

  /**
   * Runs `job` in the same queue as tasks, so it never overlaps a running agent (e.g. removing a
   * workspace's isolation dir while Codex is still using it). Failures are swallowed.
   */
  exclusive(job: () => Promise<void>): Promise<void> {
    if (this.stopped) return this.stopping ?? Promise.resolve();
    const run = this.chain.then(async () => {
      if (!this.stopped) await job();
    }).catch(() => {});
    this.chain = run;
    return run;
  }

  enqueue(task: TaskAssign, onEvent: (e: TaskEvent) => void, onDone: (r: AgentResult) => void, onOutput?: (f: OutputFragment) => void): void {
    if (this.stopped) return;
    this.waiting.add(task.taskId);
    this.chain = this.chain.then(async () => {
      this.waiting.delete(task.taskId);
      if (this.stopped) return;
      if (this.cancelled.delete(task.taskId)) {
        try { onDone({ ok: false, error: TASK_CANCELLED_TEXT }); } catch { /* must not stall the queue */ }
        return;
      }
      let result: AgentResult;
      let name: string | undefined;
      try {
        name = resolveAdapterName(task.adapter, this.getConfig());
      } catch (e) {
        // config unreadable: fail loudly, never fall back to another adapter
        const error = configError(e);
        result = { ok: false, error: error.message, ...failureFields(error) };
      }
      if (name !== undefined) {
        const adapter = this.adapters.find((a) => a.name === name);
        if (!adapter) {
          result = { ok: false, error: `adapter ${name} 不可用`, code: TASK_ERROR.runAdapterUnavailable, params: { adapter: name } };
        } else {
          const controller = new AbortController();
          const readers: CredentialReader[] = [];
          this.activeController = controller;
          this.activeTaskId = task.taskId;
          const output = task.streamOutput && onOutput ? new TaskOutputStream(onOutput) : undefined;
          controller.signal.addEventListener("abort", () => output?.stop(), { once: true });
          try {
            result = await adapter.run(task, (event) => {
              if (!this.stopped) onEvent(event);
            }, controller.signal, output, (read) => readers.push(read));
          } catch (e) {
            // An adapter that throws instead of returning a failure still keeps a routing or credential code.
            result = { ok: false, error: e instanceof Error ? e.message : String(e), ...failureFields(e) };
          } finally {
            output?.end();
            if (this.activeController === controller) {
              this.activeController = undefined;
              this.activeTaskId = undefined;
            }
          }
          // Each adapter words its own abort; a stopped run reports the one shared text. A reply that won the race is kept.
          if (controller.signal.aborted && !result.ok) result = { ok: false, error: TASK_CANCELLED_TEXT, ...(result.route ? { route: result.route } : {}) };
          else if (!result.ok) result = await cleanFailure(result, readers);
        }
      }
      if (this.stopped) return;
      try {
        onDone(result!);
      } catch {
        // a failing completion callback must not stall the queue
      }
    });
  }

  /**
   * Stops one task (#395): a running one has its signal aborted (each adapter then ends its agent process tree),
   * a waiting one is skipped. Either way `onDone` still reports it. False when this runner does not hold the task.
   */
  cancel(taskId: string): boolean {
    if (this.activeTaskId === taskId && this.activeController) {
      this.activeController.abort(new Error("task cancelled"));
      return true;
    }
    if (!this.waiting.has(taskId)) return false;
    this.cancelled.add(taskId);
    return true;
  }

  /** Permanently stop accepting work and wait until active adapter cleanup has finished. */
  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    this.activeController?.abort(new Error("runner stopped"));
    this.stopping = this.chain.then(() => {});
    return this.stopping;
  }
}
