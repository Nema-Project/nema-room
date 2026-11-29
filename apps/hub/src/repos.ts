import { ARCHITECTURE_DIAGRAM_MARKER, encodeStoredError, HUB_ERROR, isBranchName, NOTICE, readCoded, type CodeParams, type GraphifyError, type ReplyLocale } from "@nema/shared";
import { nanoid } from "nanoid";
import type { Db } from "./db/db.js";
import { DaemonRpcError, INDEX_RPC_TIMEOUT_MS, isDaemonOffline, type DaemonRpc } from "./daemonRpc.js";
import type { EventBus } from "./events.js";
import { githubTarget } from "./githubScope.js";
import { addMessage, postSystemTask } from "./messages.js";
import { toUiTask } from "./tasks.js";

export class RepoError extends Error {
  constructor(
    public status: 400 | 404 | 409 | 503,
    message: string,
    /** Lets the page show the error in its own language (#299 batch 1); the message stays the fallback. */
    readonly coded?: { code?: string; params?: CodeParams },
  ) {
    super(message);
    this.name = "RepoError";
  }
}

export type Repo = {
  id: string;
  workspaceId: string;
  path: string;
  gitCommonDir: string;
  label: string;
  mainBranch: string;
  hasOrigin: boolean;
  remoteUrl: string | null;
  /** The lowercased `owner/repo` of a github.com remote, or null. */
  githubTarget: string | null;
  lastMainSha: string | null;
  lastFetchAt: string | null;
  /** The stored text: plain, or since #299 batch 6 the JSON of a coded error (`decodeStoredError` reads both). */
  lastFetchError: string | null;
  /** The user trusts this repository's Skills; they go to the agent with each task. */
  trustSkills: boolean;
};

type Row = {
  id: string;
  workspace_id: string;
  path: string;
  git_common_dir: string;
  label: string;
  main_branch: string;
  has_origin: boolean;
  remote_url: string | null;
  last_main_sha: string | null;
  last_fetch_at: Date | string | null;
  last_fetch_error: string | null;
  trust_skills: boolean;
};

const COLS =
  "id, workspace_id, path, git_common_dir, label, main_branch, has_origin, remote_url, last_main_sha, last_fetch_at, last_fetch_error, trust_skills";

function timestamp(value: Date | string | null): string | null {
  if (value == null) return null;
  return new Date(value).toISOString();
}

function githubTargetText(remoteUrl: string | null): string | null {
  const target = githubTarget(remoteUrl);
  return target ? `${target.owner}/${target.repo}` : null;
}

function toRepo(row: Row): Repo {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    path: row.path,
    gitCommonDir: row.git_common_dir,
    label: row.label,
    mainBranch: row.main_branch,
    hasOrigin: row.has_origin,
    remoteUrl: row.remote_url,
    githubTarget: githubTargetText(row.remote_url),
    lastMainSha: row.last_main_sha,
    lastFetchAt: timestamp(row.last_fetch_at),
    lastFetchError: row.last_fetch_error,
    trustSkills: row.trust_skills,
  };
}

export async function listRepos(db: Db, workspaceId: string): Promise<Repo[]> {
  const rows = await db.query<Row>(`select ${COLS} from workspace_repos where workspace_id = $1 order by created_at, id`, [workspaceId]);
  return rows.map(toRepo);
}

export async function getRepo(db: Db, repoId: string): Promise<Repo | null> {
  const rows = await db.query<Row>(`select ${COLS} from workspace_repos where id = $1`, [repoId]);
  return rows[0] ? toRepo(rows[0]) : null;
}

/** `ref` is the repo id or its label, case-sensitive, and only within this workspace. */
export async function findRepoForWorkspace(db: Db, workspaceId: string, ref: string): Promise<Repo | null> {
  const rows = await db.query<Row>(
    `select ${COLS} from workspace_repos
     where workspace_id = $1 and (id = $2 or label = $2)
     order by case when id = $2 then 0 else 1 end
     limit 1`,
    [workspaceId, ref],
  );
  return rows[0] ? toRepo(rows[0]) : null;
}

type Inspected = {
  root: string;
  gitCommonDir: string;
  defaultBranch: string;
  hasOrigin: boolean;
  remoteUrl: string | null;
};

function asInspected(value: unknown): Inspected {
  if (!value || typeof value !== "object") throw new Error("invalid inspect result");
  const row = value as Record<string, unknown>;
  if (typeof row.root !== "string" || typeof row.gitCommonDir !== "string" || typeof row.defaultBranch !== "string" || typeof row.hasOrigin !== "boolean") {
    throw new Error("invalid inspect result");
  }
  if (!(row.remoteUrl === null || typeof row.remoteUrl === "string")) throw new Error("invalid inspect result");
  return {
    root: row.root,
    gitCommonDir: row.gitCommonDir,
    defaultBranch: row.defaultBranch,
    hasOrigin: row.hasOrigin,
    remoteUrl: row.remoteUrl,
  };
}

const LABEL_INDEX = "workspace_repos_label_unique";

/** Which unique rule an insert or update broke: the per-workspace label, the repo itself, or none. */
function uniqueViolation(error: unknown): "label" | "repo" | null {
  if (!error || typeof error !== "object") return null;
  const row = error as { code?: unknown; message?: unknown; constraint?: unknown; cause?: unknown };
  const text = `${typeof row.constraint === "string" ? row.constraint : ""} ${typeof row.message === "string" ? row.message : ""}`;
  if (text.includes(LABEL_INDEX)) return "label";
  if (row.code === "23505" || text.includes("git_common_dir")) return "repo";
  return uniqueViolation(row.cause);
}

function duplicateLabel(label: string): RepoError {
  return new RepoError(409, `本 workspace 已有用途为 ${label} 的仓库`, { code: HUB_ERROR.repoLabelTaken, params: { label } });
}

/** 1–40 characters (code points), no control characters. */
function checkLabel(label: string): void {
  const length = [...label].length;
  if (length < 1 || length > 40 || /\p{Cc}/u.test(label)) throw new RepoError(400, "用途说明需为 1–40 个字符", { code: HUB_ERROR.repoLabelInvalid });
}

export function missingRepo(repoId: string): RepoError {
  return new RepoError(404, `找不到仓库：${repoId}`, { code: HUB_ERROR.repoNotFound, params: { id: repoId } });
}

function missingWorkspace(workspaceId: string): RepoError {
  return new RepoError(404, `找不到 workspace：${workspaceId}`, { code: HUB_ERROR.workspaceNotFound, params: { id: workspaceId } });
}

function archivedWorkspace(): RepoError {
  return new RepoError(409, "workspace 已归档，取消归档后才能绑定仓库", { code: HUB_ERROR.workspaceArchivedRepoBind });
}

/**
 * A failed `repo.inspect`: 503 when no daemon answered, else 400 (the daemon refused the path). The daemon's
 * code, when it sent one, travels with the text so the page can show it in its own language.
 */
function inspectFailure(error: DaemonRpcError): RepoError {
  return new RepoError(isDaemonOffline(error.message) ? 503 : 400, error.message, error);
}

function rpcRepo(repo: Repo): { workspaceId: string; repoId: string; path: string; mainBranch: string } {
  return { workspaceId: repo.workspaceId, repoId: repo.id, path: repo.path, mainBranch: repo.mainBranch };
}

function syncRow(repo: Repo): { workspaceId: string; repoId: string; path: string; mainBranch: string; lastMainSha: string | null } {
  return { workspaceId: repo.workspaceId, repoId: repo.id, path: repo.path, mainBranch: repo.mainBranch, lastMainSha: repo.lastMainSha };
}

/**
 * Pushes every repo the daemon should watch: archived workspaces' repos are left out, so they are not
 * fetched. The daemon call is not awaited, so a slow reply cannot block bind or welcome.
 */
export async function syncBoundRepos(db: Db, daemon: DaemonRpc): Promise<void> {
  const rows = await db.query<Row>(
    `select ${COLS.split(", ").map((c) => `r.${c}`).join(", ")} from workspace_repos r
     join workspaces w on w.id = r.workspace_id
     where w.archived_at is null
     order by r.created_at, r.id`,
  );
  // Every connected daemon reconciles its watcher against the same bound set (#167 connection table).
  void daemon.call("repos.sync", { repos: rows.map((row) => syncRow(toRepo(row))) }, undefined, { all: true }).catch((error) => {
    console.error("repos.sync failed", error);
  });
}

/** Records the move. Returns whether it applied; the caller then runs the after-move hooks (diagram staleness, report re-checks). */
export async function applyRepoMoved(
  db: Db,
  events: EventBus,
  message: { repoId: string; mainRef: string; from: string | null; to: string },
): Promise<boolean> {
  // A repo unbound while the daemon's tick ran is ignored: nothing to update, nothing to broadcast.
  const rows = await db.query(`update workspace_repos set last_main_sha = $2 where id = $1 returning id`, [message.repoId, message.to]);
  if (rows.length === 0) return false;
  // The no-report fallback looks at each move once it is old enough.
  await db.query(`insert into main_moves(repo_id, from_sha, to_sha) values ($1, $2, $3)`, [message.repoId, message.from, message.to]);
  events.emitGlobal({ type: "repo.moved", repoId: message.repoId, mainRef: message.mainRef, from: message.from, to: message.to });
  return true;
}

export async function applyRepoFetched(
  db: Db,
  message: { repoId: string; ok: boolean; error?: string; code?: unknown; params?: unknown; at: string },
): Promise<void> {
  // A failure keeps last_fetch_at, so it stays the time of the last successful fetch.
  if (message.ok) {
    await db.query(`update workspace_repos set last_fetch_at = $2, last_fetch_error = null where id = $1`, [message.repoId, message.at]);
  } else {
    await db.query(`update workspace_repos set last_fetch_error = $2 where id = $1`, [message.repoId, storedFetchError(message)]);
  }
}

/**
 * `last_fetch_error` for a failed fetch (#299 batch 6, D5: the existing text column, no new one). A daemon that
 * sends a well-formed code gets the JSON of `{ code, params?, text }` (`encodeStoredError`); an older daemon, or a
 * failure without a code, keeps the plain text as before. The same failure always stores the same string, so a
 * watcher re-reporting it every tick rewrites an identical value.
 */
export function storedFetchError(message: { error?: string; code?: unknown; params?: unknown }): string | null {
  const coded = readCoded(message.code, message.params);
  if (!coded.code) return message.error ?? null;
  return encodeStoredError({ text: message.error ?? "", ...coded });
}

const INVALID_BRANCH = "主分支名称无效";
const invalidBranch = () => new RepoError(400, INVALID_BRANCH, { code: HUB_ERROR.repoBranchInvalid });

export type RepoPreview = {
  root: string;
  defaultBranch: string;
  hasOrigin: boolean;
  remoteUrl: string | null;
  label: string;
  labelTaken: boolean;
};

function suggestedLabel(root: string): string {
  const segment = root.replace(/[\\/]+$/, "").split(/[\\/]/).pop() ?? "";
  const label = [...segment].slice(0, 40).join("");
  checkLabel(label);
  return label;
}

export async function previewRepo(db: Db, daemon: DaemonRpc, workspaceId: string, path: string): Promise<RepoPreview> {
  const ws = await db.query<{ archived_at: Date | string | null }>(`select archived_at from workspaces where id = $1`, [workspaceId]);
  if (!ws[0]) throw missingWorkspace(workspaceId);
  if (ws[0].archived_at) throw archivedWorkspace();
  let inspected: Inspected;
  try {
    inspected = asInspected(await daemon.call("repo.inspect", { path }, undefined, { workspaceId }));
  } catch (error) {
    if (error instanceof DaemonRpcError) throw inspectFailure(error);
    throw error;
  }
  const label = suggestedLabel(inspected.root);
  const taken = await db.query(`select 1 as ok from workspace_repos where workspace_id = $1 and label = $2`, [workspaceId, label]);
  return {
    root: inspected.root,
    defaultBranch: isBranchName(inspected.defaultBranch) ? inspected.defaultBranch : "main",
    hasOrigin: inspected.hasOrigin,
    remoteUrl: inspected.remoteUrl,
    label,
    labelTaken: taken.length > 0,
  };
}

/** One in-flight bind index per repo. Cleared when that index finishes or fails. */
const indexing = new Map<string, Map<string, string>>();

export function listIndexing(workspaceId: string): { repoId: string; label: string }[] {
  return [...(indexing.get(workspaceId) ?? [])].map(([repoId, label]) => ({ repoId, label }));
}

function noteIndex(events: EventBus | undefined, repo: Repo, status: "running" | "done" | "failed"): void {
  let rows = indexing.get(repo.workspaceId);
  if (status === "running") {
    if (!rows) indexing.set(repo.workspaceId, (rows = new Map()));
    rows.set(repo.id, repo.label);
  } else {
    rows?.delete(repo.id);
    if (rows && rows.size === 0) indexing.delete(repo.workspaceId);
  }
  events?.emit(repo.workspaceId, { type: "repo.index", repoId: repo.id, label: repo.label, status });
}

/**
 * Fallback text of the index notices (#299 batch 2, D2: English). The chat shows `notice.repo.index.*` in the
 * page's language; this text is for older clients, exports and the model's context.
 */
export function indexReadyText(label: string): string {
  return `The code index for repository ${label} is ready. You can now ask about the codebase.`;
}

export function indexFailedText(label: string): string {
  return `The code index for repository ${label} did not finish. You cannot ask about the codebase yet.`;
}

/**
 * The error copy kept in chat meta. The meta is persisted and broadcast to every workspace
 * member, so it carries only the structured facts: a download/install failure's raw detail
 * can embed the proxy URL, credentials included. The two locally produced details (the
 * platform and lock facts) carry no secrets and stay.
 */
function chatGraphifyError(error: GraphifyError): GraphifyError {
  if (error.code !== "graphify-unavailable" || error.status.state !== "failed") return error;
  if (error.status.reason === "unsupported-platform" || error.status.reason === "lock-unreadable") return error;
  return { ...error, status: { ...error.status, detail: "" } };
}

/** Posts the outcome and returns whether the repo is still bound. */
async function announceIndex(db: Db, events: EventBus | undefined, repo: Repo, status: "done" | "failed", error?: GraphifyError): Promise<boolean> {
  noteIndex(events, repo, status);
  if (!(await getRepo(db, repo.id))) return false;
  const notice = { code: status === "done" ? NOTICE.repoIndexReady : NOTICE.repoIndexFailed, params: { label: repo.label } };
  const message = await addMessage(
    db, repo.workspaceId, "system",
    status === "done" ? indexReadyText(repo.label) : indexFailedText(repo.label),
    { meta: error ? { repoIndexFailure: { label: repo.label, error: chatGraphifyError(error) }, notice } : { notice } },
  );
  events?.emit(repo.workspaceId, { type: "message.created", message });
  return true;
}

export async function bindRepo(
  db: Db,
  daemon: DaemonRpc,
  workspaceId: string,
  /** `locale`: the bind request's UI locale, handed to the architecture diagram task (#299 batch 5, D4). */
  input: { path: string; label: string; mainBranch?: string; locale?: ReplyLocale },
  events?: EventBus,
): Promise<Repo> {
  checkLabel(input.label);
  if (input.mainBranch !== undefined && !isBranchName(input.mainBranch)) throw invalidBranch();
  const ws = await db.query<{ archived_at: Date | string | null }>(`select archived_at from workspaces where id = $1`, [workspaceId]);
  if (!ws[0]) throw missingWorkspace(workspaceId);
  if (ws[0].archived_at) throw archivedWorkspace();
  let inspected: Inspected;
  try {
    inspected = asInspected(await daemon.call("repo.inspect", { path: input.path }, undefined, { workspaceId }));
  } catch (error) {
    if (error instanceof DaemonRpcError) throw inspectFailure(error);
    throw error;
  }
  const id = `repo_${nanoid(12)}`;
  // The daemon's answer is checked too: a branch name it got from origin/HEAD is still outside data.
  const mainBranch = input.mainBranch ?? (isBranchName(inspected.defaultBranch) ? inspected.defaultBranch : "main");
  let repo: Repo;
  try {
    const rows = await db.query<Row>(
      `insert into workspace_repos (id, workspace_id, path, git_common_dir, label, main_branch, has_origin, remote_url)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning ${COLS}`,
      [id, workspaceId, inspected.root, inspected.gitCommonDir, input.label, mainBranch, inspected.hasOrigin, inspected.remoteUrl],
    );
    repo = toRepo(rows[0]!);
  } catch (error) {
    const kind = uniqueViolation(error);
    if (kind === "label") throw duplicateLabel(input.label);
    if (kind !== "repo") throw error;
    const existing = await db.query<{ name: string }>(
      `select w.name as name from workspace_repos r join workspaces w on w.id = r.workspace_id where r.git_common_dir = $1`,
      [inspected.gitCommonDir],
    );
    const workspace = existing[0]?.name ?? "";
    throw new RepoError(409, `该仓库已绑定到 workspace ${workspace}`, { code: HUB_ERROR.repoBoundElsewhere, params: { workspace } });
  }
  noteIndex(events, repo, "running");
  void daemon
    .call("repo.index", rpcRepo(repo), INDEX_RPC_TIMEOUT_MS, { workspaceId })
    .then(async (result) => {
      const sha = (result as { sha?: unknown } | null)?.sha;
      if (typeof sha !== "string" || sha === "") {
        await announceIndex(db, events, repo, "failed");
        return;
      }
      // The indexed snapshot is the watcher's baseline, not a move. Skip it if the branch
      // changed or a repo.moved already stored a sha while indexing ran.
      const rows = await db.query(
        `update workspace_repos set last_main_sha = $2 where id = $1 and main_branch = $3 and last_main_sha is null returning id`,
        [repo.id, sha, repo.mainBranch],
      );
      if (rows.length > 0) await syncBoundRepos(db, daemon);
      if (!(await announceIndex(db, events, repo, "done"))) return;
      await queueArchitectureDiagram(db, events, repo, input.locale);
    })
    .catch((error) => {
      console.error(`repo.index failed for ${repo.id}`, error);
      const graphifyError = error instanceof DaemonRpcError ? error.graphifyError : undefined;
      void announceIndex(db, events, repo, "failed", graphifyError).catch((announceError) => {
        console.error(`announcing the failed index for ${repo.id}`, announceError);
      });
    });
  await syncBoundRepos(db, daemon);
  return repo;
}

/**
 * A newly bound repo gets one architecture diagram, drawn by a system-started task. `locale` is the bind request's
 * UI locale, when it sent one; the task's reply uses it when the knowledge language is `follow` (#299 batch 5, D4).
 */
async function queueArchitectureDiagram(db: Db, events: EventBus | undefined, repo: Repo, locale?: ReplyLocale): Promise<void> {
  try {
    const { message, task } = await postSystemTask(
      db,
      repo.workspaceId,
      `为仓库 ${repo.label}（${repo.id}）${ARCHITECTURE_DIAGRAM_MARKER}：用 code__ 函数读代码，用 diagram__save 保存，type 为 architecture。`,
      { notice: { code: NOTICE.systemTaskDiagram, params: { label: repo.label, repoId: repo.id } }, ...(locale ? { locale } : {}) },
    );
    events?.emit(repo.workspaceId, { type: "message.created", message });
    events?.emit(repo.workspaceId, { type: "task.updated", task: toUiTask(task, message.threadId) });
  } catch (error) {
    // The bind itself succeeded; a missing diagram can still be asked for in chat.
    console.error(`queueing the architecture diagram failed for ${repo.id}`, error);
  }
}

export async function updateRepo(db: Db, repoId: string, patch: { label?: string; mainBranch?: string; trustSkills?: boolean }, daemon: DaemonRpc): Promise<Repo> {
  const sets: string[] = [];
  const params: unknown[] = [repoId];
  if (patch.label !== undefined) {
    checkLabel(patch.label);
    params.push(patch.label);
    sets.push(`label = $${params.length}`);
  }
  if (patch.mainBranch !== undefined) {
    if (!isBranchName(patch.mainBranch)) throw invalidBranch();
    params.push(patch.mainBranch);
    sets.push(`main_branch = $${params.length}`);
  }
  if (patch.trustSkills !== undefined) {
    params.push(patch.trustSkills);
    sets.push(`trust_skills = $${params.length}`);
  }
  if (sets.length === 0) {
    const current = await getRepo(db, repoId);
    if (!current) throw missingRepo(repoId);
    return current;
  }
  let rows: Row[];
  try {
    rows = await db.query<Row>(`update workspace_repos set ${sets.join(", ")} where id = $1 returning ${COLS}`, params);
  } catch (error) {
    if (patch.label !== undefined && uniqueViolation(error) === "label") throw duplicateLabel(patch.label);
    throw error;
  }
  if (!rows[0]) throw missingRepo(repoId);
  const repo = toRepo(rows[0]);
  await syncBoundRepos(db, daemon);
  return repo;
}

/** The repositories whose Skills this workspace trusts, for `task.assign.projectSkills`. */
export async function trustedSkillRepos(db: Db, workspaceId: string): Promise<Array<{ repoId: string; label: string; path: string; mainBranch: string; gitCommonDir: string }>> {
  return (await listRepos(db, workspaceId))
    .filter((repo) => repo.trustSkills)
    .map((repo) => ({ repoId: repo.id, label: repo.label, path: repo.path, mainBranch: repo.mainBranch, gitCommonDir: repo.gitCommonDir }));
}

export async function unbindRepo(db: Db, daemon: DaemonRpc, repoId: string): Promise<void> {
  const repo = await getRepo(db, repoId);
  if (!repo) throw missingRepo(repoId);
  await db.query("delete from workspace_repos where id = $1", [repoId]);
  void daemon.call("repo.forget", rpcRepo(repo), undefined, { workspaceId: repo.workspaceId, all: true }).catch((error) => {
    console.error(`repo.forget failed for ${repo.id}`, error);
  });
  await syncBoundRepos(db, daemon);
}
