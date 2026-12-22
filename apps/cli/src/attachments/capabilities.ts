import { TASK_CANCEL_FEATURE, TASK_ERROR, type AttachmentCapabilities, type AttachmentKind, type AttachmentRef, type AttachmentSupport, type CodeParams } from "@nema/shared";
import type { NemaConfig } from "../config.js";
import { namesParam, type AttachmentFailure } from "./codes.js";

/**
 * Abilities this daemon advertises in `hello.features`: both adapters deliver attachments (plan B4), and
 * both route a task to a named account (spec 2026-10-31 §5.4).
 *
 * `accounts` exists so a hub can refuse to send an account-bound task to a daemon that would drop the field
 * and run it on its default credentials instead — the same silent substitution `attachments` guards against.
 * An older daemon simply does not list it.
 *
 * `task-cancel` (#395): the daemon handles `task.cancel` by aborting that task's run.
 */
export const DAEMON_FEATURES: readonly string[] = ["attachments", "accounts", TASK_CANCEL_FEATURE];

type Table = Pick<AttachmentCapabilities, "image" | "pdf" | "text">;

// D-2 (revised 2026-10-30 22:59 JST): images and PDFs go to the provider in its own native form. Whether the
// provider or model reads them is its call; when it rejects one, the run says so with the provider's own text
// (direct/attachmentErrors.ts). Nothing is converted or retried. "unknown" is left only where Nema cannot tell
// that a native block reaches the model at all: Claude Code's stream-json has no documented `document` block.
const CLAUDE: Table = { image: "native", pdf: "unknown", text: "text" };
const CODEX_DIRECT: Table = { image: "native", pdf: "native", text: "text" };
// `opencode run --file` carries an image to the model (verified against 2.3.2); a PDF's handling by the
// provider is not confirmed, so it is refused with the same "unknown" code Claude Code uses.
const OPENCODE: Table = { image: "native", pdf: "unknown", text: "text" };

/** What the configured adapter can take, per attachment kind. Read fresh from config for every call. */
export function attachmentCapabilities(config: NemaConfig): AttachmentCapabilities {
  if (config.adapter === "claude-code") return { adapter: "claude-code", ...CLAUDE };
  if (config.adapter === "opencode") return { adapter: "opencode", ...OPENCODE };
  return { adapter: `codex-direct (${config.authMode})`, ...CODEX_DIRECT };
}

const KIND_LABEL: Record<AttachmentKind, string> = { image: "图片", pdf: "PDF", text: "文本文件" };
// Ways out that exist today. Converting a file is the user's own step; Nema does not convert.
const ALTERNATIVES: Record<AttachmentKind, string> = {
  image: "请切换到 claude-code、codex-direct 或 opencode，或把内容转成文本后再发",
  pdf: "请切换到 codex-direct，或把内容转成图片或文本后再发",
  text: "请把内容直接贴进消息后再发",
};

const deliverable = (support: AttachmentSupport) => support === "native" || support === "text";

/*
 * The code of a one-kind refusal (#299 batch 3b): the whole sentence, way out included, is one template per
 * kind and support, so the web never stitches fragments. Several kinds at once use `attachment.refused-kinds`,
 * which the web words with these same templates.
 */
const KIND_CODE: Record<"unsupported" | "unknown", Record<AttachmentKind, string>> = {
  unsupported: { image: TASK_ERROR.attachmentUnsupportedImage, pdf: TASK_ERROR.attachmentUnsupportedPdf, text: TASK_ERROR.attachmentUnsupportedText },
  unknown: { image: TASK_ERROR.attachmentSupportUnknownImage, pdf: TASK_ERROR.attachmentSupportUnknownPdf, text: TASK_ERROR.attachmentSupportUnknownText },
};

/**
 * A specific Chinese reason, with its code, when some attachment cannot be delivered as-is; null when all can.
 */
export function refusal(caps: AttachmentCapabilities, refs: readonly AttachmentRef[]): AttachmentFailure | null {
  const reasons: string[] = [];
  const refused: { kind: AttachmentKind; support: "unsupported" | "unknown"; names: string }[] = [];
  for (const kind of ["image", "pdf", "text"] as const) {
    if (deliverable(caps[kind])) continue;
    const matching = refs.filter((r) => r.kind === kind).map((r) => r.name);
    if (matching.length === 0) continue;
    const support = caps[kind] === "unknown" ? "unknown" : "unsupported";
    const what = support === "unknown"
      ? `尚未确认当前适配器 ${caps.adapter} 会把${KIND_LABEL[kind]}交给模型`
      : `当前适配器 ${caps.adapter} 不支持${KIND_LABEL[kind]}`;
    reasons.push(`${what}：${matching.map((n) => `「${n}」`).join("、")}。${ALTERNATIVES[kind]}。`);
    refused.push({ kind, support, names: namesParam(matching) });
  }
  if (refused.length === 0) return null;
  const error = reasons.join("\n");
  if (refused.length === 1) {
    const only = refused[0]!;
    return { error, code: KIND_CODE[only.support][only.kind], params: { adapter: caps.adapter, names: only.names } };
  }
  const params: CodeParams = { adapter: caps.adapter };
  for (const r of refused) {
    params[r.kind] = r.support;
    params[`${r.kind}Names`] = r.names;
  }
  return { error, code: TASK_ERROR.attachmentRefusedKinds, params };
}
