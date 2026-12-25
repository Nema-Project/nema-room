import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { commandSpec } from "../platform.js";
import { PROGRESS, SKILL_WARNING, TASK_ERROR, type CodeParams, type RouteDecision, type TaskAssign, type TaskEvent } from "@nema/shared";
import { notLoadedEvent, notPreloadedEvent } from "../skills/direct.js";
import { attachmentCapabilities, refusal } from "../attachments/capabilities.js";
import { attachmentLabel, attachmentPreamble, textAttachmentBlock } from "../attachments/blocks.js";
import { loadTaskAttachments, type LoadedAttachment } from "../attachments/fetch.js";
import { configError, loadConfig, proxyEnvMode, type NemaConfig } from "../config.js";
import { failureFields, outsideToolFields } from "../routing/messages.js";
import type { AgentAdapter, AgentResult } from "../daemon/runner.js";
import { isFinalTool, isSignInFailure, parseOpencodeLine } from "./events.js";
import { prepareOpencodeLaunch, scopeOpencodeConfig, withAttachmentArgs, type OpencodeLaunch } from "./launch.js";
import { opencodeSkillsSection, prepareOpencodeSkills, type OpencodeSkillPrep } from "../skills/opencodeSkills.js";
import { readOpencodeAuthState, type OpencodeAuthState } from "./auth.js";
import { takeTaskSnapshot, readRepoSkillFile } from "../skills/repoSkills.js";
import { manualSection, preloadSection, readSkillBody } from "../skills/preload.js";
import { settleReports, trackReport } from "../skills/reports.js";
import { RoomClient } from "../room/client.js";
import { defaultCodexHome } from "../direct/codexLogin.js";
import { OPENCODE_DEFAULT_MODEL, credentialStateOf, preferredModel } from "../routing/accountAuth.js";
import { loadRoutingAccounts, type RoutingAccounts } from "../routing/accountSet.js";
import { Cooldowns } from "../routing/cooldown.js";
import { resolveRoute, routeDecision } from "../routing/index.js";
import type { OwnedHelperProcess, OwnedHelperScope } from "@nema/shared/ownedHelper";
import type { SnapshotSkill } from "../skills/snapshot.js";

const NOT_FOUND = { error: "找不到 opencode。请先安装 OpenCode 并把它放到 PATH 上。", code: TASK_ERROR.runNotFound, params: { agent: "OpenCode" } };
const START_FAILED = { error: "无法启动 OpenCode。", code: TASK_ERROR.runStartFailed, params: { agent: "OpenCode" } };
const toolLimit = (n: number) => ({ error: `OpenCode 工具调用超过 ${n} 次，任务已中止。`, code: TASK_ERROR.runToolLimit, params: { agent: "OpenCode", max: n } });
const modelLimit = (n: number) => ({ error: `OpenCode 模型调用超过 ${n} 次，任务已中止。`, code: TASK_ERROR.runModelLimit, params: { agent: "OpenCode", max: n } });
const ROOM_MCP_FAILED = { error: "Room MCP 无法启动，任务已中止。请确认 daemon 的 mcp 服务可以运行。", code: TASK_ERROR.opencodeRoomMcpFailed };
const MAX_LINE_BYTES = 8 * 1024 * 1024;
const timedOut = (minutes: number) => ({ error: `OpenCode 运行超过 ${minutes} 分钟，任务已中止。`, code: TASK_ERROR.runTimedOut, params: { agent: "OpenCode", minutes } });
const RUN_FAILED = { error: "OpenCode 运行失败，任务已中止。", code: TASK_ERROR.runFailed, params: { agent: "OpenCode" } };
const CANCELED = "OpenCode 运行已中止。";
const SIGN_IN_FAILED = { error: "未登录 OpenCode，或所选模型不可用。请在运行 daemon 的机器上运行 opencode auth login，并用 nema config set model 选择一个已登录的模型。", code: TASK_ERROR.opencodeSignInFailed };
const LIMIT_FAILED = { error: "OpenCode 的用量已到上限，任务已中止。请稍后再试，或换一个模型。", code: TASK_ERROR.opencodeUsageLimit };
const outside = (name: string) => ({ error: `OpenCode 调用了 Room 以外的工具 ${name}，任务已中止。`, ...outsideToolFields("OpenCode", name) });
const MAX_TOOL_CALLS = 60;
const STDERR_CAP = 8 * 1024;
// Auth hint only. Never copy the stderr buffer into a user-visible error.
const AUTH_STDERR = /authentication|not logged in|login|oauth|credential|401|sign in/i;

export type OpencodeAdapterOptions = {
  nemaHome: string;
  cliEntry: string;
  opencodeBin?: string;
  parentEnv?: NodeJS.ProcessEnv;
  execPath?: string;
  timeoutMs?: number;
  ownedHelpers?: OwnedHelperScope;
  /** The accounts this daemon can route over; defaults to reading `accounts.json` for each task. */
  accounts?: () => RoutingAccounts;
  /** Codex CLI home, needed only to report a compat account's credential state. */
  codexHome?: string;
  /** Cooldowns shared with the direct adapter (spec §4.4 is process-wide). */
  cooldowns?: Cooldowns;
  /** Tests only: the CLI's own sign-in state. */
  authState?: () => Promise<OpencodeAuthState>;
};

/** A task that runs with Skills: the copies, the snapshot rows they came from, and the preload text. */
type SkillRun = {
  prep: OpencodeSkillPrep;
  skills: Map<string, SnapshotSkill>;
  preload: string | null;
  reports: Promise<unknown>[];
  report: (id: string, revision: string) => Promise<void>;
};

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** A failed run's text, with the code of a routing, credential or config error when it has one. */
function failed(e: unknown): { error: string; code?: string; params?: CodeParams } {
  return { error: message(e), ...failureFields(e) };
}

/** A safe, unique file name for one attachment; the name is user text, so only its shape is kept. */
function attachmentFile(index: number, name: string): string {
  const base = path.basename(name).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 80) || "attachment";
  return `${index}-${base}`;
}

function skillIdFromRead(input: unknown, prep: OpencodeSkillPrep, workDir: string): string | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  // OpenCode's read tool names the field `path`; Claude's calls it `file_path`. Accept both.
  const record = input as Record<string, unknown>;
  const file = typeof record.path === "string" ? record.path : record.file_path;
  if (typeof file !== "string") return null;
  const resolved = path.resolve(path.isAbsolute(file) ? file : path.join(workDir, file));
  for (const [id, skillFile] of prep.skillDirs) {
    if (resolved === path.resolve(skillFile)) return id;
  }
  return null;
}

function skillIdFromCall(input: unknown, prep: OpencodeSkillPrep): string | null {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return null;
  const id = (input as Record<string, unknown>).id;
  if (typeof id !== "string") return null;
  return prep.folderToId.get(id) ?? null;
}

/**
 * Starts the Room MCP server the run will use and speaks one MCP `initialize` to it. OpenCode gives no
 * sign when that server fails to start — the run simply has no Room tools — so the adapter checks before
 * spending a run on it. Only a definitive failure (spawn error, early exit, a protocol error, silence past
 * the timeout) counts; the hub itself is not contacted by the handshake.
 */
export function probeRoomMcp(launch: OpencodeLaunch, timeoutMs = 8000, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve(false);
    let child: ChildProcess;
    try {
      child = spawn(launch.mcp.command[0]!, launch.mcp.command.slice(1), { env: launch.mcp.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch {
      return resolve(false);
    }
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      resolve(ok);
    };
    // A cancel during the handshake must not wait out the timeout: the run reports CANCELED.
    const onAbort = () => finish(false);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(false), timeoutMs);
    let buf = "";
    child.on("error", () => finish(false));
    child.on("close", () => finish(false));
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.includes('"id":1') && !line.includes('"id": 1')) continue;
        try {
          const msg = JSON.parse(line) as { result?: unknown; error?: unknown };
          if (msg.result !== undefined) return finish(true);
          if (msg.error !== undefined) return finish(false);
        } catch { /* not a complete JSON line yet */ }
      }
    });
    child.stdin?.on("error", () => {});
    try {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "nema-preflight", version: "1" } } })}\n`);
    } catch {
      finish(false);
    }
  });
}

export class OpencodeAdapter implements AgentAdapter {
  readonly name = "opencode";

  constructor(private readonly opts: OpencodeAdapterOptions) {}

  async run(task: TaskAssign, onEvent: (e: TaskEvent) => void, signal?: AbortSignal): Promise<AgentResult> {
    if (signal?.aborted) return { ok: false, error: CANCELED };
    let config: NemaConfig;
    try {
      config = loadConfig(this.opts.nemaHome);
    } catch (e) {
      return { ok: false, ...failed(configError(e)) };
    }
    // An attachment OpenCode cannot take is refused first, before any login or launch problem.
    const caps = attachmentCapabilities({ ...config, adapter: "opencode" });
    const refused = task.attachments?.length ? refusal(caps, task.attachments) : null;
    if (refused) return { ok: false, ...refused };

    const codexHome = this.opts.codexHome ?? defaultCodexHome();
    let picked: RoutingAccounts;
    try {
      picked = this.accountSet(config);
    } catch (e) {
      return { ok: false, ...failed(e) };
    }
    const route = resolveRoute({
      task,
      config,
      adapter: "opencode",
      accounts: picked.accounts,
      bindings: picked.bindings,
      cooldowns: this.opts.cooldowns ?? new Cooldowns(),
      credentialOf: (a) => credentialStateOf(this.opts.nemaHome, a, codexHome),
      resolveModel: preferredModel,
      autoRouting: picked.autoRouting,
    });
    if (!route.ok) return { ok: false, error: route.error, code: route.code, ...(route.params ? { params: route.params } : {}) };
    const model = route.model === OPENCODE_DEFAULT_MODEL ? undefined : route.model;
    const decision = (m: string): RouteDecision => routeDecision(route, m);

    // OpenCode's sign-in is its own. `auth list` reads the CLI's store without exposing a credential; a
    // probe that cannot answer is left to the run rather than failing a task that may still work. The
    // probe is bounded by its own timeout; a cancellation that lands while it runs wins over its answer.
    if (signal?.aborted) return { ok: false, error: CANCELED };
    const auth = await (this.opts.authState ?? (() => readOpencodeAuthState({ bin: this.opts.opencodeBin })))();
    if (signal?.aborted) return { ok: false, error: CANCELED };
    if (auth === "signed_out") return { ok: false, ...SIGN_IN_FAILED, route: decision(route.model) };

    // The run's clock starts here: a stalled attachment download counts toward the timeout.
    const timeoutMs = task.limits?.timeoutMs ?? this.opts.timeoutMs ?? 600_000;
    const startedAt = Date.now();
    const clock = AbortSignal.timeout(timeoutMs);
    const loaded = await loadTaskAttachments(task, caps, signal ? AbortSignal.any([signal, clock]) : clock);
    if (signal?.aborted) return { ok: false, error: CANCELED };
    if (clock.aborted) return { ok: false, ...timedOut(task.limits ? Math.round(task.limits.timeoutMs / 60_000) : 10) };
    if (!loaded.ok) return loaded;

    let launch: OpencodeLaunch;
    try {
      launch = prepareOpencodeLaunch({
        nemaHome: this.opts.nemaHome,
        taskId: task.taskId,
        hubUrl: task.hubUrl,
        runToken: task.runToken,
        model,
        cliEntry: this.opts.cliEntry,
        execPath: this.opts.execPath ?? process.execPath,
        parentEnv: this.opts.parentEnv ?? process.env,
        proxyEnv: proxyEnvMode(config),
      });
    } catch (e) {
      return { ok: false, error: message(e) };
    }

    let skillRun: SkillRun | null = null;
    let reports: Promise<unknown>[] = [];
    let prompt = task.prompt;
    const files: string[] = [];
    // Attachments are staged apart from Skills: a staging failure loses input the task was given, so it
    // ends the task instead of falling into the Skills fallback below and running without them.
    try {
      // Images travel as files; text attachments are inlined as data blocks.
      const blocks: string[] = [];
      if (loaded.attachments.length > 0) {
        blocks.push(attachmentPreamble());
        const dir = path.join(launch.runDir, "attachments");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        loaded.attachments.forEach((a, index) => {
          if (a.kind === "text") {
            blocks.push(textAttachmentBlock(a));
            return;
          }
          blocks.push(attachmentLabel(a));
          const file = path.join(dir, attachmentFile(index, a.name));
          writeFileSync(file, a.bytes, { mode: 0o600 });
          files.push(file);
        });
      }
      if (blocks.length > 0) prompt = `${prompt}\n\n${blocks.join("\n\n")}`;
    } catch (e) {
      rmSync(launch.runDir, { recursive: true, force: true });
      return { ok: false, ...failed(e), route: decision(route.model) };
    }

    try {
      const prepared = await this.prepareSkills(task, launch, onEvent);
      skillRun = prepared.run;
      reports = prepared.reports;
      const sections: string[] = [];
      if (skillRun) sections.push(opencodeSkillsSection(skillRun.prep.copied.map((id) => skillRun!.skills.get(id)!)));
      // A Skill called by hand comes before the thread's ones.
      if (prepared.manual) sections.push(prepared.manual);
      if (skillRun?.preload) sections.push(skillRun.preload);
      if (sections.length > 0) prompt = `${prompt}\n\n${sections.join("\n\n")}`;
      if (files.length > 0) launch = { ...launch, args: withAttachmentArgs(launch.args, files) };
    } catch (e) {
      skillRun = null;
      onEvent({ type: "progress", text: `Skills 准备失败，本任务不使用 Skills：${message(e)}`, code: PROGRESS.skillsPrepareFailed, params: { error: message(e) } });
      if (files.length > 0) launch = { ...launch, args: withAttachmentArgs(launch.args, files) };
    }

    try {
      // The config was written before the snapshot was known; narrow its Skill/read allows to the copies
      // this task made (none when the Skills fallback ran), so a Skill OpenCode finds on its own — the
      // user's global ones above all — is neither listed for the model nor loadable by it.
      scopeOpencodeConfig(launch.configPath, launch.workDir, skillRun
        ? skillRun.prep.copied.map((id) => ({ folder: skillRun!.prep.folders.get(id)!, name: skillRun!.skills.get(id)?.meta.name }))
        : []);
      // A Room MCP server that cannot start leaves the run with no Room tools and no sign of it in the
      // CLI's output (verified against 2.3.2: nothing on stdout or stderr), so shake its hand first.
      if (!(await probeRoomMcp(launch, 8000, signal))) return { ok: false, ...(signal?.aborted ? { error: CANCELED } : ROOM_MCP_FAILED), route: decision(route.model) };
      const result = await this.execute(task, launch, onEvent, signal, prompt, Math.max(1, timeoutMs - (Date.now() - startedAt)), skillRun);
      return { ...result, route: decision(route.model) };
    } finally {
      if (reports.length > 0) {
        const settled = await settleReports(reports, 5000);
        if (settled.timedOut) onEvent({ type: "progress", text: "Skill 激活记录未能及时上报", code: PROGRESS.skillsActivationTimedOut });
        else if (settled.failed > 0) onEvent({ type: "progress", text: `${settled.failed} 条 Skill 激活记录上报失败`, code: PROGRESS.skillsActivationFailed, params: { count: settled.failed } });
      }
      rmSync(launch.runDir, { recursive: true, force: true });
    }
  }

  private accountSet(config: NemaConfig): RoutingAccounts {
    if (this.opts.accounts) return this.opts.accounts();
    return loadRoutingAccounts(this.opts.nemaHome, config, this.opts.codexHome ?? defaultCodexHome());
  }

  /** Copies the task's Skills into the run dir; `run` is null when the task runs without them. */
  private async prepareSkills(task: TaskAssign, launch: OpencodeLaunch, onEvent: (e: TaskEvent) => void): Promise<{ run: SkillRun | null; manual: string | null; reports: Promise<unknown>[] }> {
    const snapshot = await takeTaskSnapshot({ nemaHome: this.opts.nemaHome, claudeCodeOk: true, ...(task.projectSkills ? { projectSkills: task.projectSkills } : {}) });
    if (snapshot.warnings.length > 0) onEvent(notLoadedEvent(snapshot.warnings));
    const room = new RoomClient(task.hubUrl, task.runToken);
    const reports: Promise<unknown>[] = [];
    const report = async (id: string, revision: string) => {
      const reported = await room.reportSkillActivation(id, revision);
      if (!reported.ok) throw new Error(reported.error);
    };
    const readBody = (skill: SnapshotSkill) => readSkillBody(this.opts.nemaHome, skill, readRepoSkillFile);
    const finish = async (run: SkillRun | null) => {
      if (!task.manualSkill) return { run, manual: null, reports };
      const folder = run?.prep.folders.get(task.manualSkill.skillId);
      const section = await manualSection({
        snapshot,
        manual: task.manualSkill,
        readBody,
        more: () => (folder ? `剩下的部分用 read 读 skills/${folder}/SKILL.md；正文（frontmatter 之后）的前几行已附在这里。` : ""),
      });
      if (section.skill) trackReport(reports, report(section.skill.id, section.skill.revision));
      return { run, manual: section.text, reports };
    };
    if (snapshot.skills.length === 0) return finish(null);
    const prep = await prepareOpencodeSkills({ nemaHome: this.opts.nemaHome, runDir: launch.runDir, snapshot, readRepoFile: readRepoSkillFile });
    const reasons = { budget: "超过 50 MiB", changed: "文件已改变", unreadable: "无法读取" } as const;
    const reasonCodes = { budget: SKILL_WARNING.skippedBudget, changed: SKILL_WARNING.skippedChanged, unreadable: SKILL_WARNING.skippedUnreadable } as const;
    if (prep.skipped.length > 0) {
      onEvent(notLoadedEvent(prep.skipped.map((s) => ({ text: `${s.id}（${reasons[s.reason]}）`, code: reasonCodes[s.reason], params: { id: s.id } }))));
    }
    if (prep.copied.length === 0) return finish(null);
    const copied = { skills: snapshot.skills.filter((skill) => prep.copied.includes(skill.id)), warnings: [] };
    let preload: string | null = null;
    const retained = (task.retainedSkills ?? []).filter((id) => id !== task.manualSkill?.skillId);
    if (retained.length > 0) {
      const section = await preloadSection({ snapshot: copied, retained, readBody });
      preload = section.text;
      if (section.dropped.length > 0) onEvent(notPreloadedEvent(section.dropped));
    }
    return finish({ prep, skills: new Map(snapshot.skills.map((skill) => [skill.id, skill])), preload, reports, report });
  }

  private async execute(
    task: TaskAssign,
    launch: OpencodeLaunch,
    onEvent: (e: TaskEvent) => void,
    signal: AbortSignal | undefined,
    prompt: string,
    timeoutMs: number,
    skillRun: SkillRun | null = null,
  ): Promise<AgentResult> {
    const bin = this.opts.opencodeBin ?? "opencode";
    const maxToolCalls = task.limits?.maxToolCalls ?? MAX_TOOL_CALLS;
    const maxModelCalls = task.limits?.maxModelCalls;
    const minutes = task.limits ? Math.round(task.limits.timeoutMs / 60_000) : 10;
    const command = commandSpec(bin, launch.args, launch.env);
    let child: ChildProcess | OwnedHelperProcess;
    try {
      child = this.opts.ownedHelpers
        ? await this.opts.ownedHelpers.spawn(command.bin, command.args, {
          cwd: launch.workDir, env: launch.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, signal,
        })
        : spawn(command.bin, command.args, {
          cwd: launch.workDir, env: launch.env, stdio: ["pipe", "pipe", "pipe"], detached: true, windowsHide: true,
        });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).name === "AbortError") return { ok: false, error: CANCELED };
      return { ok: false, ...((error as NodeJS.ErrnoException).code === "ENOENT" ? NOT_FOUND : START_FAILED) };
    }
    const owned = "closed" in child;
    const closedPromise = owned
      ? (child as OwnedHelperProcess).closed
      : new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveClosed) => {
        (child as ChildProcess).once("close", (code, closeSignal) => resolveClosed({ code, signal: closeSignal }));
      });

    return new Promise((resolve) => {
      let settled = false;
      let closed = false;
      let toolCount = 0;
      let stepCount = 0;
      let stepText = "";
      let lastText: string | null = null;
      let reply: string | null = null;
      let buf = "";
      let stderrBuf = "";
      const seen = new Set<string>();

      const killTree = () => {
        if (owned) {
          child.kill("SIGKILL");
          return;
        }
        const pid = (child as ChildProcess).pid;
        if (pid === undefined || pid <= 0 || pid === process.pid) return;
        if (process.platform === "win32") {
          spawnSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
          return;
        }
        try {
          process.kill(-pid, "SIGKILL");
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code !== "ESRCH" && code !== "EPERM") throw e;
        }
      };

      const finish = (result: AgentResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        killTree();
        if (closed) return resolve(result);
        void closedPromise.then(() => resolve(result));
      };
      const cancel = () => finish({ ok: false, error: CANCELED });

      const skillCall = (id: string) => {
        if (!skillRun) return;
        const revision = skillRun.skills.get(id)!.revision;
        onEvent({ type: "tool_call", text: `读取 Skill ${id}（${revision}）`, code: PROGRESS.skillsRead, params: { id, revision, file: "" } });
        trackReport(skillRun.reports, skillRun.report(id, revision));
      };

      const handle = (line: string) => {
        if (settled) return;
        const ev = parseOpencodeLine(line);
        if (ev.kind === "ignore") return;
        if (ev.kind === "failure") {
          const limited = /limit|quota|usage/i.test(`${ev.type ?? ""} ${ev.message ?? ""}`);
          return finish({ ok: false, ...(limited ? LIMIT_FAILED : isSignInFailure(ev.type, ev.message) ? SIGN_IN_FAILED : RUN_FAILED) });
        }
        if (ev.kind === "text") {
          stepText += ev.text;
          if (ev.text.trim() !== "") lastText = stepText;
          return onEvent({ type: "progress", text: ev.text });
        }
        if (ev.kind === "step") {
          // One finished step is one model call; the budget the hub set is enforced here, the way the
          // tool-call budget is, because `opencode run` has no flag for it.
          stepCount += 1;
          if (maxModelCalls !== undefined && stepCount > maxModelCalls) return finish({ ok: false, ...modelLimit(maxModelCalls) });
          if (ev.reason === "stop") reply = stepText.trim() !== "" ? stepText : lastText;
          stepText = "";
          return;
        }
        if (!isFinalTool(ev.status)) return;
        if (ev.id !== null) {
          if (seen.has(ev.id)) return;
          seen.add(ev.id);
        }
        // The execute sandbox is the only allowed tool besides Skills and reading a copied Skill.
        if (ev.tool !== "execute" && ev.tool !== "skill" && ev.tool !== "read") return finish({ ok: false, ...outside(ev.tool) });
        for (const nested of ev.nested) {
          if (!nested.tool.startsWith("room.")) return finish({ ok: false, ...outside(nested.tool) });
        }
        const calls = ev.nested.length > 0 ? ev.nested.length : 1;
        toolCount += calls;
        if (toolCount > maxToolCalls) return finish({ ok: false, ...toolLimit(maxToolCalls) });
        if (ev.nested.length > 0) {
          for (const nested of ev.nested) onEvent({ type: "tool_call", text: nested.tool });
        } else {
          onEvent({ type: "tool_call", text: ev.tool });
        }
        if (skillRun && ev.status === "completed") {
          if (ev.tool === "skill") {
            const id = skillIdFromCall(ev.input, skillRun.prep);
            if (id !== null) skillCall(id);
            else onEvent({ type: "progress", text: "认不出这次 Skill 调用的输入，没有记录它读取了哪个 Skill。", code: PROGRESS.skillsCallUnrecognized });
          } else if (ev.tool === "read") {
            const id = skillIdFromRead(ev.input, skillRun.prep, launch.workDir);
            if (id !== null) skillCall(id);
          }
        }
      };

      const take = (chunk: string) => {
        if (settled) return;
        buf += chunk;
        let nl: number;
        while (!settled && (nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl);
          buf = buf.slice(nl + 1);
          handle(line);
        }
        // A line that never ends would grow the buffer until the task timeout; the CLI's lines are
        // events, none of them anywhere near this size.
        if (!settled && buf.length > MAX_LINE_BYTES) finish({ ok: false, ...RUN_FAILED });
      };

      const timer = setTimeout(() => finish({ ok: false, ...timedOut(minutes) }), timeoutMs);
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
      child.stdout?.setEncoding("utf8");
      child.stderr?.setEncoding("utf8");
      if (!owned) {
        (child as ChildProcess).on("spawn", () => { if (settled) killTree(); });
        (child as ChildProcess).on("error", (err: NodeJS.ErrnoException) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener("abort", cancel);
          killTree();
          resolve({ ok: false, ...(err.code === "ENOENT" ? NOT_FOUND : START_FAILED) });
        });
      }
      child.stdout?.on("data", take);
      child.stderr?.on("data", (chunk: string) => {
        const room = STDERR_CAP - stderrBuf.length;
        if (room <= 0) return;
        stderrBuf += chunk.length > room ? chunk.slice(0, room) : chunk;
      });
      child.stdin?.on("error", () => {});
      const onClose = (info: { code: number | null; signal: NodeJS.Signals | null }) => {
        closed = true;
        killTree();
        if (settled) return;
        if (buf.trim()) handle(buf);
        buf = "";
        if (settled) return;
        // A reply the CLI gave and then crashed under is not a success: the exit is part of the result,
        // the same way the Claude Code adapter treats a nonzero exit after its result event.
        if (info.code !== 0 || info.signal !== null) {
          return finish({ ok: false, ...(AUTH_STDERR.test(stderrBuf) ? SIGN_IN_FAILED : RUN_FAILED) });
        }
        // Text that arrives after the final step_finish — the CLI reconciles parts it streamed past —
        // belongs to the reply; without this the stored answer loses its tail.
        if (reply !== null && stepText.trim() !== "") reply += stepText;
        if (reply !== null && reply.trim() !== "") return finish({ ok: true, reply });
        finish({ ok: false, ...(AUTH_STDERR.test(stderrBuf) ? SIGN_IN_FAILED : RUN_FAILED) });
      };
      if (owned) void closedPromise.then(onClose);
      else (child as ChildProcess).once("close", (code, closeSignal) => onClose({ code, signal: closeSignal }));
      try {
        child.stdin?.end(prompt);
      } catch {
        // The child can exit before the prompt is written.
      }
    });
  }
}
