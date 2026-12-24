import { AttachmentCapabilitiesSchema, GraphifyErrorSchema, readCoded, type CodeParams, type GraphifyError, type ReplyLocale, type AttachmentCapabilities, type AttachmentView, type ExtensionRecord, type MessageMention, type SkillDiscovery, type SkillInstallJob, type SkillSourcePreview, type SkillUsage } from "@nema/shared";
import type { AgentReadinessResponse, McpConfig, McpConnection } from "@nema/shared";
import type {
  AgentCliStatus,
  ComponentName,
  ComponentView,
  EntryListItem,
  Entry,
  EntrySummaryView,
  EntryView,
  HistoryItem,
  Message,
  ParagraphBlame,
  PluginCatalogItem,
  Repo,
  Task,
  UpsertEntryInput,
  Workspace,
  WorkspacePlugin,
  WorkPackage,
  WorkspaceView,
} from "./types";

import { HUB_CREDENTIALS, LOCAL_HUB_MODE } from "./hubMode";
import { pageNavigation } from "./navigation";

export { LOCAL_HUB_MODE };
const DEFAULT_HUB_URL = "http://127.0.0.1:4400";

/**
 * Browser address of the hub. Docker writes `window.__NEMA_HUB_URL__` from `NEMA_HUB_URL`
 * before hydration, so one published image can follow another host port. The build-time
 * `NEXT_PUBLIC_HUB_URL` is only the fallback.
 */
export function hubUrl(): string {
  if (LOCAL_HUB_MODE) return "";
  if (typeof window !== "undefined") {
    const configured = (window as Window & { __NEMA_HUB_URL__?: unknown }).__NEMA_HUB_URL__;
    if (typeof configured === "string" && /^https?:\/\//.test(configured)) return configured.replace(/\/$/, "");
  }
  const baked = process.env.NEXT_PUBLIC_HUB_URL;
  return (baked && baked.length > 0 ? baked : DEFAULT_HUB_URL).replace(/\/$/, "");
}

function base(): string {
  return LOCAL_HUB_MODE ? "/api" : `${hubUrl()}/api`;
}

export class HubError extends Error {
  /** The error's code (#299 batch 1), when the hub sent one; render with `hubErrorText`. Absent from older hubs. */
  readonly code?: string;
  readonly params?: CodeParams;

  constructor(
    public status: number,
    message: string,
    readonly graphifyError?: GraphifyError,
    coded?: { code?: string; params?: CodeParams },
  ) {
    super(message);
    if (coded?.code !== undefined) this.code = coded.code;
    if (coded?.code !== undefined && coded.params !== undefined) this.params = coded.params;
  }
}

/** Set by this client, never by a hub: the hub is older than this page and cannot do what was asked (#445). */
export const HUB_OUTDATED = "hub.outdated";

export const LOGIN_PATH = "/login";

/**
 * A 401 from the hub's /api identity check means there is no valid remote-form session: send the browser
 * to the login page. The local forms never produce it (their identity is always usr_local); the managed
 * desktop build's gateway answers its own 401 for an expired desktop session, which a hub login cannot
 * fix, so that build never redirects.
 */
function redirectOnSessionLoss(status: number): void {
  if (status !== 401 || LOCAL_HUB_MODE || typeof window === "undefined") return;
  if (window.location.pathname === LOGIN_PATH) return;
  pageNavigation.assign(LOGIN_PATH);
}

async function request<T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal; loginRedirect?: boolean }): Promise<T> {
  const res = await fetch(`${base()}${path}`, {
    method: init?.method ?? "GET",
    headers: init?.body !== undefined ? { "content-type": "application/json" } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: init?.signal,
    credentials: HUB_CREDENTIALS,
  });
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    if (init?.loginRedirect !== false) redirectOnSessionLoss(res.status);
    let message = `hub request failed (${res.status})`;
    let graphifyError: GraphifyError | undefined;
    let coded: { code?: string; params?: CodeParams } = {};
    try {
      const j = (await res.json()) as { error?: string; graphifyError?: unknown; code?: unknown; params?: unknown };
      if (j.error) message = j.error;
      graphifyError = GraphifyErrorSchema.safeParse(j.graphifyError).data;
      coded = readCoded(j.code, j.params);
    } catch {
      // Every 404 a route answers is JSON; Hono's own "404 Not Found" text means this hub has no such route (#445).
      if (res.status === 404 && res.headers.get("content-type")?.startsWith("text/plain")) coded = { code: HUB_OUTDATED };
    }
    throw new HubError(res.status, message, graphifyError, coded);
  }
  return (await res.json()) as T;
}

const w = (id: string) => `/workspaces/${encodeURIComponent(id)}`;
const e = (id: string, eid: string) => `${w(id)}/entries/${encodeURIComponent(eid)}`;

/** `daemonId` / `connectionId` name the current connection (#302); a hub before #302 sends neither. */
export const getDaemonStatus = () =>
  request<{ connected: boolean; daemonId?: string | null; connectionId?: string | null }>("/daemon/status");
/** The hub's release version, for versioned `npx @nema-project/nema@<version>` commands (404 when unset). */
export const getHubVersion = () => request<{ version: string }>("/version");
export const listWorkspaces = () => request<WorkspaceView[]>("/workspaces");
export const createWorkspace = (name: string) => request<Workspace>("/workspaces", { method: "POST", body: { name } });
export const updateWorkspace = (id: string, patch: Partial<Pick<Workspace, "name" | "confidential" | "knowledgeLanguage">>) =>
  request<Workspace>(w(id), { method: "PATCH", body: patch });
export const archiveWorkspace = (id: string, archived: boolean) => request<Workspace>(w(id), { method: "PATCH", body: { archived } });

export type KnowledgeShare = {
  id: string;
  note: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
};

export type CreatedKnowledgeShare = KnowledgeShare & { token: string };

export const listShares = (id: string) => request<{ shares: KnowledgeShare[] }>(`${w(id)}/shares`);
export const createShare = (id: string, body: { note?: string; expiresAt?: string | null } = {}) =>
  request<CreatedKnowledgeShare>(`${w(id)}/shares`, { method: "POST", body });
export const revokeShare = (id: string, shareId: string) =>
  request<KnowledgeShare>(`${w(id)}/shares/${encodeURIComponent(shareId)}/revoke`, { method: "POST", body: {} });
export const deleteWorkspace = (id: string) => request<void>(w(id), { method: "DELETE" });
export const listMessages = (id: string) => request<Message[]>(`${w(id)}/messages`);
export const getMessage = (id: string, messageId: string) => request<Message>(`${w(id)}/messages/${encodeURIComponent(messageId)}`);
export const postMessage = (id: string, content: string, quoteMessageId?: string, attachmentIds?: string[], mentions?: MessageMention[], accountId?: string | null) =>
  request<{ message: Message; task: Task }>(`${w(id)}/messages`, {
    method: "POST",
    body: messageBody(content, quoteMessageId, attachmentIds, mentions, accountId),
  });
export const editMessage = (id: string, messageId: string, content: string) =>
  request<{ message: Message; task: Task }>(`${w(id)}/messages/${encodeURIComponent(messageId)}`, { method: "PATCH", body: { content } });
/** Queues a failed or stopped task's message again as a new task (#397). */
export const retryTask = (id: string, taskId: string) =>
  request<{ task: Task }>(`${w(id)}/tasks/${encodeURIComponent(taskId)}/retry`, { method: "POST", body: {} });
/** Stops a queued task now (200) or asks the daemon to stop a running one (202, then `task.updated`) (#395). */
export const cancelTask = (id: string, taskId: string) =>
  request<{ task: Task | null }>(`${w(id)}/tasks/${encodeURIComponent(taskId)}/cancel`, { method: "POST", body: {} });
export const listMessageVersions = (id: string, messageId: string) =>
  request<{ version: number; content: string; createdAt: string }[]>(`${w(id)}/messages/${encodeURIComponent(messageId)}/versions`);
export const searchMessages = (id: string, q: string) => request<Message[]>(`${w(id)}/messages/search?q=${encodeURIComponent(q)}`);
export const listThreads = (id: string) => request<import("./types").Thread[]>(`${w(id)}/threads`);
export const getThreadMessages = (id: string, threadId: string) => request<{ thread: import("./types").Thread; anchor: Message; messages: Message[] }>(`${w(id)}/threads/${encodeURIComponent(threadId)}/messages`);
export const postThreadMessage = (id: string, threadId: string, content: string, quoteMessageId?: string, attachmentIds?: string[], mentions?: MessageMention[], accountId?: string | null) => request<{ message: Message; task: Task }>(`${w(id)}/threads/${encodeURIComponent(threadId)}/messages`, { method: "POST", body: messageBody(content, quoteMessageId, attachmentIds, mentions, accountId) });
export const createThread = (id: string, content: string, quoteMessageId?: string, attachmentIds?: string[], mentions?: MessageMention[], accountId?: string | null) => request<{ message: Message; thread: import("./types").Thread; task: Task }>(`${w(id)}/threads`, { method: "POST", body: messageBody(content, quoteMessageId, attachmentIds, mentions, accountId) });
export const markThreadRead = (id: string, threadId: string, throughSeq: number) => request<void>(`${w(id)}/threads/${encodeURIComponent(threadId)}/read`, { method: "POST", body: { throughSeq } });
export const nextAttention = (id: string) => request<{ threadId: string } | null>(`${w(id)}/attention/next`);
export const withdrawEntry = (id: string, entryId: string) => request<Entry>(`${e(id, entryId)}/withdraw`, { method: "POST", body: {} });
/** Brings a dropped entry back; a work package returns as a draft that needs approval again (#398). */
export const restoreEntry = (id: string, entryId: string) =>
  request<Entry>(`${e(id, entryId)}/restore`, { method: "POST", body: {} }).catch((err: unknown) => {
    // Before 0.4.0 the route only knew diagrams and answered this for every other kind (#445).
    const diagramsOnly = err instanceof HubError && err.status === 404 && err.message === `diagram ${entryId} not found`;
    throw diagramsOnly && !entryId.startsWith("G-") ? new HubError(404, err.message, undefined, { code: HUB_OUTDATED }) : err;
  });
export const getActiveTask = (id: string) =>
  request<{ running: Task | null; output?: { taskId: string; segment: number; text: string }; queued?: Task[]; indexing?: { repoId: string; label: string }[] }>(`${w(id)}/tasks/active`);
export const listEntries = (id: string) => request<EntryListItem[]>(`${w(id)}/entries`);
export const getEntry = (id: string, eid: string) => request<EntryView>(e(id, eid));
export const putEntry = (id: string, eid: string, input: Omit<UpsertEntryInput, "id">) =>
  request<Entry>(e(id, eid), { method: "PUT", body: input });
export const confirmEntry = (id: string, eid: string) => request<Entry>(`${e(id, eid)}/confirm`, { method: "POST", body: {} });
/** The user's own confirm that a reported or mismatched requirement is implemented; the hub sets it to verified. */
export const confirmImplementation = (id: string, eid: string) =>
  request<Entry>(`${e(id, eid)}/implementation/confirm`, { method: "POST", body: {} });
export const getHistory = (id: string, eid: string) => request<HistoryItem[]>(`${e(id, eid)}/history`);
export const getVersion = (id: string, eid: string, commit: string) => request<Entry>(`${e(id, eid)}/versions/${encodeURIComponent(commit)}`);
export const getWhy = (id: string, eid: string) => request<ParagraphBlame[]>(`${e(id, eid)}/why`);
export const getTimeline = (id: string) => request<EntrySummaryView[]>(`${w(id)}/timeline`);
/** The hub renders a diagram's stored spec as standalone HTML; it is opened in its own window. */
export const diagramHtmlUrl = (id: string, gid: string) => `${base()}${w(id)}/diagrams/${encodeURIComponent(gid)}.html`;
/** `locale` is the page's language: the update task replies in it when the knowledge language is `follow` (#299 batch 5). */
export const updateDiagram = (id: string, gid: string, locale?: ReplyLocale) =>
  request<{ message: Message; task: Task }>(`${w(id)}/diagrams/${encodeURIComponent(gid)}/update`, { method: "POST", body: locale ? { locale } : {} });
export const eventsUrl = (id: string) => `${base()}${w(id)}/events`;

export const listPlugins = () => request<PluginCatalogItem[]>("/plugins");

/** Optional components the host daemon installs on demand. Only a confirmed offer's lock-hash starts a download. */
export const getComponents = () => request<{ components: ComponentView[] }>("/components");
export const installComponent = (name: ComponentName, lockHash: string, force?: boolean) =>
  request<ComponentView>(`/components/${encodeURIComponent(name)}/install`, { method: "POST", body: { confirmed: true, lockHash, ...(force === true ? { force: true } : {}) } });
export const cancelComponentInstall = (name: ComponentName) =>
  request<ComponentView>(`/components/${encodeURIComponent(name)}/cancel`, { method: "POST", body: {} });
/** User-triggered upgrade to the version the check offered; the daemon re-binds version and source before resolving. */
export const upgradeComponent = (name: ComponentName, version: string) =>
  request<ComponentView>(`/components/${encodeURIComponent(name)}/upgrade`, { method: "POST", body: { confirmed: true, version } });
/** Back to the shipped lock's pin; works offline because the bundled tree is retained while upgraded. */
export const revertComponent = (name: ComponentName) =>
  request<ComponentView>(`/components/${encodeURIComponent(name)}/revert`, { method: "POST", body: {} });
/** Manual "check now": forces the daemon's update check and returns the refreshed snapshot. */
export const checkComponentUpdates = (name: ComponentName) =>
  request<{ components: ComponentView[] }>(`/components/${encodeURIComponent(name)}/check`, { method: "POST", body: {} });
/** Delete one candidate record this build can no longer use (§6); the daemon re-checks it under the install lock. */
export const deleteComponentCandidate = (name: ComponentName, lockHash: string) =>
  request<ComponentView>(`/components/${encodeURIComponent(name)}/candidates/${encodeURIComponent(lockHash)}`, { method: "DELETE" });
export const updateComponentSettings = (name: ComponentName, patch: { pythonMirror?: string | null; pypiBase?: string | null; offline?: boolean }) =>
  request<ComponentView>(`/components/${encodeURIComponent(name)}/settings`, { method: "PATCH", body: patch });
/** Codex / Claude Code on the daemon's PATH. Detection only: Nema never installs them. */
export const getAgentClis = () => request<{ agents: AgentCliStatus[] }>("/agent-clis");
/**
 * First-run readiness of each model runtime on the machine running the daemon (#302), trimmed by the hub for
 * anyone who is not that daemon's owner. `force` re-runs `--version` instead of reading the daemon's 30 s cache.
 */
export const getAgentReadiness = (force?: boolean) => request<AgentReadinessResponse>(`/agent-readiness${force ? "?force=1" : ""}`);
export const listExtensions = () => request<ExtensionRecord[]>("/extensions");
/** Flip one extension's use state. The daemon owns the record; the page only asks for the change. */
export const setExtensionUse = (id: string, useState: "enabled" | "disabled") =>
  request<ExtensionRecord>(`/extensions/${encodeURIComponent(id)}`, { method: "PATCH", body: { useState } });
/** Delete a managed extension, or take an external one off the list. `removed` says which happened. */
export const removeExtension = (id: string) =>
  request<{ id: string; removed: "managed" | "external" }>(`/extensions/${encodeURIComponent(id)}`, { method: "DELETE" });
/** Pin a GitHub or skills.sh source to one commit and list its skills. Nothing is installed. */
export const resolveExtensionSource = (source: string) =>
  request<SkillSourcePreview>("/extensions/resolve", { method: "POST", body: { source } });
/** Install one previewed skill folder at the previewed commit. Returns once the job has started. */
export const installExtension = (body: { source: string; commit: string; path: string }) =>
  request<SkillInstallJob>("/extensions/install", { method: "POST", body });
const installUrl = (id: string) => `/extensions/${encodeURIComponent(id)}/install`;
export const getExtensionInstall = (id: string) => request<SkillInstallJob>(installUrl(id));
export const cancelExtensionInstall = (id: string) => request<SkillInstallJob>(`${installUrl(id)}/cancel`, { method: "POST", body: {} });
export const retryExtensionInstall = (id: string) => request<SkillInstallJob>(`${installUrl(id)}/retry`, { method: "POST", body: {} });
/** Skill folders the daemon found in the known locations on its computer. Nothing is attached. */
export const discoverExtensions = () => request<SkillDiscovery>("/extensions/discover");
/** Attach a skill folder by reference: the record names its real path and nothing is copied. */
export const attachExtension = (path: string) => request<ExtensionRecord>("/extensions/attach", { method: "POST", body: { path } });
/** Check a bundled item again; the answer is the record with the stored result. */
export const repairExtension = (id: string) =>
  request<ExtensionRecord>(`/extensions/${encodeURIComponent(id)}/repair`, { method: "POST", body: {} });
/** Opens the OS folder dialog in the host daemon. `path` is null when the dialog is cancelled. */
export const pickDirectory = () => request<{ path: string | null }>("/pick-directory", { method: "POST", body: {} });
export const listRepos = (id: string) => request<Repo[]>(`${w(id)}/repos`);
export type RepoPreview = {
  root: string;
  defaultBranch: string;
  hasOrigin: boolean;
  remoteUrl: string | null;
  label: string;
  labelTaken: boolean;
};
export const previewRepo = (id: string, path: string) => request<RepoPreview>(`${w(id)}/repos/preview`, { method: "POST", body: { path } });
/** `locale` is the page's language: the first architecture diagram task replies in it when the knowledge language is `follow`. */
export const bindRepo = (id: string, body: { path: string; label: string; mainBranch?: string; locale?: ReplyLocale }) =>
  request<Repo>(`${w(id)}/repos`, { method: "POST", body });
export const updateRepo = (id: string, repoId: string, patch: { label?: string; mainBranch?: string; trustSkills?: boolean }) =>
  request<Repo>(`${w(id)}/repos/${encodeURIComponent(repoId)}`, { method: "PATCH", body: patch });
/** Skills the composer's `/` menu can offer; `supported: false` when the daemon is too old to say. */
/** What the `@` menu can offer right now: this workspace's entries, already-sent files, and topics. */
/** A workspace roster row (#163), removed members included so old authors still render. */
export type WorkspaceMember = { userId: string; displayName: string | null; role: "owner" | "member"; removedAt: string | null };
export const listMembers = (id: string) => request<WorkspaceMember[]>(`${w(id)}/members`);
export const getMe = () => request<{ userId: string; displayName: string | null }>("/me");
/** Remote form only. A refused login is a 401 on the login page itself, so it never triggers the redirect. */
export const login = (account: string, password: string) =>
  request<{ userId: string }>("/auth/login", { method: "POST", body: { account, password }, loginRedirect: false });
/** Revokes the current session; the hub clears the cookie. */
export const logout = () => request<{ ok: true }>("/auth/logout", { method: "POST", body: {}, loginRedirect: false });
export const updateMe = (displayName: string | null) => request<{ userId: string; displayName: string | null }>("/me", { method: "PATCH", body: { displayName } });
export const searchMentionContext = (id: string, q: string, signal?: AbortSignal, cursor?: string) =>
  request<import("./mentions").MentionContextResponse>(`${w(id)}/mention-context?q=${encodeURIComponent(q)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { signal });
export const listSkills = (id: string) =>
  request<{ supported: boolean; skills: Array<{ id: string; name: string; description: string; command: string; invocation: string; repoId: string | null; runtimes?: SkillUsage["runtimes"]; diagnostics?: string[] }> }>(`${w(id)}/skills`);
export const unbindRepo = (id: string, repoId: string) => request<void>(`${w(id)}/repos/${encodeURIComponent(repoId)}`, { method: "DELETE" });
export const listWorkspacePlugins = (id: string) => request<WorkspacePlugin[]>(`${w(id)}/plugins`);
export const updateWorkspacePlugin = (id: string, pluginId: string, patch: { enabled?: boolean; disabledFunctions?: string[]; settings?: Record<string, unknown> }) =>
  request<WorkspacePlugin>(`${w(id)}/plugins/${encodeURIComponent(pluginId)}`, { method: "PATCH", body: patch });

const wp = (id: string, wid: string) => `${w(id)}/workpackages/${encodeURIComponent(wid)}`;
export const requestWorkPackage = (id: string, requirements: string[]) =>
  request<Entry>(`${w(id)}/workpackages`, { method: "POST", body: { requirements } });
export const getWorkPackage = (id: string, wid: string) => request<WorkPackage>(wp(id, wid));
export const approveWorkPackage = (id: string, wid: string) => request<Entry>(`${wp(id, wid)}/approve`, { method: "POST", body: {} });
export const saveWorkPackageDoc = (id: string, wid: string, which: "spec" | "plan", markdown: string) =>
  request<Entry>(`${wp(id, wid)}/${which}`, { method: "PUT", body: { markdown } });
export const regenerateWorkPackage = (id: string, wid: string) => request<{ ok: true }>(`${wp(id, wid)}/regenerate`, { method: "POST", body: {} });
export const dropWorkPackage = (id: string, wid: string) => request<Entry>(`${wp(id, wid)}/drop`, { method: "POST", body: {} });
export const confirmWorkPackageTask = (id: string, wid: string, n: number) =>
  request<Entry>(`${wp(id, wid)}/tasks/${n}/confirm`, { method: "POST", body: {} });

// Chat attachments (#104). Uploads are raw bytes, not JSON, so they bypass request().

/**
 * A message body: the quote and the attachment ids appear only when there are some. So does the account
 * choice: `null`/`undefined` means "no choice", which is what every message sent before this feature carries,
 * and sending the key with null would only make an older hub reject the whole message.
 *
 * `"auto"` is not an account id (spec §1.2, D-3), so it becomes the separate `routing: "auto"` field and no
 * `accountId` is sent. The two are exclusive; the hub refuses a body carrying both.
 */
function messageBody(content: string, quoteMessageId?: string, attachmentIds?: string[], mentions?: MessageMention[], accountId?: string | null) {
  return {
    content,
    ...(quoteMessageId ? { quoteMessageId } : {}),
    ...(attachmentIds && attachmentIds.length > 0 ? { attachmentIds } : {}),
    ...(mentions && mentions.length > 0 ? { mentions } : {}),
    ...(accountId === "auto" ? { routing: "auto" } : accountId ? { accountId } : {}),
  };
}

async function hubFailure(res: Response): Promise<HubError> {
  redirectOnSessionLoss(res.status);
  let message = `hub request failed (${res.status})`;
  let coded: { code?: string; params?: CodeParams } = {};
  try {
    const j = (await res.json()) as { error?: string; code?: unknown; params?: unknown };
    if (j.error) message = j.error;
    coded = readCoded(j.code, j.params);
  } catch {
    /* non-JSON error body */
  }
  return new HubError(res.status, message, undefined, coded);
}

const att = (id: string, aid: string) => `${w(id)}/attachments/${encodeURIComponent(aid)}`;

/**
 * Upload one file as a staged attachment. `uploadKey` is a UUID made once per picked file and
 * reused on retries, so the hub returns the first upload instead of storing the bytes twice.
 */
export async function uploadAttachment(workspaceId: string, file: Blob & { name: string }, uploadKey: string): Promise<AttachmentView> {
  const res = await fetch(`${base()}${w(workspaceId)}/attachments`, {
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "x-nema-filename": encodeURIComponent(file.name),
      "x-nema-upload-key": uploadKey,
    },
    body: file,
    credentials: HUB_CREDENTIALS,
  });
  if (!res.ok) throw await hubFailure(res);
  return (await res.json()) as AttachmentView;
}

/**
 * What the daemon's current adapter can read. Null when this hub (404) or the connected daemon (501)
 * has no attachment support, so the composer hides the entry. Throws when the daemon is offline or
 * answers in the wrong shape.
 */
export async function attachmentCapabilities(): Promise<AttachmentCapabilities | null> {
  const res = await fetch(`${base()}/daemon/attachment-capabilities`, { credentials: HUB_CREDENTIALS });
  if (res.status === 404 || res.status === 501) return null;
  if (!res.ok) throw await hubFailure(res);
  const parsed = AttachmentCapabilitiesSchema.safeParse(await res.json());
  if (!parsed.success) throw new HubError(502, "unexpected attachment capabilities");
  return parsed.data;
}

/** The attachment's bytes, for a blob: URL. The hub address is never put into <img src>. */
export async function fetchAttachmentBlob(workspaceId: string, id: string): Promise<Blob> {
  const res = await fetch(`${base()}${att(workspaceId, id)}/content`, { credentials: HUB_CREDENTIALS });
  if (!res.ok) throw await hubFailure(res);
  return res.blob();
}

/** Delete an attachment's bytes; the hub keeps a tombstone and returns it. */
export const deleteAttachment = (workspaceId: string, id: string) => request<AttachmentView>(att(workspaceId, id), { method: "DELETE" });

// --- mcp: MCP servers on the Plugins page (D-2: credentials are write-only) ---
/** An MCP server's state as the hub reports it. Never holds a credential value. */
export type McpServerStatus = { id: string; connection: McpConnection; server: { name: string; version: string } | null; tools: Array<{ name: string; schemaDigest: string }>; lastError: string | null };
const mcpUrl = (id: string) => `/extensions/${encodeURIComponent(id)}/mcp`;
/** Save (add or replace) an MCP server config. Credential slots hold references only. */
export const saveMcpServer = (body: { id: string; name: string; config: McpConfig; create?: boolean }) => request<ExtensionRecord>("/extensions/mcp", { method: "POST", body });
/** The saved config for the edit form, and which secrets are set. */
export const getMcpServer = (id: string) =>
  request<{ id: string; name: string; config: McpConfig; secrets: Array<{ name: string; configured: boolean }> }>(mcpUrl(id));
export const getMcpServerStatus = (id: string) => request<McpServerStatus>(`${mcpUrl(id)}/status`);
export const startMcpServer = (id: string) => request<McpServerStatus>(`${mcpUrl(id)}/start`, { method: "POST", body: {} });
export const stopMcpServer = (id: string) => request<McpServerStatus>(`${mcpUrl(id)}/stop`, { method: "POST", body: {} });
/** D-2: write a credential; nothing ever reads one back. */
export const setMcpSecret = (id: string, name: string, value: string) =>
  request<{ id: string; name: string; configured: boolean; status: McpServerStatus }>(`${mcpUrl(id)}/secrets/${encodeURIComponent(name)}`, { method: "PUT", body: { value } });
export const clearMcpSecret = (id: string, name: string) =>
  request<{ id: string; name: string; configured: boolean; status: McpServerStatus }>(`${mcpUrl(id)}/secrets/${encodeURIComponent(name)}`, { method: "DELETE" });


export const tagEntries = (id: string, tag: string) =>
  request<{ entries: import("./mentions").MentionContextResponse["entries"] }>(`${w(id)}/tags/${encodeURIComponent(tag)}/entries`);

export type RegisteredDaemon = { id: string; label: string; lastSeenAt: string | null; revokedAt: string | null };
export type DaemonRegistrationCode = { code: string; expiresAt: string };

export const listDaemons = () => request<RegisteredDaemon[]>("/daemons");
export const createDaemonRegistrationCode = () =>
  request<DaemonRegistrationCode>("/daemons/registration-codes", { method: "POST", body: {} });
export const revokeDaemon = (id: string) =>
  request<{ revokedAt: string }>(`/daemons/${encodeURIComponent(id)}/revoke`, { method: "POST", body: {} });
