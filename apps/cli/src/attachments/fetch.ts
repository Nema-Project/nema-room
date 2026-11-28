import { createHash } from "node:crypto";
import { CodedError, codedFields, TASK_ERROR, type AttachmentCapabilities, type AttachmentRef, type CodeParams, type TaskAssign } from "@nema/shared";
import { RoomClient } from "../room/client.js";
import { refusal } from "./capabilities.js";
import { nameParam } from "./codes.js";

export type LoadedAttachment = AttachmentRef & { bytes: Buffer };

/**
 * Why an attachment could not be read, with its code (#299 batch 3b). The hub's own text stays in the fallback
 * sentence only: it can carry a server-side path, so the code carries the HTTP status instead.
 */
function failure(ref: AttachmentRef, status: number, error: string): CodedError {
  const name = nameParam(ref.name);
  if (status === 404) return new CodedError(TASK_ERROR.attachmentOutOfScope, `附件「${ref.name}」不在本次任务的附件范围内，无法读取`, { name });
  if (status === 410) return new CodedError(TASK_ERROR.attachmentGone, `附件「${ref.name}」已被删除或文件已丢失，任务没有继续`, { name });
  const message = `无法读取附件「${ref.name}」：${error}`;
  // Status 0 is no answer at all (unreachable, a broken read); a 2xx failure is a body over the size cap.
  if (status >= 400) return new CodedError(TASK_ERROR.attachmentUnreadable, message, { name, status });
  return new CodedError(TASK_ERROR.attachmentDownloadFailed, message, { name });
}

/**
 * Fetches each attachment of the task with the run token, in order, and checks it against the hub's
 * record. Errors name the file, never its content. Stops at the first failure.
 */
export async function fetchAttachments(client: RoomClient, refs: readonly AttachmentRef[]): Promise<LoadedAttachment[]> {
  const loaded: LoadedAttachment[] = [];
  for (const ref of refs) {
    const r = await client.fetchAttachment(ref.id, ref.size);
    if (!r.ok) throw failure(ref, r.status, r.error);
    if (r.bytes.length !== ref.size) {
      throw new CodedError(TASK_ERROR.attachmentSizeMismatch, `附件「${ref.name}」的大小与记录不符（${r.bytes.length} ≠ ${ref.size} 字节）`, {
        name: nameParam(ref.name), actual: r.bytes.length, expected: ref.size,
      });
    }
    const digest = createHash("sha256").update(r.bytes).digest("hex");
    if (digest !== ref.sha256) throw new CodedError(TASK_ERROR.attachmentDigestMismatch, `附件「${ref.name}」的内容与记录不符（sha256 不一致）`, { name: nameParam(ref.name) });
    loaded.push({ ...ref, bytes: r.bytes });
  }
  return loaded;
}

/**
 * What an adapter does first with a task's attachments: refuse (D-2 A) before any network or launch when
 * a kind is not deliverable, otherwise fetch and verify them. No attachments is `[]` with no hub call.
 */
export async function loadTaskAttachments(
  task: Pick<TaskAssign, "attachments" | "hubUrl" | "runToken">,
  caps: AttachmentCapabilities,
  signal?: AbortSignal,
): Promise<{ ok: true; attachments: LoadedAttachment[] } | { ok: false; error: string; code?: string; params?: CodeParams }> {
  const refs = task.attachments ?? [];
  if (refs.length === 0) return { ok: true, attachments: [] };
  const refused = refusal(caps, refs);
  if (refused) return { ok: false, ...refused };
  try {
    return { ok: true, attachments: await fetchAttachments(new RoomClient(task.hubUrl, task.runToken, signal), refs) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e), ...codedFields(e) };
  }
}
