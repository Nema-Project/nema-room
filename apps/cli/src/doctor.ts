import { execFile } from "node:child_process";
import { secretTerminalError } from "./secrets/terminalError.js";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { commandSpec } from "./platform.js";
import { requireSystemGit, systemGitTerminalMessage } from "./systemGit.js";
import { claudeTokenPath, readClaudeToken } from "./claude/token.js";
import { readOpencodeAuthState } from "./opencode/auth.js";
import { checkCodexAuth } from "./codex/isolation.js";
import type { NemaConfig } from "./config.js";
import { AuthStore, UNUSABLE_FILE_MESSAGE } from "./direct/authStore.js";
import { readByokKey } from "./direct/byok.js";
import { readCodexCliTokens } from "./direct/codexLogin.js";
import { jwtExp } from "./direct/jwt.js";
import { siwcRefresher } from "./direct/siwc.js";
import { graphifyInstallStatus, graphifyTerminalMessage, type GraphifyOpts } from "./repos/graphify.js";
import { REPORT_AGENTS, reportHookInstalled } from "./report/install.js";
import { reportTokenPath } from "./report/token.js";
import { githubTokenPath, githubTokenTerminalError, readGithubToken } from "./secrets/github.js";
import { hasSymlinkedComponent, strandedRetireClaims } from "./accounts/paths.js";

const execFileAsync = promisify(execFile);

export type DoctorCheck = { name: string; ok: boolean; detail: string };
export type DoctorOpts = {
  codexBin: string;
  userCodexHome: string;
  hubUrl: string;
  tokenFile: string;
  /** Where Nema's own direct login lives (`<nemaHome>/auth.json`). */
  nemaHome: string;
  /** The configured adapter: a missing login only fails the check when this is codex-direct. */
  adapter: NemaConfig["adapter"];
  /** Defaults to siwc. compat reads the Codex CLI login instead of ~/.nema/auth.json. */
  authMode?: NemaConfig["authMode"];
  model?: NemaConfig["model"];
  /** For tests: production passes nothing and resolves graphify like the daemon (env, component store, old payload). */
  graphify?: GraphifyOpts;
  /** Home dir holding ~/.claude and ~/.codex for the report-hook rows. Defaults to os.homedir(). */
  agentHome?: string;
  /** For tests: production runs `github-mcp-server` from PATH. */
  githubMcpServerBin?: string;
};

export function defaultTokenFile(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.NEMA_DATA_DIR || path.join(os.homedir(), ".nema", "data");
  const dir = raw === "~" ? os.homedir() : raw.startsWith("~/") ? path.join(os.homedir(), raw.slice(2)) : raw;
  return path.join(dir, "daemon-token");
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function version(bin: string, args: string[]): Promise<string> {
  const command = commandSpec(bin, args);
  const { stdout } = await execFileAsync(command.bin, command.args, { timeout: 10_000, windowsHide: true });
  return stdout.trim().split("\n")[0] ?? "";
}

/** Direct-login status; never reveals token contents. */
function directLoginCheck(opts: DoctorOpts): DoctorCheck {
  const name = "Direct login";
  const required = opts.adapter === "codex-direct" && (opts.authMode ?? "siwc") !== "byok";
  if (opts.authMode === "byok") return { name, ok: true, detail: "Not checked (authMode=byok uses a BYOK key)" };
  if ((opts.authMode ?? "siwc") === "compat") {
    try {
      const t = readCodexCliTokens(opts.userCodexHome);
      const tail = t.accountId ? `, account …${t.accountId.slice(-4)}` : "";
      const exp = t.exp === null ? "expiry unknown" : `expires ${new Date(t.exp * 1000).toISOString()}`;
      return { name, ok: true, detail: `Logged in (compat, reading the Codex login${tail}, ${exp})` };
    } catch (e) {
      return { name, ok: !required, detail: e instanceof Error ? e.message : String(e) };
    }
  }
  const { auth, reason } = new AuthStore(opts.nemaHome, siwcRefresher).inspect();
  if (!auth) return { name, ok: !required, detail: reason === "unusable" ? UNUSABLE_FILE_MESSAGE : "Not logged in" };
  if (auth.tokens.refresh_token === "") return { name, ok: !required, detail: "Expired; run nema auth login" };
  const exp = jwtExp(auth.tokens.access_token);
  return { name, ok: true, detail: `Logged in (${auth.mode}, ${exp === null ? "expiry unknown" : `expires ${new Date(exp * 1000).toISOString()}`})` };
}

const CLAUDE_ONLY = "Not checked (only needed for adapter=claude-code)";
const OPENCODE_ONLY = "Not checked (only needed for adapter=opencode)";
const CLAUDE_MISSING = "claude not found. Install Claude Code and put it on your PATH first.";

async function claudeBinaryCheck(opts: DoctorOpts): Promise<DoctorCheck> {
  const name = "claude available";
  if (opts.adapter !== "claude-code") return { name, ok: true, detail: CLAUDE_ONLY };
  try {
    return { name, ok: true, detail: await version("claude", ["--version"]) };
  } catch {
    return { name, ok: false, detail: CLAUDE_MISSING };
  }
}

const OPENCODE_MISSING = "opencode not found. Install OpenCode (https://opencode.ai/docs/) and put it on your PATH first.";

async function opencodeBinaryCheck(opts: DoctorOpts): Promise<DoctorCheck> {
  const name = "opencode available";
  if (opts.adapter !== "opencode") return { name, ok: true, detail: OPENCODE_ONLY };
  try {
    return { name, ok: true, detail: await version("opencode", ["--version"]) };
  } catch {
    return { name, ok: false, detail: OPENCODE_MISSING };
  }
}

async function opencodeAuthCheck(opts: DoctorOpts): Promise<DoctorCheck> {
  const name = "OpenCode sign-in";
  if (opts.adapter !== "opencode") return { name, ok: true, detail: OPENCODE_ONLY };
  const state = await readOpencodeAuthState({ bin: "opencode" });
  if (state === "signed_in") return { name, ok: true, detail: "signed in (OpenCode's own store)" };
  if (state === "signed_out") return { name, ok: false, detail: "Not signed in. Run opencode auth login on this machine." };
  return { name, ok: false, detail: "Could not read OpenCode's sign-in state. Run opencode auth list to check it." };
}

function claudeTokenCheck(opts: DoctorOpts): DoctorCheck {
  const name = "Claude Code token";
  if (opts.adapter !== "claude-code") return { name, ok: true, detail: CLAUDE_ONLY };
  try {
    readClaudeToken(opts.nemaHome);
    return { name, ok: true, detail: `${process.platform === "win32" ? "private Windows ACL" : "mode 0600"} (${claudeTokenPath(opts.nemaHome)})` };
  } catch (e) {
    return { name, ok: false, detail: secretTerminalError(e) };
  }
}

const GRAPHIFY_STATE_LABEL: Record<string, string> = {
  "not-installed": "not installed",
  "lock-mismatch": "version mismatch (disabled)",
  failed: "last install failed",
  installing: "installing",
};

/**
 * Informational: Graphify is an optional component, so no state fails the doctor. The detail names the
 * state (installed version, not installed, installed for another lock, failed) and the way to install.
 */
async function graphifyCheck(opts: DoctorOpts): Promise<DoctorCheck> {
  const name = "graphify available";
  try {
    const status = await graphifyInstallStatus(opts.graphify);
    if (status.installed) return { name, ok: true, detail: status.detail };
    // The lock-error detail is a complete sentence of its own; the state label would misname it.
    if (status.reason === "lock-unreadable") return { name, ok: true, detail: status.detail };
    return { name, ok: true, detail: `${GRAPHIFY_STATE_LABEL[status.state] ?? status.state}: ${status.detail}` };
  } catch (e) {
    return { name, ok: true, detail: graphifyTerminalMessage(e) };
  }
}

function byokCheck(opts: DoctorOpts): DoctorCheck {
  const name = "BYOK";
  if (opts.adapter !== "codex-direct" || opts.authMode !== "byok") {
    return { name, ok: true, detail: "Not enabled (only needed for authMode=byok)" };
  }

  const problems: string[] = [];
  try {
    readByokKey(opts.nemaHome);
  } catch (e) {
    problems.push(secretTerminalError(e));
  }
  if (!opts.model) problems.push("model is not set; run nema config set model <name>");
  return {
    name,
    ok: problems.length === 0,
    detail: problems.length === 0 ? `${process.platform === "win32" ? "key uses a private Windows ACL" : "key file mode is 0600"}; model is set` : problems.join("; "),
  };
}

const GITHUB_MCP_SERVER_HINT = "https://github.com/github/github-mcp-server/releases";

/** Informational. A missing binary is the install hint, never a failed check. */
async function githubMcpServerCheck(opts: DoctorOpts): Promise<DoctorCheck> {
  const name = "github-mcp-server";
  try {
    return { name, ok: true, detail: `Available: ${await version(opts.githubMcpServerBin ?? "github-mcp-server", ["--version"])}` };
  } catch {
    return { name, ok: true, detail: `Not installed: download it from ${GITHUB_MCP_SERVER_HINT}` };
  }
}

/**
 * Informational: credential copies an interrupted migration left under a claim name.
 *
 * A leftover does *not* mean the account already holds the same credential. There are two ways one appears
 * (`strandedRetireClaims`): the process died mid-retirement, or the restore failed because the legacy name
 * was taken again — and in the second case the claimed file can be the *newer* copy while the account holds
 * an older one. So this only reports the names and tells the user to compare before deleting: recommending
 * removal outright could destroy the only current credential. Only the names are printed, never the
 * contents.
 */
function strandedClaimsCheck(opts: DoctorOpts): DoctorCheck {
  const name = "Migration leftovers";
  // A linked home is not a layout the account store reads, so nothing under it is reported as a leftover:
  // the names would describe a directory Nema refuses to use.
  if (hasSymlinkedComponent(opts.nemaHome, opts.nemaHome)) return { name, ok: true, detail: "Not checked (the Nema home directory is a symlink)" };
  const stranded = strandedRetireClaims(opts.nemaHome);
  if (stranded.length === 0) return { name, ok: true, detail: "None" };
  const paths = stranded.map((file) => path.join(opts.nemaHome, file)).join(", ");
  return {
    name,
    ok: true, // informational: a leftover never means the current login is unusable
    detail: `Found ${stranded.length} credential copies left behind while retiring old credentials (${paths}). They may be newer than the ones in the account, or just duplicates; compare their contents before deciding which to keep, and delete the ones you no longer need by hand.`,
  };
}

/** Informational; never reveals the token. */
function githubTokenCheck(opts: DoctorOpts): DoctorCheck {
  const name = "GitHub token";
  if (!existsSync(githubTokenPath(opts.nemaHome))) return { name, ok: true, detail: "Not present (run nema auth github to add one)" };
  try {
    readGithubToken(opts.nemaHome);
    return { name, ok: true, detail: `Present, ${process.platform === "win32" ? "private Windows ACL" : "mode 0600"} (${githubTokenPath(opts.nemaHome)})` };
  } catch (e) {
    return { name, ok: true, detail: githubTokenTerminalError(e) };
  }
}

export async function runDoctor(opts: DoctorOpts): Promise<DoctorCheck[]> {
  const checks: DoctorCheck[] = [];

  try {
    checks.push({ name: "git available", ok: true, detail: await requireSystemGit() });
  } catch (e) {
    checks.push({ name: "git available", ok: false, detail: systemGitTerminalMessage(e) });
  }

  // The codex binary is not used: Codex runs in-process. The row stays so a missing install is visible, and it never fails the check.
  const fileRequired = opts.adapter === "codex-direct" && (opts.authMode ?? "siwc") === "compat";
  try {
    checks.push({ name: "codex available", ok: true, detail: await version(opts.codexBin, ["--version"]) });
  } catch (e) {
    checks.push({ name: "codex available", ok: true, detail: `Not installed (Codex now runs direct; the CLI is not started): ${msg(e)}` });
  }

  const auth = checkCodexAuth(opts.userCodexHome);
  checks.push({
    name: "Codex login file",
    ok: auth.ok || !fileRequired,
    detail: auth.ok ? auth.authPath : fileRequired ? auth.error : "Not found (only needed for authMode=compat)",
  });

  checks.push(directLoginCheck(opts));
  checks.push(byokCheck(opts));

  const statusUrl = `${opts.hubUrl.replace(/\/+$/, "")}/api/daemon/status`;
  try {
    const res = await fetch(statusUrl, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as { connected?: boolean };
    checks.push({ name: "hub reachable", ok: true, detail: `${opts.hubUrl} (daemon ${body.connected ? "connected" : "not connected"})` });
  } catch (e) {
    checks.push({ name: "hub reachable", ok: false, detail: `Cannot reach ${statusUrl}: ${msg(e)}. Run npm run dev first` });
  }

  const hasToken = existsSync(opts.tokenFile);
  checks.push({
    name: "daemon token file",
    ok: hasToken,
    detail: hasToken ? opts.tokenFile : `${opts.tokenFile} not found. Start the hub first (it creates this file)`,
  });

  checks.push(await claudeBinaryCheck(opts));
  checks.push(claudeTokenCheck(opts));
  checks.push(await opencodeBinaryCheck(opts));
  checks.push(await opencodeAuthCheck(opts));
  checks.push(await graphifyCheck(opts));

  // Informational: the report hook and token never fail the doctor.
  const agentHome = opts.agentHome ?? os.homedir();
  for (const agent of REPORT_AGENTS) {
    checks.push({ name: `Report hook: ${agent}`, ok: true, detail: reportHookInstalled(agent, agentHome) ? "Installed" : "Not installed" });
  }
  checks.push({ name: "Report token", ok: true, detail: existsSync(reportTokenPath(opts.nemaHome)) ? "Present" : "Not present" });

  // Informational: the GitHub plugin is off by default.
  checks.push(await githubMcpServerCheck(opts));
  checks.push(githubTokenCheck(opts));
  checks.push(strandedClaimsCheck(opts));

  return checks;
}
