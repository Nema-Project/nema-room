import { randomUUID } from "node:crypto";
import { CodedError, PROGRESS, TASK_ERROR, type CodeParams, type RouteDecision, type TaskAssign, type TaskEvent } from "@nema/shared";
import { attachmentCapabilities, refusal } from "../attachments/capabilities.js";
import { attachmentLabel, attachmentPreamble, textAttachmentBlock } from "../attachments/blocks.js";
import { loadTaskAttachments, type LoadedAttachment } from "../attachments/fetch.js";
import { configError, loadConfig, type NemaConfig } from "../config.js";
import { failureFields } from "../routing/messages.js";
import type { AgentAdapter, AgentResult, CredentialReader } from "../daemon/runner.js";
import type { TaskOutputStream } from "../daemon/output.js";
import type { Account } from "../accounts/schema.js";
import { RoomClient } from "../room/client.js";
import { attachmentRejection, type ContentBlockOwner } from "./attachmentErrors.js";
import { ReloginRequiredError, type Refresher } from "./authStore.js";
import { CodexFileTokenSource, defaultCodexHome } from "./codexLogin.js";
import { DEFAULT_LIMITS, runToolLoop } from "./loop.js";
import { cachedModel, rememberModel } from "./modelCache.js";
import { MODEL_FROM_LIST, codexTransportFor, credentialStateOf, preferredModel, storedSecrets } from "../routing/accountAuth.js";
import { loadRoutingAccounts, type RoutingAccounts } from "../routing/accountSet.js";
import { Cooldowns, cooldownFor } from "../routing/cooldown.js";
import { AutoRouter, ReasoningGuard } from "../routing/auto.js";
import { classifyFailure, shouldSwitch, type RouteFailure } from "../routing/errors.js";
import { accountLabel, resolveRoute, routeDecision, type RouteResult } from "../routing/index.js";
import { roomTools } from "./tools.js";
import { prepareDirectSkills } from "../skills/direct.js";
import {
  ByokRejectedError,
  listModels,
  ModelApiError,
  ModelQuotaError,
  streamResponse,
  type InputContentPart,
  type InputItem,
  type TokenSource,
  type TransportContext,
  type TransportProfile,
} from "./transport.js";

// codex-direct (spec 6.7): runs Nema's own tool loop in the daemon against the Responses API with the user's
// Nema login. The model gets the 4 Room functions plus the task's plugin tools. Failures are reported, never retried via codex-cli.

export { NOT_LOGGED_IN } from "../routing/messages.js";
export const RUN_TIMEOUT_MESSAGE = "Codex 直连运行超时";
export const DIRECT_USER_TEXT = "请按上面的指令处理本次用户消息，并只通过提供的函数读写项目知识。";
export const MODEL_LIST_UNAVAILABLE = "无法读取模型列表，且这个账户从未成功读取过。请在账户设置中为它指定一个模型。";
const DEFAULT_TIMEOUT_MS = 600_000;
/** Minimum gap between streamed `agent_message` progress events. */
const PROGRESS_INTERVAL_MS = 500;
/** The hub shows progress as one replaced line; keep only the tail of long texts. */
const PROGRESS_MAX_CHARS = 2000;

export type CodexDirectAdapterOptions = {
  nemaHome: string;
  version: string;
  profile?: TransportProfile;
  timeoutMs?: number;
  now?: () => number;
  /** Token refresher (defaults to SIWC). Unused when authMode is compat or byok. */
  refresher?: Refresher;
  /** Codex CLI home whose auth.json compat mode reads. Defaults to $CODEX_HOME or ~/.codex. */
  codexHome?: string;
  /** Request body cap (defaults to MAX_DIRECT_REQUEST_BYTES); tests lower it. */
  maxRequestBytes?: number;
  /**
   * The accounts this daemon can route over, read fresh for each task. Defaults to reading `accounts.json`
   * (with the synthesized account when there is none) and the `config.json` projection.
   */
  accounts?: () => RoutingAccounts;
  /** Cooldowns shared by both adapters in one daemon process (spec §4.4 is process-wide). */
  cooldowns?: Cooldowns;
};

/**
 * How long the provider itself said to wait, when it said anything.
 *
 * Only a quota error carries a provider-stated reset today (`resetsAt`, from `resets_at` /
 * `resets_in_seconds`). A 429's `Retry-After` header is not surfaced by the transport, so for a plain rate
 * limit the cooldown falls back to its own documented rule of thumb rather than inventing a number here.
 */
function providerRetryAfterMs(e: unknown, now: number): number | undefined {
  if (e instanceof ModelQuotaError && e.resetsAt !== undefined) {
    const wait = e.resetsAt - now;
    return wait > 0 ? wait : undefined;
  }
  return undefined;
}

/** A route that cannot run: the sentence names the account and what is wrong with it, and the code says the same. */
function routeFailure(result: Extract<RouteResult, { ok: false }>): AgentResult {
  return { ok: false, error: result.error, code: result.code, ...(result.params ? { params: result.params } : {}) };
}

/** A failed run's text, with its code when it has one (#299 batch 3a, #499). */
function failed(e: unknown): { error: string; code?: string; params?: CodeParams } {
  if (e instanceof ModelQuotaError) return { error: errorMessage(e), ...quotaFields(e) };
  if (e instanceof ModelApiError) return { error: errorMessage(e), ...(e.ui ?? { code: TASK_ERROR.modelApiError, params: { detail: e.message } }) };
  return { error: errorMessage(e), ...failureFields(e) };
}

function quotaFields(e: ModelQuotaError): { code: string; params?: CodeParams } {
  if (e.code === "subscription_sharing_usage_unavailable") return { code: TASK_ERROR.modelQuotaUnavailable };
  if (e.code === "usage_not_included") return { code: TASK_ERROR.modelQuotaNotIncluded };
  if (e.resetsAt === undefined) return { code: TASK_ERROR.modelQuotaUsedUp };
  return { code: TASK_ERROR.modelQuotaUsedUpUntil, params: { time: formatLocalTime(e.resetsAt) } };
}

/**
 * The attachment parts of the first user message: preamble, then each attachment (native ones labeled), and
 * what each block of that message carries (index 0 is the user text the tool loop puts first).
 */
function attachmentParts(attachments: readonly LoadedAttachment[]): { parts: InputContentPart[]; blocks: ContentBlockOwner[] } {
  if (attachments.length === 0) return { parts: [], blocks: [] };
  const parts: InputContentPart[] = [{ type: "input_text", text: attachmentPreamble() }];
  const blocks: ContentBlockOwner[] = [null, null];
  for (const a of attachments) {
    if (a.kind === "text") {
      parts.push({ type: "input_text", text: textAttachmentBlock(a) });
      blocks.push({ kind: a.kind, name: a.name });
      continue;
    }
    const data = `data:${a.mime};base64,${a.bytes.toString("base64")}`;
    parts.push({ type: "input_text", text: attachmentLabel(a) });
    parts.push(a.kind === "image" ? { type: "input_image", image_url: data } : { type: "input_file", filename: a.name, file_data: data });
    blocks.push(null, { kind: a.kind, name: a.name });
  }
  return { parts, blocks };
}

class RunTimeoutError extends CodedError {
  constructor(timeoutMs: number) {
    super(TASK_ERROR.runTimedOut, RUN_TIMEOUT_MESSAGE, { agent: "Codex", minutes: Math.round(timeoutMs / 60_000) });
    this.name = "RunTimeoutError";
  }
}

const pad = (n: number) => String(n).padStart(2, "0");
/** Local time as `YYYY-MM-DD HH:mm`. */
export function formatLocalTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function errorMessage(e: unknown): string {
  if (e instanceof RunTimeoutError || e instanceof ReloginRequiredError || e instanceof ByokRejectedError) return e.message;
  if (e instanceof ModelQuotaError) {
    if (e.code === "subscription_sharing_usage_unavailable") return "订阅额度暂时不可用，请稍后重试";
    if (e.code === "usage_not_included") return "当前订阅不包含此用量";
    return "订阅额度已用完" + (e.resetsAt !== undefined ? `，预计 ${formatLocalTime(e.resetsAt)} 恢复` : "");
  }
  if (e instanceof ModelApiError) return "模型接口错误：" + e.message;
  return e instanceof Error ? e.message : String(e);
}

/** What has actually left the process, so a failure can say which model failed and whether text was seen. */
type SentState = { blocks?: ContentBlockOwner[]; model?: string; text?: boolean; wrote?: boolean };

/**
 * One account's credential and endpoint for as long as the task runs on it.
 *
 * A failover builds a new one rather than mutating the old: the token source is bound to a key or a login, and
 * reusing it would send the previous account's credential with the next account's model.
 */
type Session = {
  account: Account;
  /** The model to send, once known: undefined while an account that names none has not read its catalog yet. */
  model: string | undefined;
  /** The account's own setting, `MODEL_FROM_LIST` included: what a record says when nothing was sent. */
  configured: string;
  source: TokenSource;
  profile: TransportProfile;
};

type AccountPlanOptions = {
  route: Extract<RouteResult, { ok: true }>;
  nemaHome: string;
  codexHome: string;
  sent: SentState;
  cooldowns: Cooldowns;
  now?: () => number;
  refresher?: Refresher;
  profile?: TransportProfile;
  onEvent: (e: TaskEvent) => void;
  onCredential?: (read: CredentialReader) => void;
};

/**
 * Which account the task is on, and when to move to another one (spec 2026-10-31 §4.3, §4.4).
 *
 * It holds the two things a failover needs and keeps them consistent with each other:
 *
 *   - the current `Session`, rebuilt for each account (a new token source and a new endpoint profile);
 *   - the `ReasoningGuard`, which drops the reasoning produced before the last switch, because the next
 *     account cannot decrypt it.
 *
 * `advance()` is the only place a decision to move is made, and it takes the error rather than the call site
 * deciding: classification, the "is another account worth trying" rule, the cooldown, the progress line and the
 * reasoning drop all happen together or not at all. A manual run never reaches it.
 */
class AccountPlan {
  session: Session;
  private readonly auto: AutoRouter | null;
  private readonly guard = new ReasoningGuard();
  private readonly route: AccountPlanOptions["route"];
  private readonly o: AccountPlanOptions;

  constructor(o: AccountPlanOptions) {
    this.o = o;
    this.route = o.route;
    const candidates = o.route.autoCandidates;
    // Automatic mode only. A manual choice is the user's decision, so there is no list to move along and a
    // failure is reported rather than retried elsewhere.
    this.auto = candidates === undefined
      ? null
      : new AutoRouter({
        candidates,
        cooldowns: o.cooldowns,
        startedOutput: () => o.sent.text === true,
        onSwitch: (from, to, failure) => {
          // The guard is told before the request is made, not after: the very next call is already on the new
          // account and must not carry the old account's ciphertext.
          this.guard.switched();
          o.onEvent(switchEvent(from.account, to.account, failure));
        },
      });
    // The router starts on the account that was routed: `autoRoute` builds the candidate list with the chosen
    // account first, so the first pick is that account. Without it `current()` is null and every failure would
    // look like "nothing to move from", which is how a failover silently never happens.
    const first = this.auto?.next() ?? null;
    if (first === null) {
      this.session = this.build(o.route.account, o.route.model);
    } else {
      this.session = this.build(first.account, first.model);
    }
  }

  private build(account: Account, model: string): Session {
    const transport = codexTransportFor({
      nemaHome: this.o.nemaHome,
      account,
      codexHome: this.o.codexHome,
      ...(this.o.now ? { now: this.o.now } : {}),
      ...(this.o.refresher ? { refresher: this.o.refresher } : {}),
      ...(this.o.profile ? { profile: this.o.profile } : {}),
    });
    this.o.onCredential?.(() => storedSecrets(transport.source));
    return { account, model: model === MODEL_FROM_LIST ? undefined : model, configured: model, source: transport.source, profile: transport.profile };
  }

  /** The history to send on the current account: everything, minus reasoning from an account the task has left. */
  history(history: InputItem[]): InputItem[] {
    return this.guard.filter(history);
  }

  /**
   * The account that answers (or the one that just failed), and the record the message stores.
   *
   * In automatic mode both come from the router, so a reply that moved says who it ended on; in manual mode they
   * are the account the user named.
   */
  decision(model: string): RouteDecision {
    const current = this.auto?.current();
    const attempts = this.auto?.attempts() ?? [];
    const base = routeDecision(
      current === null || current === undefined ? this.route : { ...this.route, account: current.account, model: current.model },
      model,
    );
    if (attempts.length === 0) return base;
    // A failure with nowhere to move still belongs in the details panel. It is not a switch, so the reason
    // stays the one `resolveRoute` chose (`auto_primary`) rather than a code that says another account ran.
    if (!this.auto?.hasSwitched()) return { ...base, attempts };
    // Why automatic routing is on this account. A limit is worth its own code because it is the case the user
    // is most likely to want to understand afterwards ("it ran out and moved on"), while any other switch is a
    // generic failover. Both name the accounts that were passed over, in `attempts`.
    const limited = attempts.every((a) => a.failure === "rate_limit" || a.failure === "quota");
    return { ...base, reason: limited ? "auto_after_limit" : "auto_failover", attempts };
  }

  /**
   * Decides what a failed model call means, and moves the task when another account could do better.
   *
   * Returns true when the loop should call the model again on a different account. Anything else — a credential
   * problem, a policy refusal, a malformed request, output already streamed, or simply no account left — returns
   * false, and the caller rethrows the provider's own error so the user sees what actually happened.
   */
  advance(e: unknown): boolean {
    if (this.auto === null) return false;
    // Classified on the error alone: whether output has started decides whether the task may move, not what
    // kind of failure this was. A limit is a limit either way, and the account is cooled for it either way.
    const failure = classifyFailure(e, { startedOutput: false });
    if (!shouldSwitch(failure).switch) return false;
    const now = this.o.now ?? Date.now;
    // A write already landed (or might have), or this model call already streamed text the user has seen.
    // Another account must not take over: it could emit the write again, or continue the answer in another
    // model's voice (spec §4.3). The account is still cooled, so the next task does not start on an account
    // that just returned 429. Nothing is announced and this task does not retry.
    if (this.o.sent.wrote === true || this.o.sent.text === true) {
      const ms = cooldownFor(failure, providerRetryAfterMs(e, now()));
      if (ms !== null) this.o.cooldowns.mark(this.session.account.id, ms);
      return false;
    }
    if (this.auto.current() === null) return false;
    this.auto.recordFailure(failure, providerRetryAfterMs(e, now()), this.o.sent.model);
    const next = this.auto.next();
    if (next === null) return false;
    // The new account's own model and credential. `sent.model` is reset because the next request has not been
    // built yet: leaving the old value would name the failed account's model in the next failure line.
    this.session = this.build(next.account, next.model);
    this.o.sent.model = undefined;
    return true;
  }

}

/**
 * The progress line for a switch, naming both accounts and what made the task move.
 *
 * The text is the fallback for a hub or page that cannot localise it; the code carries the same facts, and its
 * `reason` is the `RouteFailure` itself, which the web already renders as `route.failure.<reason>` (#299 batch 1).
 * The reason comes from the same classification that allowed the switch, so the two cannot disagree.
 */
function switchEvent(from: Account, to: Account, failure: RouteFailure): TaskEvent {
  const why = failure === "rate_limit"
    ? "被限流"
    : failure === "quota"
      ? "额度用尽"
      : failure === "context"
        ? "上下文超出窗口"
        : "接口出错";
  const params = { from: accountLabel(from), to: accountLabel(to), reason: failure };
  return { type: "progress", text: `${params.from} ${why}，改用 ${params.to}`, code: PROGRESS.routeSwitch, params };
}

export class CodexDirectAdapter implements AgentAdapter {
  readonly name = "codex-direct";
  /**
   * The cooldown table for this adapter. The daemon passes one shared by both adapters; a caller that does
   * not still gets a single table for the life of this object, so a failure is visible to the next task.
   */
  private readonly cooldowns: Cooldowns;

  constructor(private readonly opts: CodexDirectAdapterOptions) {
    this.cooldowns = opts.cooldowns ?? new Cooldowns({ now: opts.now });
  }

  async run(task: TaskAssign, onEvent: (e: TaskEvent) => void, ownerSignal?: AbortSignal, output?: TaskOutputStream, onCredential?: (read: CredentialReader) => void): Promise<AgentResult> {
    if (ownerSignal?.aborted) return { ok: false, error: "Codex 直连运行已中止" };
    let config: NemaConfig;
    try {
      config = loadConfig(this.opts.nemaHome);
    } catch (e) {
      return { ok: false, ...failed(configError(e)) };
    }
    // An attachment this adapter cannot hand over fails the task before any routing or request (D-2). It is
    // about the adapter, not the account: the account's own declaration is the candidate filter's business.
    const refused = task.attachments?.length ? refusal(attachmentCapabilities({ ...config, adapter: "codex-direct" }), task.attachments) : null;
    if (refused) return { ok: false, ...refused };

    const codexHome = this.opts.codexHome ?? defaultCodexHome();
    let picked: RoutingAccounts | null = null;
    let routeError: ReturnType<typeof failed> | null = null;
    try {
      picked = this.accountSet(config);
    } catch (e) {
      // An unreadable account file is reported here rather than swallowed into "no account".
      routeError = failed(e);
    }
    if (!picked) return { ok: false, ...(routeError ?? { error: "无法读取账户设置" }) };
    const route = resolveRoute({
      task,
      config,
      adapter: "codex-direct",
      accounts: picked.accounts,
      bindings: picked.bindings,
      cooldowns: this.cooldowns,
      credentialOf: (a) => credentialStateOf(this.opts.nemaHome, a, codexHome),
      resolveModel: preferredModel,
      autoRouting: picked.autoRouting,
    });
    if (!route.ok) return routeFailure(route);

    // What each block of the first user message carries, so a provider error that points at one block names
    // that file. Created here rather than inside `execute` because the failover needs both facts while it is
    // still deciding: which model was actually sent, and whether the user has seen any text yet.
    const sent: SentState = {};

    // Built before the abort listener and the timer. `codexTransportFor` throws when the account is not a
    // codex-direct account; doing that after `setTimeout` would leave the timer running on a run that already
    // returned.
    let plan: AccountPlan;
    try {
      plan = new AccountPlan({
        route,
        nemaHome: this.opts.nemaHome,
        codexHome,
        sent,
        cooldowns: this.cooldowns,
        ...(this.opts.now ? { now: this.opts.now } : {}),
        ...(this.opts.refresher ? { refresher: this.opts.refresher } : {}),
        ...(this.opts.profile ? { profile: this.opts.profile } : {}),
        onEvent,
        ...(onCredential ? { onCredential } : {}),
      });
    } catch (e) {
      return { ok: false, ...failed(e), route: routeDecision(route, route.model) };
    }

    const ac = new AbortController();
    const abortFromOwner = () => ac.abort(ownerSignal?.reason ?? new Error("run stopped"));
    ownerSignal?.addEventListener("abort", abortFromOwner, { once: true });
    if (ownerSignal?.aborted) abortFromOwner();
    const timeout = new Promise<never>((_, reject) => {
      ac.signal.addEventListener("abort", () => reject(ac.signal.reason), { once: true });
    });
    timeout.catch(() => {});
    const timeoutMs = task.limits?.timeoutMs ?? this.opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => { output?.stop(); ac.abort(new RunTimeoutError(timeoutMs)); }, timeoutMs);

    // A rate-limited token refresh is the account's limit, same as a 429 on the model call, so automatic
    // routing tries the next account before any request. A dead login is not: `advance` leaves that in place.
    for (;;) {
      try {
        await plan.session.source.getAccessToken();
        break;
      } catch (e) {
        if (plan.advance(e)) continue;
        // A credential that cannot produce a token fails the task here, before any model request. The message
        // is the token source's own (it names the specific problem: a dead login, a refused key); the account it
        // belongs to travels in `route`, so the reply line and the stored metadata still say whose credential.
        //
        // The model recorded is the one the account is configured with, not a stand-in: nothing was sent, and
        // a placeholder here would put a model name in the failure line that the user never chose and no
        // provider ever saw.
        clearTimeout(timer);
        ownerSignal?.removeEventListener("abort", abortFromOwner);
        return { ok: false, ...failed(e), route: plan.decision(plan.session.model ?? plan.session.configured) };
      }
    }
    if (ownerSignal?.aborted) {
      clearTimeout(timer);
      ownerSignal?.removeEventListener("abort", abortFromOwner);
      return { ok: false, error: "Codex 直连运行已中止" };
    }

    const execution = this.execute(task, onEvent, plan, ac.signal, sent, output);
    try {
      // The race makes the timeout win even while waiting on a hub call or a token refresh.
      return await Promise.race([execution, timeout]);
    } catch (e) {
      const cause = ac.signal.reason instanceof RunTimeoutError ? ac.signal.reason : e;
      // The route is recorded even though the task failed: "which account failed" is exactly what someone
      // reading this conversation later will ask, and the reply that would have carried it never came.
      // An attachment rejection is its own sentence and code (#299 batch 3b); the cause's would describe another one.
      const rejected = attachmentRejection(cause, task.attachments ?? [], sent.blocks);
      return {
        ok: false,
        ...(rejected ?? failed(cause)),
        // `sent.model` is what reached the provider; nothing set it, so the run never got as far as a
        // request and the setting of the account it ended on is the honest answer.
        route: plan.decision(sent.model ?? plan.session.model ?? plan.session.configured),
      };
    } finally {
      clearTimeout(timer);
      if (!ac.signal.aborted) ac.abort(new Error("run finished"));
      ownerSignal?.removeEventListener("abort", abortFromOwner);
      // Owner-managed runs drain AuthStore refreshes with their independent deadline so a successful
      // token rotation is persisted before Runner releases the adapter slot. Preserve timeout return
      // behavior for legacy callers that do not supply an owner signal.
      if (ownerSignal) await execution.catch(() => {});
    }
  }

  private accountSet(config: NemaConfig): RoutingAccounts {
    if (this.opts.accounts) return this.opts.accounts();
    return loadRoutingAccounts(this.opts.nemaHome, config, this.opts.codexHome ?? defaultCodexHome());
  }

  private async execute(
    task: TaskAssign,
    rawOnEvent: (e: TaskEvent) => void,
    plan: AccountPlan,
    signal: AbortSignal,
    sent: SentState,
    output?: TaskOutputStream,
  ): Promise<AgentResult> {
    // After the run's signal fired (timeout or end) nothing more may reach the hub, even from late callbacks.
    const onEvent = (e: TaskEvent) => {
      if (!signal.aborted) rawOnEvent(e);
    };
    let config;
    try {
      config = loadConfig(this.opts.nemaHome);
    } catch (e) {
      throw configError(e);
    }
    const loaded = await loadTaskAttachments(task, attachmentCapabilities({ ...config, adapter: "codex-direct" }), signal);
    // Thrown with its code (#299 batch 3b) so the run's catch reports it like any other coded failure.
    if (!loaded.ok) throw loaded.code ? new CodedError(loaded.code, loaded.error, loaded.params) : new Error(loaded.error);
    // The transport context is per attempt, not per run: a failover swaps the credential and the endpoint
    // under it, so it is rebuilt from `plan.session` on every model call.
    const context = (): TransportContext => ({
      auth: plan.session.source, profile: plan.session.profile, version: this.opts.version, signal,
      ...(this.opts.maxRequestBytes !== undefined ? { maxRequestBytes: this.opts.maxRequestBytes } : {}),
    });
    const room = new RoomClient(task.hubUrl, task.runToken, signal);
    // Reports outlive the run's signal: a task that fails, times out or is stopped still leaves the thread
    // the Skills it read.
    const reportRoom = new RoomClient(task.hubUrl, task.runToken);
    const sessionId = randomUUID();
    const now = this.opts.now ?? Date.now;
    const skills = await prepareDirectSkills({
      nemaHome: this.opts.nemaHome,
      prompt: task.prompt,
      pluginToolNames: (task.pluginTools ?? []).map((tool) => tool.name),
      onEvent,
      ...(task.retainedSkills ? { retained: task.retainedSkills } : {}),
      ...(task.projectSkills ? { projectSkills: task.projectSkills } : {}),
      ...(task.manualSkill ? { manual: task.manualSkill } : {}),
      onActivated: async (id, revision) => {
        const reported = await reportRoom.reportSkillActivation(id, revision);
        if (!reported.ok) throw new Error(reported.error);
      },
    });
    const instructions = skills.instructions;
    const tools = [...roomTools(task.pluginTools), ...skills.tools];

    const first = attachmentParts(loaded.attachments);
    sent.blocks = first.blocks;
    let reply: string;
    try {
      ({ reply } = await runToolLoop({
        instructions,
        userText: DIRECT_USER_TEXT,
        userParts: first.parts,
        room,
        pluginTools: task.pluginTools,
        ...(skills.reader ? { skills: skills.reader } : {}),
        signal,
        ...(task.limits ? { limits: { ...DEFAULT_LIMITS, maxModelCalls: task.limits.maxModelCalls, maxToolCalls: task.limits.maxToolCalls } } : {}),
        onProgress: (text, coded) => onEvent({ type: "tool_call", text, ...coded }),
        onWrite: () => { sent.wrote = true; },
        // Only after a switch, and only for the reasoning items: the rest of the conversation is unchanged.
        // The loop-level filter: covers the normal case, where the account changed between two loop iterations.
        onBeforeCall: (history) => plan.history(history),
        call: async (input) => {
          // Throttled progress: the accumulated text of this model call, at most every PROGRESS_INTERVAL_MS.
          let text = "";
          let shown = "";
          let lastAt = -Infinity;
          // "Output has started" is about this model call. Text an earlier call streamed and finished is part of
          // the history the next account receives, and a switch happens between calls (spec §4.3).
          sent.text = false;
          const flush = () => {
            // Streamed text goes out as fragments, so the progress line does not repeat it.
            if (output || text === shown) return;
            shown = text;
            lastAt = now();
            onEvent({ type: "agent_message", text: text.slice(-PROGRESS_MAX_CHARS) });
          };
          for (;;) {
            // Each model call, and each retry on another account, starts the answer over.
            output?.newSegment();
            // The call's text is reported even when it fails: the user has seen those characters.
            try {
              // The model is resolved per attempt: a new account may name a different one, and an account with
              // no default is resolved from its own catalog the first time it is used. That read is inside the
              // `try` because it is the first request on an account a failover just moved to: its token refresh
              // can be rate limited like any other request, which is that account's limit, not the task's end.
              const model = plan.session.model ?? (await this.defaultModel(context(), plan.session.account));
              plan.session.model = model;
              sent.model = model;
              // Filtered again per attempt, because a switch happens *inside* this call: the loop's own
              // `onBeforeCall` ran once, before the account changed. Filtering is idempotent — each reasoning
              // item is tagged on first sighting and the tag decides its fate — so the two sites cannot disagree.
              const outgoing = plan.history(input);
              const response = await streamResponse(
                { model, instructions, input: outgoing, tools, reasoning: { effort: config.reasoningEffort, summary: "auto" }, sessionId },
                {
                  ...context(),
                  onTextDelta: (d) => {
                    text += d;
                    output?.write(d);
                    // Once a delta has reached the hub the answer has started, and no later failure may move
                    // the task to another account (spec §4.3).
                    sent.text = true;
                    if (now() - lastAt >= PROGRESS_INTERVAL_MS) flush();
                  },
                },
              );
              return response;
            } catch (e) {
              if (signal.aborted) throw e;
              // A failure the design says another account could answer. When `advance` returns false there is
              // nothing to move to, and the provider's own error is rethrown below so the user sees it.
              if (!plan.advance(e)) throw e;
              // The next attempt starts with a clean progress line: the text accumulated above belonged to the
              // account that failed, and the new account's answer must not be appended to it.
              text = "";
              shown = "";
              lastAt = -Infinity;
            } finally {
              // Whatever arrived before the failure (or the answer that succeeded) is shown once the attempt
              // settles; only the *switched-away* text is cleared, above.
              if (!signal.aborted) flush();
            }
          }
        },
      }));
    } finally {
      // A failed, timed-out or stopped task reports what it read before its run is aborted; a lost
      // report is a warning, never the task's outcome.
      if (skills.reader) {
        const reports = await skills.reader.settleReports(5000);
        if (reports.timedOut) onEvent({ type: "progress", text: "Skill 激活记录未能及时上报", code: PROGRESS.skillsActivationTimedOut });
        else if (reports.failed > 0) onEvent({ type: "progress", text: `${reports.failed} 条 Skill 激活记录上报失败`, code: PROGRESS.skillsActivationFailed, params: { count: reports.failed } });
      }
    }
    // The record names the account that produced this reply, which after a failover is not the routed one.
    return { ok: true, reply, route: plan.decision(plan.session.model ?? sent.model ?? "") };
  }

  /**
   * First listed model, remembered per account. When the list is unavailable (API error) or empty, the first
   * model of this account's last good list; with none, the task fails and asks the user to choose a model.
   * A login problem is never "unavailable": it is rethrown so the user is told to log in again (routing's own
   * classification decides what counts as one).
   */
  private async defaultModel(ctx: TransportContext, account: Account): Promise<string> {
    let first: string | undefined;
    try {
      first = (await listModels(ctx))[0];
    } catch (e) {
      if (!(e instanceof ModelApiError) || classifyFailure(e, { startedOutput: false }) === "auth") throw e;
    }
    if (first !== undefined) {
      rememberModel(this.opts.nemaHome, account.id, first);
      return first;
    }
    const cached = cachedModel(this.opts.nemaHome, account.id);
    if (cached !== undefined) return cached;
    throw new CodedError(TASK_ERROR.routeModelListUnavailable, MODEL_LIST_UNAVAILABLE, { account: accountLabel(account) });
  }
}
