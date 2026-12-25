/*
 * Error and progress codes (#299 batch 1). A daemon or hub error keeps its `message` as the fallback text and
 * may add a `code` plus flat `params`; the web looks the code up in its message catalog (`error.<code>`,
 * `progress.<code>`) and shows the fallback when it has no entry. Every field is optional on the wire, so an
 * older daemon or hub that sends only text keeps working and is shown as before (decision D6: no protocol
 * version bump).
 */
import { z } from "zod";

/**
 * A param value, cut to MAX_PARAM_LENGTH UTF-16 units at a code-point boundary. Lone surrogates are
 * dropped wherever they appear: a string carrying one cannot be stored in PostgreSQL jsonb, and a task
 * failure whose params fail to store rolls back the completion that carries them.
 */
function cutParam(value: string): string {
  let out = "";
  for (const ch of value) {
    if (ch.length === 1 && ch >= "\ud800" && ch <= "\udfff") continue;
    if (out.length + ch.length > MAX_PARAM_LENGTH) break;
    out += ch;
  }
  return out;
}

/** Values a code's message may interpolate. Flat on purpose: anything richer belongs in its own field. */
export type CodeParams = Record<string, string | number>;

/** Lowercase dotted segments, e.g. `repo.not-git-root`. The web appends it to a catalog prefix, so no other characters. */
const CODE = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)*$/;
const MAX_CODE_LENGTH = 80;
const MAX_PARAMS = 16;
/** A string param longer than this is cut when read back (`readCodeParams`). Writers with unbounded lists must bound them first, at a whole-value boundary. */
export const MAX_PARAM_LENGTH = 4096;

export function isErrorCode(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_CODE_LENGTH && CODE.test(value);
}

/**
 * The params worth keeping from an untrusted value: string and finite number entries under plain keys.
 * Anything else is dropped rather than failing the error that carries it.
 */
export function readCodeParams(value: unknown): CodeParams | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: CodeParams = {};
  let count = 0;
  for (const [key, item] of Object.entries(value)) {
    if (count >= MAX_PARAMS) break;
    if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key)) continue;
    if (typeof item === "string") out[key] = cutParam(item);
    else if (typeof item === "number" && Number.isFinite(item)) out[key] = item;
    else continue;
    count += 1;
  }
  return count > 0 ? out : undefined;
}

/** `{ code, params }` from untrusted fields, or `{}` when the code is missing or malformed (then params mean nothing). */
export function readCoded(code: unknown, params: unknown): { code?: string; params?: CodeParams } {
  if (!isErrorCode(code)) return {};
  const parsed = readCodeParams(params);
  return parsed ? { code, params: parsed } : { code };
}

/** An error whose message is the fallback text and whose code the UI can localise. */
export class CodedError extends Error {
  constructor(readonly code: string, message: string, readonly params?: CodeParams, options?: ErrorOptions) {
    super(message, options);
    this.name = "CodedError";
  }
}

/** The code and params of a `CodedError`, or `{}` for any other value (a Node `code` such as ENOENT is not ours). */
export function codedFields(error: unknown): { code?: string; params?: CodeParams } {
  if (!(error instanceof CodedError)) return {};
  return readCoded(error.code, error.params);
}

/** The JSON body of a hub error response. `error` is always present; `code` and `params` are optional. */
export type ErrorBody = { error: string; code?: string; params?: CodeParams };

/**
 * One line of text that may be localised: the fallback `text`, plus an optional code and params. Lists in a
 * progress line (Skill warnings, skipped Skills) are made of these so each item can be shown in the UI language.
 */
export const CodedTextSchema = z.object({
  text: z.string(),
  code: z.string().optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
});
export type CodedText = z.infer<typeof CodedTextSchema>;

/** Keeps the well-formed items of an untrusted list; a malformed item becomes its text alone, or is dropped. The bound stays generous enough for any realistic list (a Skill catalog with hundreds of failed loads) while still capping untrusted input. */
export function readCodedTexts(value: unknown): CodedText[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: CodedText[] = [];
  for (const item of value.slice(0, 512)) {
    if (!item || typeof item !== "object" || typeof (item as { text?: unknown }).text !== "string") continue;
    const row = item as { text: string; code?: unknown; params?: unknown };
    out.push({ text: row.text, ...readCoded(row.code, row.params) });
  }
  return out;
}

/*
 * A coded error kept in a text column (#299 batch 6, decision D5: no new column). With a code it is stored as
 * the JSON of `{ code, params?, text }`, the `CodedText` shape (D1's `{ code, params }` plus the fallback
 * text); without one it stays the plain text it always was. Rows written before batch 6 are plain text and
 * are never rewritten (D3), so a reader must accept both.
 */

/** The stored form of `item`: JSON when it has a well-formed code, else its text unchanged. The same item always gives the same string. */
export function encodeStoredError(item: CodedText): string {
  const coded = readCoded(item.code, item.params);
  if (!coded.code) return item.text;
  return JSON.stringify({ code: coded.code, ...(coded.params ? { params: coded.params } : {}), text: item.text });
}

/** A stored error read back: the coded form when the value is one, else the whole value as plain text. */
export function decodeStoredError(stored: string): CodedText {
  if (!stored.startsWith("{")) return { text: stored };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { text: stored };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { text: stored };
  const row = parsed as { code?: unknown; params?: unknown; text?: unknown };
  const coded = readCoded(row.code, row.params);
  // Only our own shape counts: any other text that happens to be JSON (git could print some) stays text.
  if (!coded.code || typeof row.text !== "string") return { text: stored };
  return { text: row.text, ...coded };
}

/*
 * Codes the hub produces itself. Daemon codes are declared below; both end up in the web catalog under
 * `error.<code>`.
 */
export const HUB_ERROR = {
  daemonNotConnected: "daemon.not-connected",
  daemonDisconnected: "daemon.disconnected",
  daemonTimedOut: "daemon.timed-out",
  /** A task has attachments the connected (older) daemon cannot receive. */
  daemonNoAttachments: "daemon.no-attachments",
  /** A task names an account the connected (older) daemon cannot honour. */
  daemonNoAccounts: "daemon.no-accounts",
  /** The running task's daemon is older and cannot stop it (#395). */
  daemonNoCancel: "daemon.no-cancel",
  /** The task has finished, or is between claim and assignment, so there is nothing to stop yet (#395). */
  taskNotCancellable: "task.not-cancellable",
  /** A work-package generation is re-run by the package's Regenerate, which keeps its guards, not by a task retry (#397). */
  taskRetryWorkpackage: "task.retry-workpackage",
  workspaceNotFound: "workspace.not-found",
  workspaceArchivedRepoBind: "workspace.archived-repo-bind",
  repoNotFound: "repo.not-found",
  repoLabelTaken: "repo.label-taken",
  repoLabelInvalid: "repo.label-invalid",
  repoBranchInvalid: "repo.branch-invalid",
  repoBoundElsewhere: "repo.bound-elsewhere",
  pluginNotFound: "plugin.not-found",
  pluginUnknownFunction: "plugin.unknown-function",
  pluginGithubSettingsInvalid: "plugin.github-settings-invalid",
  pluginNoSettings: "plugin.no-settings",
  pluginGrillRulesTooLong: "plugin.grill-rules-too-long",
  pluginGrillSettingsInvalid: "plugin.grill-settings-invalid",
  attachmentsDeliveryLimit: "attachments.delivery-limit",
  workpackageNotFound: "workpackage.not-found",
  workpackageTaskNumberInvalid: "workpackage.task-number-invalid",
  implementationNotConfirmable: "implementation.not-confirmable",
  /*
   * Work packages (#299 batch 4). Ids (`id`, `n`, `task`) are fixed-format. `repo` (unknown-repo) is the single
   * label token the plan wrote, which matched no bound repository. A plan's paths are repository-relative and already checked by `parsePlan`; a refused path is reduced to its
   * last segment (`name`), since it may be absolute.
   */
  workpackagePluginDisabled: "workpackage.plugin-disabled",
  workpackageNoRequirements: "workpackage.no-requirements",
  workpackageRequirementInvalid: "workpackage.requirement-invalid",
  workpackageNoRepos: "workpackage.no-repos",
  workpackageNotDraft: "workpackage.not-draft",
  workpackageDocsMissing: "workpackage.docs-missing",
  workpackageDoneNoRegenerate: "workpackage.done-no-regenerate",
  workpackageTaskNotFound: "workpackage.task-not-found",
  workpackageTaskNotConfirmable: "workpackage.task-not-confirmable",
  /** `files`: the plan's `修改` lines missing on main, as `label:path` joined by ", ", plus a `+N` count when cut. */
  workpackagePlanFilesMissing: "workpackage.plan.files-missing",
  /** `max`: `MAX_WP_TASKS`. */
  workpackagePlanTooManyTasks: "workpackage.plan.too-many-tasks",
  workpackagePlanNoTasks: "workpackage.plan.no-tasks",
  /** `expected`, `actual`: task numbers. */
  workpackagePlanTaskNumber: "workpackage.plan.task-number",
  workpackagePlanUnknownRepo: "workpackage.plan.unknown-repo",
  workpackagePlanPathInvalid: "workpackage.plan.path-invalid",
  /** `item`: the token in the `满足` line that is not an R-n id. */
  workpackagePlanSatisfiesInvalid: "workpackage.plan.satisfies-invalid",
  workpackagePlanSatisfiesEmpty: "workpackage.plan.satisfies-empty",
  workpackagePlanSatisfiesMissing: "workpackage.plan.satisfies-missing",
  workpackagePlanFilesNone: "workpackage.plan.files-none",
  /* Mentions in a sent or edited message (#299 batch 4). No mention text is a param: it is the user's free text. */
  mentionTextMissing: "mention.text-missing",
  mentionMemberInactive: "mention.member-inactive",
  /** `ids`: the entry ids not found, joined by ", ". */
  mentionEntryNotFound: "mention.entry-not-found",
  mentionAttachmentNotSent: "mention.attachment-not-sent",
  mentionThreadNotFound: "mention.thread-not-found",
} as const;

/** Codes the daemon produces in RPC errors. */
export const DAEMON_ERROR = {
  rpcUnknownMethod: "rpc.unknown-method",
  repoUnderNemaHome: "repo.under-nema-home",
  repoContainsNemaHome: "repo.contains-nema-home",
  repoNotGitRoot: "repo.not-git-root",
  pickerUnavailable: "dialog.picker-unavailable",
  mirrorUrlInvalid: "components.mirror-url-invalid",
  // Rendered with #297's `components.reason.offerChanged`, not an `error.` key of its own (see web errorText).
  componentOfferChanged: "components.offer-changed",
  /** `components.upgrade` had to re-check for updates and that check failed against the unchanged source (#367). */
  componentUpdateCheckFailed: "components.update-check-failed",
  /**
   * `fetchMain` found no `origin` remote (#299 batch 6), carried by `repo.fetched` into `last_fetch_error`.
   * Rendered with the repository settings' own `code.noOrigin`. `fetchMain`'s invalid branch name reuses
   * `HUB_ERROR.repoBranchInvalid`; a failed `git` call keeps git's own text and has no code.
   */
  repoNoOrigin: "repo.no-origin",
} as const;

/*
 * Codes of a failed task's error (#299 batch 3a): routing, credentials and accounts. The daemon sends them in
 * `task.finished` as `errorCode` / `errorParams`, the hub stores the code as the `task.failed` notice's
 * `reason`, and the web shows `error.<code>`. `route.refusal.*` extends the `route.failure.*` vocabulary of
 * #299 batch 1 with one code per `RouteRefusal`, kebab-cased because a code allows no underscore. A refusal
 * worded more than one way (the synthesized account keeps 0.2.0's sentences and commands) has a code per wording.
 */
export const TASK_ERROR = {
  routeAutoUnavailable: "route.refusal.auto-unavailable",
  routeNoAccount: "route.refusal.no-account",
  routeUnknownAccount: "route.refusal.unknown-account",
  routeAdapterMismatch: "route.refusal.adapter-mismatch",
  routeCredentialMissing: "route.refusal.credential-missing",
  routeCredentialUnusable: "route.refusal.credential-unusable",
  routeModelMissing: "route.refusal.model-missing",
  /** codex-direct with no chosen model: the catalog is unavailable or empty, and this account never had a good one. */
  routeModelListUnavailable: "route.model-list-unavailable",
  /** No candidate, and no account was set aside. */
  routeNoCandidate: "route.refusal.no-candidate",
  /** No candidate. The accounts set aside are in params keyed by their `Excluded` reason (`EXCLUSION_REASONS`). */
  routeNoCandidateExcluded: "route.refusal.no-candidate-excluded",
  /** No account declares what the attachments need. `needs` is `image`, `pdf` or `image,pdf`. */
  routeNoCapableAccount: "route.refusal.no-capable-account",
  accountsFileUnusable: "accounts.file-unusable",
  accountsDirSymlink: "accounts.dir-symlink",
  accountCredentialMissing: "accounts.credential-missing",
  accountCredentialInvalid: "accounts.credential-invalid",
  configInvalidJson: "config.invalid-json",
  configInvalid: "config.invalid",
  configByokBaseUrl: "config.byok-base-url-invalid",
  configUnreadable: "config.unreadable",
  authNotLoggedIn: "auth.not-logged-in",
  authReloginRequired: "auth.relogin-required",
  authLoginFileUnusable: "auth.login-file-unusable",
  authRefreshRateLimited: "auth.refresh-rate-limited",
  authRefreshRateLimitedFor: "auth.refresh-rate-limited-for",
  authLockTimedOut: "auth.lock-timed-out",
  authRefreshTimedOut: "auth.refresh-timed-out",
  authRefreshNoAccessToken: "auth.refresh-no-access-token",
  authRefreshHttp: "auth.refresh-http",
  authRefreshFailed: "auth.refresh-failed",
  byokKeyMissing: "auth.byok-key-missing",
  byokKeyInvalid: "auth.byok-key-invalid",
  byokKeySymlink: "auth.byok-key-symlink",
  byokKeyMode: "auth.byok-key-mode",
  byokModelRequired: "auth.byok-model-required",
  claudeTokenMissing: "auth.claude-token-missing",
  claudeTokenSymlink: "auth.claude-token-symlink",
  claudeTokenMode: "auth.claude-token-mode",
  codexLoginMissing: "auth.codex-login-missing",
  codexLoginKeyring: "auth.codex-login-keyring",
  codexLoginSymlink: "auth.codex-login-symlink",
  codexLoginNotPrivate: "auth.codex-login-not-private",
  codexLoginUnreadable: "auth.codex-login-unreadable",
  codexLoginNoTokens: "auth.codex-login-no-tokens",
  codexLoginExpired: "auth.codex-login-expired",
  codexLoginRejected: "auth.codex-login-rejected",
  secretFileSymlink: "secret.file-symlink",
  secretFileMode: "secret.file-mode",
  /** Windows only: the private-ACL helper refused the file. `acl` is the helper's fixed reason word, never its message. */
  secretFileAclUnverifiable: "secret.file-acl-unverifiable",
  // A failed run (#499). `detail`: an errno or the provider's own text; `agent`: a product name. `reason` is the hub's.
  modelApiError: "model.api-error",
  modelConnectionFailed: "model.connection-failed",
  modelStreamInterrupted: "model.stream-interrupted",
  modelQuotaUsedUp: "model.quota-used-up",
  modelQuotaUsedUpUntil: "model.quota-used-up-until",
  modelQuotaUnavailable: "model.quota-unavailable",
  modelQuotaNotIncluded: "model.quota-not-included",
  modelRequestTooLarge: "model.request-too-large",
  byokRejected: "auth.byok-rejected",
  runTimedOut: "run.timed-out",
  runToolLimit: "run.tool-limit",
  runModelLimit: "run.model-limit",
  runNoReply: "run.no-reply",
  runFailed: "run.failed",
  runNotFound: "run.not-found",
  runStartFailed: "run.start-failed",
  claudeConnectionFailed: "claude.connection-failed",
  claudeConnectionFailedForward: "claude.connection-failed-forward",
  claudeLoginFailed: "claude.login-failed",
  claudeNoInit: "claude.no-init",
  claudeToolsUnconfirmed: "claude.tools-unconfirmed",
  opencodeSignInFailed: "opencode.sign-in-failed",
  opencodeUsageLimit: "opencode.usage-limit",
  opencodeRoomMcpFailed: "opencode.room-mcp-failed",
  /** `tool` is a name the model chose, so it is sent only when it looks like one; otherwise the unnamed code is used. */
  runOutsideTool: "run.outside-tool",
  runOutsideToolUnnamed: "run.outside-tool-unnamed",
  runUnknownTools: "run.unknown-tools",
  runIncomplete: "run.incomplete",
  runAdapterUnavailable: "run.adapter-unavailable",
  /*
   * Attachments (#299 batch 3b). `name` is the attachment's display name (already a basename); `names` is a
   * list of them joined by "/", which a display name can never contain, so the web can quote each one.
   */
  attachmentNotText: "attachment.not-text",
  attachmentInvalidUtf8: "attachment.invalid-utf8",
  /** Practically unreachable: 16 random 128-bit boundaries all occurred in the file. */
  attachmentBoundaryFailed: "attachment.boundary-failed",
  attachmentOutOfScope: "attachment.out-of-scope",
  attachmentGone: "attachment.gone",
  /** The hub answered with an error `status`; its text is not a param (it can carry a server path). */
  attachmentUnreadable: "attachment.unreadable",
  /** No usable answer: the hub could not be reached, the read broke off, or the body ran past the size cap. */
  attachmentDownloadFailed: "attachment.download-failed",
  attachmentSizeMismatch: "attachment.size-mismatch",
  attachmentDigestMismatch: "attachment.digest-mismatch",
  /** The adapter cannot take this kind: `{adapter, names}`. The sentence names the ways out for that kind. */
  attachmentUnsupportedImage: "attachment.unsupported.image",
  attachmentUnsupportedPdf: "attachment.unsupported.pdf",
  attachmentUnsupportedText: "attachment.unsupported.text",
  /** Nema cannot tell whether the adapter hands this kind to the model: `{adapter, names}`. */
  attachmentSupportUnknownImage: "attachment.support-unknown.image",
  attachmentSupportUnknownPdf: "attachment.support-unknown.pdf",
  attachmentSupportUnknownText: "attachment.support-unknown.text",
  /**
   * More than one kind refused at once: `adapter`, and per refused kind `<kind>` (`unsupported` or `unknown`)
   * plus `<kind>Names`. The web words each kind with the single-kind sentence above.
   */
  attachmentRefusedKinds: "attachment.refused-kinds",
  /** The provider or model rejected one named attachment: `{name, detail}`, `detail` being the provider's own text. */
  attachmentRejectedPdf: "attachment.rejected.pdf",
  attachmentRejectedImage: "attachment.rejected.image",
  /** The provider rejected the run's attachments without saying which: `{names, detail}`. */
  attachmentRejectedUnspecified: "attachment.rejected.unspecified",
} as const;

/** How an adapter supports an attachment kind it refuses, as carried by `attachment.refused-kinds`. */
export const ATTACHMENT_REFUSAL_SUPPORT = ["unsupported", "unknown"] as const;

/**
 * Why automatic routing set an account aside (`Excluded["reason"]` in the CLI). `route.refusal.no-candidate-excluded`
 * carries one param per reason that occurred, holding the names of the accounts set aside for it.
 */
export const EXCLUSION_REASONS = ["disabled", "credential_missing", "credential_unusable", "compat_unreadable", "cooling", "capability", "model_missing"] as const;

/** Codes of progress and tool-call lines a running task shows (`progress.<code>` in the web catalog). */
export const PROGRESS = {
  routeSwitch: "route.switch",
  toolCall: "tool.call",
  skillsPrepareFailed: "skills.prepare-failed",
  skillsReadFailed: "skills.read-failed",
  skillsNotLoaded: "skills.not-loaded",
  skillsNotPreloaded: "skills.not-preloaded",
  skillsClaudeTooOld: "skills.claude-too-old",
  skillsClaudeOld: "skills.claude-old",
  skillsNotListed: "skills.not-listed",
  skillsCallUnrecognized: "skills.call-unrecognized",
  skillsToolClash: "skills.tool-clash",
  skillsActivationTimedOut: "skills.activation-timed-out",
  skillsActivationFailed: "skills.activation-failed",
  skillsRead: "skills.read",
} as const;

/** Codes of the items inside `skills.not-loaded` (`progress.<code>` in the web catalog). */
export const SKILL_WARNING = {
  skippedBudget: "skill.skipped-budget",
  skippedChanged: "skill.skipped-changed",
  skippedUnreadable: "skill.skipped-unreadable",
  repoOverridden: "skill.repo-overridden",
  repoBadName: "skill.repo-bad-name",
  // A Skill directory the daemon would not copy, one code per reason.
  refusedTooManyFiles: "skill.refused-too-many-files",
  refusedSymlink: "skill.refused-symlink",
  refusedSubmodule: "skill.refused-submodule",
  refusedUnreadable: "skill.refused-unreadable",
  refusedFileTooLarge: "skill.refused-file-too-large",
  refusedTotalTooLarge: "skill.refused-total-too-large",
  repoMoved: "skill.repo-moved",
  repoFetchFailed: "skill.repo-fetch-failed",
  repoNoMainBranch: "skill.repo-no-main-branch",
  repoNoSkillMd: "skill.repo-no-skill-md",
  repoBadSkillMd: "skill.repo-bad-skill-md",
  repoReadFailed: "skill.repo-read-failed",
} as const;
