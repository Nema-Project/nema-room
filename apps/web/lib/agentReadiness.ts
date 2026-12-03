/**
 * First-run agent readiness on the web (#302 tasks 6 and 7): pure functions over the hub's
 * `GET /api/agent-readiness` answer. Nothing here talks to the hub or React; `useAgentReadiness` does.
 *
 * "configured" is never "verified" (spec D-3): the daemon read local files and ran `--version`, nothing more.
 * Every subject in the copy these steps point at is "the machine running the daemon" (D-9).
 */
import type {
  AgentReadinessResponse,
  ReadinessAccess,
  ReadinessReason,
  ReadinessRuntime,
  ReadinessState,
  RuntimeReadiness,
} from "@nema/shared";

export type ReadinessOverall = "ready" | "needs_setup" | "unknown";

/**
 * Why there is no reply to judge. Every one of them reads as `unknown` (D-7, D-8): an offline daemon (503), a
 * replaced connection (503 `readiness_stale`), a daemon that predates `agents.readiness` (501) or any other error.
 */
export type ReadinessFailure = { kind: "offline" | "stale" | "unsupported" | "error" };

/** A runtime row, full or trimmed: a trimmed reply carries only `runtime` and `state`. */
export type ReadinessRow = Pick<RuntimeReadiness, "runtime" | "state"> & Partial<Pick<RuntimeReadiness, "reason" | "cli" | "account">>;

const NEEDS_SETUP: ReadonlySet<ReadinessState> = new Set(["not_installed", "not_signed_in", "credential_unusable", "needs_model"]);

function isFailure(value: AgentReadinessResponse | ReadinessFailure): value is ReadinessFailure {
  return "kind" in value;
}

/** The row of the runtime the daemon's tasks use (`config.adapter`), if the reply has one. */
export function currentRow(reply: AgentReadinessResponse): ReadinessRow | null {
  return (reply.runtimes as ReadinessRow[]).find((row) => row.runtime === reply.current) ?? null;
}

/**
 * The overall state the guidance acts on (spec "三态与未知态"). Only the current runtime counts; the other one is
 * shown in settings and never starts guidance. Without a connected daemon there is nothing to judge (D-8).
 */
export function overall(result: AgentReadinessResponse | ReadinessFailure | null, connected: boolean): ReadinessOverall {
  if (!connected || !result || isFailure(result)) return "unknown";
  const row = currentRow(result);
  if (!row) return "unknown";
  if (row.state === "configured") return "ready";
  return NEEDS_SETUP.has(row.state) ? "needs_setup" : "unknown";
}

/**
 * The other runtime, when the current one needs setup and the other is already configured: a "switch to it"
 * candidate. Whether it is offered depends on `access` (task 7, `nextSteps`).
 */
export function alternative(reply: AgentReadinessResponse | null): { runtime: ReadinessRuntime } | null {
  if (!reply || overall(reply, true) !== "needs_setup") return null;
  const other = (reply.runtimes as ReadinessRow[]).find((row) => row.runtime !== reply.current && row.state === "configured");
  return other ? { runtime: other.runtime } : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Browser memory (D-6). Both keys are per hub and per user, so another person in the same browser profile, or the
// same person on another hub, inherits nothing. Storage can throw (private mode, quota, disabled): every read and
// write is wrapped, as in `lib/components.ts`, and a failure only means the guidance may show again.

const FIRST_READY_PREFIX = "nema.agentReadiness.firstReady:";
const DISMISSED_PREFIX = "nema.agentReadiness.dismissed:";

function scopeKey(hubOrigin: string, userId: string): string {
  return `${encodeURIComponent(hubOrigin)}|${encodeURIComponent(userId)}`;
}

export function firstReadyKey(hubOrigin: string, userId: string): string {
  return FIRST_READY_PREFIX + scopeKey(hubOrigin, userId);
}

/** Whether first-run readiness was reached (or "don't show again" chosen) on this hub by this user. */
export function hasFirstReadyMark(hubOrigin: string, userId: string): boolean {
  try {
    return localStorage.getItem(firstReadyKey(hubOrigin, userId)) !== null;
  } catch {
    return false;
  }
}

/**
 * Writes the permanent mark. Callers own the condition: for an automatic write that is a `ready` reply confirmed
 * by a status snapshot fetched after it (task 6 invariant); for a person's "don't show again" it is the click.
 */
export function writeFirstReadyMark(hubOrigin: string, userId: string, at: string = new Date().toISOString()): void {
  try {
    localStorage.setItem(firstReadyKey(hubOrigin, userId), at);
  } catch {
    /* storage unavailable: the guidance may show again, which is the person's own browser telling the truth */
  }
}

/** What a temporary dismissal remembers: only the triple (D-6). Any change to one of them shows the banner again. */
export type DismissalTriple = { runtime: ReadinessRuntime; state: ReadinessState; reason: ReadinessReason | null };

export function dismissalTriple(row: ReadinessRow): DismissalTriple {
  return { runtime: row.runtime, state: row.state, reason: row.reason ?? null };
}

export function rememberDismissal(hubOrigin: string, userId: string, row: ReadinessRow): void {
  try {
    localStorage.setItem(DISMISSED_PREFIX + scopeKey(hubOrigin, userId), JSON.stringify(dismissalTriple(row)));
  } catch {
    /* storage unavailable */
  }
}

export function isDismissed(hubOrigin: string, userId: string, row: ReadinessRow): boolean {
  let raw: string | null;
  try {
    raw = localStorage.getItem(DISMISSED_PREFIX + scopeKey(hubOrigin, userId));
  } catch {
    return false;
  }
  if (raw === null) return false;
  try {
    const saved = JSON.parse(raw) as Partial<DismissalTriple> | null;
    const now = dismissalTriple(row);
    return !!saved && saved.runtime === now.runtime && saved.state === now.state && (saved.reason ?? null) === now.reason;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Next steps (task 7, spec D-5, D-9, D-10). Structured actions, never copy: each names the i18n key a landing
// renders. Command text is not translated. The daemon machine already runs `nema`, so commands use the bare
// `nema` command; none of these is an install or `npx` form that would need the hub's version.

/** `source-installation` is where the guide starts the host daemon; the home card links it while offline (task 9). */
export type GuideTopic = "models" | "accounts" | "desktop" | "source-installation";
export type SettingsTarget = "model" | "components";

export type NextStep =
  | { kind: "settings-link"; tab: SettingsTarget; key: string }
  | { kind: "install-link"; command: string; url: string; key: string }
  | { kind: "command"; command: string; key: string; stdin?: true }
  | { kind: "guide"; topic: GuideTopic; key: string; note?: string }
  | { kind: "contact-owner"; who: "manager" | "owner"; key: string }
  | { kind: "switch-runtime"; runtime: ReadinessRuntime; key: string; command?: string };

export type NextStepContext = {
  access: ReadinessAccess;
  /** `LOCAL_HUB_MODE`: the desktop app's own hub. */
  localHubMode: boolean;
  /** Whether the desktop gateway's `/_nema/settings` answers, so the Model page can sign in or save a token. */
  settingsAvailable: boolean;
  /** The configured other runtime, from `alternative(reply)`; offered only with full access. */
  alternative?: { runtime: ReadinessRuntime } | null;
};

/**
 * Claude Code's official install page, for a row without its `cli` field. The daemon normally sends it; this is
 * the same address as `AGENT_CLIS` in `apps/cli/src/agentClis.ts`.
 */
const CLAUDE_INSTALL_URL = "https://code.claude.com/docs/en/setup";
/** OpenCode's official install page, for a row without its `cli` field. Same address as `AGENT_CLIS`. */
const OPENCODE_INSTALL_URL = "https://opencode.ai/docs/";

const K = "agentReadiness.step.";
const guide = (topic: GuideTopic, note?: string): NextStep => (note ? { kind: "guide", topic, key: `${K}guide`, note } : { kind: "guide", topic, key: `${K}guide` });
const cmd = (command: string, key: string, stdin = false): NextStep => (stdin ? { kind: "command", command, key: K + key, stdin: true } : { kind: "command", command, key: K + key });

/** The commands `routing/messages.ts` already names for a synthesized (legacy-path) account, per mode and state. */
function implicitCommands(row: ReadinessRow): NextStep[] | null {
  // OpenCode's sign-in is its own CLI's; there is no Nema token or key to write.
  if (row.runtime === "opencode") return [cmd("opencode auth login", "command.opencodeAuth")];
  const mode = row.runtime === "claude-code" ? "claude" : row.account?.authMode;
  if (mode === "claude") return [cmd("claude setup-token", "command.claudeSetupToken"), cmd("nema auth claude", "command.claudeSaveToken", true)];
  if (mode === "siwc") return [cmd("nema auth login", "command.siwcLogin")];
  if (mode === "byok") {
    return row.state === "needs_model"
      ? [cmd("nema config set model <name>", "command.byokModel")]
      : [cmd("nema auth byok", "command.byokKey", true)];
  }
  if (mode === "compat") {
    // An unusable login file is rewritten by `codex login` alone; a missing one is then confirmed by `nema auth login`.
    return row.state === "credential_unusable"
      ? [cmd("codex login", "command.codexLogin")]
      : [cmd("codex login", "command.codexLogin"), cmd("nema auth login", "command.compatConfirm")];
  }
  return null;
}

const MODEL_LINK_KEY: Partial<Record<ReadinessState, string>> = {
  not_signed_in: "openModel.signIn",
  credential_unusable: "openModel.credentialUnusable",
  needs_model: "openModel.needsModel",
};

/**
 * What the person can do next about one runtime row (spec D-5). `access` decides first: a trimmed reply gets only
 * "ask the person who runs that daemon" and the general guide — no command (not even `nema doctor`), install link,
 * settings link or runtime switch. With full access:
 * - `configured` needs nothing;
 * - `unknown` gets the check's explanation and the guide, never an install link (a broken shim is on the PATH);
 * - `not_installed` gets the official install link in every form, plus the desktop PATH hint (D-10);
 * - the desktop app with its settings page prefers a link to the Model page;
 * - elsewhere a synthesized account gets the CLI commands that write its legacy-path file, and a stored account
 *   (or no enabled account) is managed on the daemon machine, with `nema doctor` only as a supplementary check
 *   that cannot see stored accounts. OpenCode's own sign-in command still applies to a stored account, but
 *   `no_enabled_account` keeps the accounts guide — signing in does not enable an account.
 */
export function nextSteps(row: ReadinessRow, ctx: NextStepContext): NextStep[] {
  if (row.state === "configured") return [];
  if (ctx.access !== "full") {
    if (row.state === "unknown") return [guide("models", `${K}unknown.generic`)];
    return ctx.access === "owner_unknown"
      ? [{ kind: "contact-owner", who: "manager", key: `${K}contactManager` }, guide("models")]
      : [{ kind: "contact-owner", who: "owner", key: `${K}contactOwner` }, guide("models")];
  }
  if (row.state === "unknown") return [guide("models", `${K}unknown.${row.reason ?? "generic"}`)];

  const desktop = ctx.localHubMode && ctx.settingsAvailable;
  const steps: NextStep[] = [];

  if (row.state === "not_installed") {
    const opencode = row.runtime === "opencode";
    const command = row.cli?.command ?? (opencode ? "opencode" : "claude");
    steps.push({ kind: "install-link", command, url: row.cli?.installUrl ?? (opencode ? OPENCODE_INSTALL_URL : CLAUDE_INSTALL_URL), key: `${K}install` });
    if (ctx.localHubMode) steps.push(guide("desktop", `${K}desktopPath`));
    if (desktop) steps.push({ kind: "settings-link", tab: "components", key: `${K}openComponents` });
  } else {
    const stored = row.reason === "no_enabled_account" || !row.account || !row.account.implicit;
    // A stored OpenCode account is signed in with OpenCode's own CLI, so its sign-in command still
    // applies — unlike Nema's synthesized-account commands, which only write legacy-path files and
    // cannot touch a stored account. `needs_model` is already signed in, so it gets no auth command.
    const commands = stored
      ? row.runtime === "opencode" && row.state !== "needs_model" ? implicitCommands(row) : null
      : implicitCommands(row);
    if (desktop) {
      steps.push({ kind: "settings-link", tab: "model", key: K + (stored ? "openAccounts" : (MODEL_LINK_KEY[row.state] ?? "openModel.signIn")) });
      // OpenCode's sign-in cannot be done from the settings page — it is the CLI's own — so the command
      // is part of the next step on desktop too, not only in the browser.
      if (row.runtime === "opencode" && commands) steps.push(...commands);
    } else if (commands) {
      steps.push(...commands);
      // Signing in to OpenCode does not enable a Nema account: `no_enabled_account` still needs the
      // accounts-management guide after the sign-in command, not just the models guide.
      if (row.reason === "no_enabled_account") steps.push(guide("accounts", `${K}manageAccounts`));
      steps.push(guide("models"));
    } else {
      // The CLI's `auth` commands only write the synthesized account's legacy-path files, and no command manages
      // stored accounts (`apps/cli/src/index.ts`). `nema doctor` reads config.json and the legacy paths only.
      steps.push(guide("accounts", `${K}manageAccounts`), cmd("nema doctor", "doctor"));
    }
  }

  const alt = ctx.alternative;
  if (alt && alt.runtime !== row.runtime) {
    steps.push(desktop
      ? { kind: "switch-runtime", runtime: alt.runtime, key: `${K}switchInSettings` }
      : { kind: "switch-runtime", runtime: alt.runtime, key: `${K}switchCommand`, command: `nema config set adapter ${alt.runtime}` });
  }
  return steps;
}

/** The guide section for a topic, in the reader's language (`docs/guide.{en,zh,ja}.md` anchors). */
export function guideUrl(topic: GuideTopic, locale: string): string {
  const lang = locale === "zh" || locale === "ja" ? locale : "en";
  return `https://github.com/Nema-Project/nema-room/blob/main/docs/guide.${lang}.md#${topic}`;
}
