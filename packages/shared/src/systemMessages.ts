import { readCodeParams, type CodeParams } from "./errorCode.js";
import type { RouteDecision } from "./route.js";

/**
 * Phrase in the instruction the hub sends the model to draw a newly bound repo's architecture diagram. The
 * instruction is for the model and keeps its wording. The web labels its progress bar from the message's
 * `meta.notice` code (`NOTICE.systemTaskDiagram`) when the message has a readable notice (#299 batch 2). A
 * message stored before notices existed (D3) has none, and the web still matches this phrase in its text.
 */
export const ARCHITECTURE_DIAGRAM_MARKER = "画架构图";

/*
 * Structured notices on stored system messages (#299 batch 2, decision D1). A system message keeps `content`
 * as its fallback text (English for new messages, D2) and adds `meta.notice = { code, params }`. The web
 * renders `notice.<code>` from its catalog in the page's language, and shows `content` when the message has
 * no notice, the notice is unreadable, or the catalog has no entry for the code. Messages stored before this
 * field existed carry no notice and are neither backfilled nor migrated (D3).
 */

/** Codes of the notices the hub writes. The web catalog has `notice.<code>` for each. */
export const NOTICE = {
  repoIndexReady: "repo.index.ready",
  repoIndexFailed: "repo.index.failed",
  taskInterrupted: "task.interrupted",
  /** `params.reason` is an error code when the failure has one (`error.<reason>` in the web catalog). */
  taskFailed: "task.failed",
  /** The user stopped the task (#395). Not a failure notice: the chat shows it without the failure styling. */
  taskCancelled: "task.cancelled",
  questionFollowUp: "question.followUp",
  /** System-started tasks: `content` stays the model's instruction, the notice is what the chat shows. */
  systemTaskDiagram: "system.task.diagram",
  systemTaskDiagramUpdate: "system.task.diagramUpdate",
  systemTaskCommitsChecked: "system.task.commitsChecked",
  systemTaskUncoveredCommits: "system.task.uncoveredCommits",
  /**
   * A work package generation task (#299 batch 4): `id` is the W-n, `requirements` its R-n ids joined by ", ".
   * The hub reads the package id from this notice, and from `content` for a message stored before it existed.
   */
  systemTaskWorkpackage: "system.task.workpackage",
} as const;

export type SystemNotice = { code: string; params?: CodeParams };
export type SystemNoticeMeta = { notice: SystemNotice };

/** The UI locales a request may name as the language of a system task's reply (#299 batch 5, D4). */
export const REPLY_LOCALES = ["en", "zh", "ja"] as const;
export type ReplyLocale = (typeof REPLY_LOCALES)[number];

/** `value` when it is one of `REPLY_LOCALES`, else undefined: an unknown or malformed locale is ignored, never an error. */
export function readReplyLocale(value: unknown): ReplyLocale | undefined {
  return (REPLY_LOCALES as readonly unknown[]).includes(value) ? (value as ReplyLocale) : undefined;
}

/**
 * Meta of a system-started task's message. `locale` is the UI locale of the request that started it, when it
 * sent one; the reply language falls back to it when the workspace's knowledge language is `follow` (D4).
 */
export type SystemTaskMeta = { notice?: SystemNotice; locale?: ReplyLocale };
/** What a task had written when it failed or was stopped (#407). For display only: never a reply, and never in a prompt or a quote. */
export type PartialAnswer = { text: string; truncated?: true };
/** A failed task's system message: the notice, plus the account and model that were running when known. */
export type TaskFailureMeta = SystemNoticeMeta & { route?: RouteDecision; partial?: PartialAnswer };

/** The unfinished answer in a stored message's meta, or undefined when there is none or it is malformed. */
export function readPartialAnswer(meta: unknown): PartialAnswer | undefined {
  const partial = (meta as { partial?: { text?: unknown; truncated?: unknown } | null } | null | undefined)?.partial;
  return typeof partial?.text === "string" && partial.text.trim() ? { text: partial.text, ...(partial.truncated === true ? { truncated: true } : {}) } : undefined;
}

/** Fallback prefix of a failed task's `content` (D2). Messages stored before #299 batch 2 start with `LEGACY_TASK_FAILED_PREFIX`. */
export const TASK_FAILED_PREFIX = "Processing failed: ";
export const LEGACY_TASK_FAILED_PREFIX = "处理失败：";
/** A stopped task's `tasks.error` and the fallback `content` of its `task.cancelled` notice (#395). */
export const TASK_CANCELLED_TEXT = "The task was stopped before it finished.";

/** Dotted segments; a segment may be camelCase (`question.followUp`). Appended to `notice.`, so no other characters. */
const NOTICE_CODE = /^[a-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)*$/;

/**
 * The notice in a stored message's meta, or undefined when there is none or it is malformed. Stored meta was
 * written by some hub version and is data, not a contract, so an unreadable notice counts as no notice and
 * the caller shows `content`.
 */
export function readSystemNotice(meta: unknown): SystemNotice | undefined {
  if (!meta || typeof meta !== "object" || !("notice" in meta)) return undefined;
  const notice = (meta as { notice?: unknown }).notice;
  if (!notice || typeof notice !== "object" || Array.isArray(notice)) return undefined;
  const { code, params } = notice as { code?: unknown; params?: unknown };
  if (typeof code !== "string" || code.length > 80 || !NOTICE_CODE.test(code)) return undefined;
  const parsed = readCodeParams(params);
  return parsed ? { code, params: parsed } : { code };
}
