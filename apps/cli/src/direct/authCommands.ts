import { CodedError, TASK_ERROR } from "@nema/shared";
import { spawn } from "node:child_process";
import { secretTerminalError, storedAclTerminalMessage } from "../secrets/terminalError.js";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
import { browserCommand } from "../platform.js";
import { configTerminalError, DEFAULT_BYOK_BASE_URL, loadConfig, type NemaConfig } from "../config.js";
import { AuthStore, RELOGIN_MESSAGE, ReloginRequiredError, TransientAuthError, UNUSABLE_FILE_MESSAGE, type Refresher, type StoredAuth } from "./authStore.js";
import { CodexFileTokenSource, CodexLoginError, defaultCodexHome, readCodexCliTokens } from "./codexLogin.js";
import { jwtExp } from "./jwt.js";
import { LockTimeoutError, withFileLock } from "./lock.js";
import { cliVersion, siwcLogin, siwcRefresher, type SiwcEndpoints } from "./siwc.js";
import { BYOK_PROFILE, ByokRejectedError, COMPAT_PROFILE, listModels, ModelApiError, modelListTerminalMessage, ModelQuotaError, outputText, SIWC_PROFILE, streamResponse, type TokenSource, type TransportProfile } from "./transport.js";
import { byokKeyPath, ByokTokenSource, readByokKey } from "./byok.js";

// `nema auth login|byok|status|logout|probe`. Nothing here ever prints a token.

export { authByok } from "./byok.js";

export type Out = { log: (s: string) => void; error: (s: string) => void };

/** Why the saved provider's model catalog could not be read. The message is the reason, never an upstream body. */
export class ModelsListError extends Error {
  constructor(readonly reason: "not_applicable" | "not_connected" | "list_failed") {
    super(reason);
    this.name = "ModelsListError";
  }
}
export const consoleOut: Out = { log: (s) => console.log(s), error: (s) => console.error(s) };

const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));
const tail4 = (s: string | undefined) => (s ? `…${s.slice(-4)}` : "unknown");
const NOT_LOGGED_IN = "Not logged in to direct mode; run nema auth login in a terminal";

/** Opens the system browser without a shell; the URL is printed if launching fails. */
export function defaultOpenBrowser(url: string): void {
  const command = browserCommand(url);
  try {
    const child = spawn(command.bin, command.args, { stdio: "ignore", detached: true, windowsHide: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* the URL is printed anyway */
  }
}

export async function authLogin(o: {
  nemaHome: string;
  out: Out;
  openBrowser?: (url: string) => void;
  port?: number;
  timeoutMs?: number;
  endpoints?: SiwcEndpoints;
  /** Codex CLI home for authMode=compat. Defaults to $CODEX_HOME or ~/.codex. */
  codexHome?: string;
  signal?: AbortSignal;
  requireTrustedAuthorizeUrl?: boolean;
  redactCallbackErrors?: boolean;
  /** The account directory to log into; `nemaHome` when omitted (spec 2026-10-31 §3.1). */
  baseDir?: string;
}): Promise<number> {
  let authMode: string;
  try {
    ({ authMode } = loadConfig(o.nemaHome));
  } catch (e) {
    o.out.error(configTerminalError(e));
    return 1;
  }
  if (authMode === "compat") return confirmCodexLogin(o);
  const open = o.openBrowser ?? defaultOpenBrowser;
  try {
    const auth = await siwcLogin({
      nemaHome: o.nemaHome,
      port: o.port,
      timeoutMs: o.timeoutMs,
      endpoints: o.endpoints,
      signal: o.signal,
      requireTrustedAuthorizeUrl: o.requireTrustedAuthorizeUrl,
      redactCallbackErrors: o.redactCallbackErrors,
      baseDir: o.baseDir,
      openBrowser: (url) => {
        o.out.log(`Complete "Sign in with ChatGPT" in your browser. If the browser did not open, visit:\n${url}`);
        try {
          open(url);
        } catch {
          /* printed above */
        }
      },
    });
    o.out.log(`Logged in: mode siwc, account ${tail4(auth.accountId)}, client id ${auth.clientId}`);
    return 0;
  } catch (e) {
    o.out.error(`Login failed: ${secretTerminalError(e)}`);
    return 1;
  }
}

function confirmCodexLogin(o: { out: Out; codexHome?: string }): number {
  try {
    const t = readCodexCliTokens(o.codexHome ?? defaultCodexHome());
    const exp = t.exp === null ? "unknown" : new Date(t.exp * 1000).toISOString();
    o.out.log(`Using the Codex login: account ${tail4(t.accountId)}, access token expires ${exp}. Nema only reads that file; it never refreshes or rewrites it.`);
    return 0;
  } catch (e) {
    o.out.error(e instanceof CodexLoginError ? e.message : `Login failed: ${errMessage(e)}`);
    return 1;
  }
}

/**
 * BYOK has no login: report the saved endpoint, model and whether the key file is usable, from the same config
 * snapshot that selected this branch. The key is never printed. Only codex-direct uses BYOK, so under another
 * adapter the settings are shown as unused and the status is not healthy.
 */
function byokStatus(o: { nemaHome: string; out: Out }, config: NemaConfig): number {
  o.out.log("Mode: byok");
  o.out.log(`adapter: ${config.adapter}`);
  o.out.log(config.byokBaseUrl ? `base URL: ${config.byokBaseUrl}` : `base URL: ${DEFAULT_BYOK_BASE_URL} (default)`);
  o.out.log(config.model ? `Model: ${config.model}` : "Model: not set (BYOK needs a model; run nema config set model <name>)");
  let keyOk = false;
  const present = keyFilePresence(byokKeyPath(o.nemaHome));
  if (present === "missing") {
    o.out.log("API key: not saved (pass the key to nema auth byok on standard input)");
  } else if (present !== "present") {
    o.out.log(`API key: unusable (cannot check the key file: ${errMessage(present.error)})`);
  } else {
    try {
      readByokKey(o.nemaHome);
      keyOk = true;
      o.out.log("API key: saved");
    } catch (e) {
      o.out.log(`API key: unusable (${secretTerminalError(e)})`);
    }
  }
  if (config.adapter !== "codex-direct") {
    o.out.log(`The current adapter does not use BYOK: ${config.adapter} uses its own credentials. To use BYOK, run nema config set adapter codex-direct`);
    return 1;
  }
  return keyOk && config.model ? 0 : 1;
}

/** lstat, so a dangling symlink counts as present (then unusable). Only ENOENT means missing; other errors are kept. */
function keyFilePresence(file: string): "present" | "missing" | { error: unknown } {
  try {
    lstatSync(file);
    return "present";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : { error: e };
  }
}

export function authStatus(o: { nemaHome: string; out: Out; codexHome?: string }): number {
  let config: NemaConfig;
  try {
    config = loadConfig(o.nemaHome);
  } catch (e) {
    o.out.error(configTerminalError(e));
    return 1;
  }
  const { authMode } = config;
  if (authMode === "compat") return confirmCodexLogin(o) === 0 ? 0 : 1;
  if (authMode === "byok") return byokStatus(o, config);
  const { auth, reason } = new AuthStore(o.nemaHome, siwcRefresher).inspect();
  if (!auth) {
    o.out.log(reason === "unusable" ? UNUSABLE_FILE_MESSAGE : NOT_LOGGED_IN);
    return 1;
  }
  o.out.log(`Mode: ${auth.mode}`);
  o.out.log(`Account: ${tail4(auth.accountId)}`);
  o.out.log(`client id: ${auth.clientId}`);
  if (auth.tokens.refresh_token === "") {
    o.out.log("Token: expired; log in again (nema auth login)");
  } else {
    const exp = jwtExp(auth.tokens.access_token);
    o.out.log(`access token expires: ${exp === null ? "unknown" : new Date(exp * 1000).toISOString()}`);
  }
  o.out.log(`Last refresh: ${auth.lastRefresh}`);
  if (auth.lastAuthError) {
    const e = auth.lastAuthError;
    o.out.log(`Last auth error: ${e.code} (${lastAuthTerminalMessage(e)}) at ${e.at}`);
  }
  return 0;
}

export async function authLogout(o: { nemaHome: string; out: Out; lockTimeoutMs?: number }): Promise<number> {
  const store = new AuthStore(o.nemaHome, siwcRefresher);
  if (!existsSync(o.nemaHome)) {
    o.out.log("No direct login.");
    return 0;
  }
  try {
    await withFileLock(path.join(o.nemaHome, "auth.lock"), async () => store.clear(), { timeoutMs: o.lockTimeoutMs ?? 15_000 });
  } catch (e) {
    if (e instanceof LockTimeoutError) {
      o.out.error("Timed out waiting for the credential lock (another nema process may be refreshing the login); retry nema auth logout later");
      return 1;
    }
    throw e;
  }
  o.out.log("Logged out of direct mode (auth.json deleted).");
  return 0;
}

const PROBE_PROMPT = "只回复 ok";
const PROBE_INSTRUCTIONS = "You are a connectivity probe. Reply with exactly what the user asks.";
const PROBE_TIMEOUT_MS = 60_000;
const RELOGIN_TERMINAL_MESSAGE = "The direct login has expired. Run nema auth login in a terminal.";

function lastAuthTerminalMessage(error: NonNullable<StoredAuth["lastAuthError"]>): string {
  if (error.message === RELOGIN_MESSAGE) return RELOGIN_TERMINAL_MESSAGE;
  if (error.code === "model_unauthorized") {
    // Decode the local message already saved in existing auth.json files.
    const rejected = /^模型接口仍返回 401（(.*)）$/s.exec(error.message);
    if (rejected) return `The model API still returned 401 (${rejected[1]})`;
  }
  if (error.code === "credential_persist_failed") return storedAclTerminalMessage(error.message);
  return error.message;
}

function probeTerminalError(error: unknown): string {
  if (error instanceof CodedError) {
    switch (error.code) {
      case TASK_ERROR.authRefreshRateLimited:
        return "Direct login refresh was rate limited. Try again later.";
      case TASK_ERROR.authRefreshRateLimitedFor:
        return `Direct login refresh was rate limited. Try again in about ${error.params?.seconds} seconds.`;
      case TASK_ERROR.authRefreshTimedOut:
        return `Direct login refresh timed out (${error.params?.seconds} seconds). Try again later.`;
      case TASK_ERROR.authLockTimedOut:
        return "Timed out waiting for the direct login credential lock. Try again later.";
      case TASK_ERROR.authRefreshNoAccessToken:
        return "The refresh response is missing access_token";
      case TASK_ERROR.authRefreshHttp:
        return `Direct login refresh failed (HTTP ${error.params?.status}). Try again later.`;
      case TASK_ERROR.authRefreshFailed:
        return `Direct login refresh failed: ${error.params?.error}`;
    }
    if (error instanceof TransientAuthError && error.cause !== undefined) {
      return `Direct login refresh failed: ${secretTerminalError(error.cause)}`;
    }
  }
  if (error instanceof ModelQuotaError) {
    const reason = [error.status === undefined ? "" : `HTTP ${error.status}`, error.code].filter(Boolean).join(" ") || "Unknown error";
    // The transport includes the provider's detail after the quota diagnostic.
    const detail = /）：([\s\S]*)$/.exec(error.message)?.[1];
    const reset = error.resetsAt === undefined ? "" : ` (resets at ${new Date(error.resetsAt).toJSON() ?? `${error.resetsAt} ms since epoch`})`;
    return `Subscription quota unavailable (${reason})${detail ? `: ${detail}` : ""}${reset}`;
  }
  if (error instanceof ByokRejectedError) return "API key rejected; run nema auth byok";
  if (error instanceof ModelApiError && error.status === undefined) {
    const connection = /^无法连接模型接口(?:（([A-Z0-9_]+)）)?$/.exec(error.message);
    if (connection) return connection[1] ? `Cannot connect to the model API (${connection[1]})` : "Cannot connect to the model API";
  }
  if (error instanceof ModelApiError && error.code === "stream_ended") {
    return "The model stream ended before the response completed.";
  }
  return modelListTerminalMessage(error) ?? secretTerminalError(error);
}

function reportProbeFailure(out: Out, error: unknown): number {
  out.error(error instanceof ReloginRequiredError ? RELOGIN_TERMINAL_MESSAGE : `Probe failed: ${probeTerminalError(error)}`);
  return 1;
}

export async function authProbe(o: {
  nemaHome: string;
  out: Out;
  apiBase?: string;
  refresher?: Refresher;
  forceRefresh?: boolean;
  codexHome?: string;
  signal?: AbortSignal;
}): Promise<number> {
  let authMode: string;
  try {
    ({ authMode } = loadConfig(o.nemaHome));
  } catch (e) {
    o.out.error(configTerminalError(e));
    return 1;
  }
  if (authMode === "compat") {
    const source = new CodexFileTokenSource(o.codexHome ?? defaultCodexHome());
    try {
      await source.getAccessToken({ signal: o.signal });
    } catch (e) {
      o.out.error(e instanceof CodexLoginError ? e.message : errMessage(e));
      return 1;
    }
    if (o.forceRefresh) o.out.log("Re-read the Codex login (Nema does not refresh that credential)");
    const profile = o.apiBase ? { ...COMPAT_PROFILE, baseUrl: o.apiBase } : COMPAT_PROFILE;
    return runProbe(o, source, profile, o.signal);
  }
  const config = loadConfig(o.nemaHome);
  if (config.authMode === "byok") {
    const profile = { ...BYOK_PROFILE, baseUrl: config.byokBaseUrl ?? BYOK_PROFILE.baseUrl };
    return runProbe(o, new ByokTokenSource(o.nemaHome), profile, o.signal);
  }
  const store = new AuthStore(o.nemaHome, o.refresher ?? siwcRefresher);
  const { auth, reason } = store.inspect();
  if (!auth || auth.tokens.refresh_token === "") {
    o.out.error(reason === "unusable" ? UNUSABLE_FILE_MESSAGE : NOT_LOGGED_IN);
    return 1;
  }
  if (auth.mode !== "siwc") {
    o.out.error("The current login is not in siwc mode; for compat mode, set authMode to compat.");
    return 1;
  }
  const profile = o.apiBase ? { ...SIWC_PROFILE, baseUrl: o.apiBase } : SIWC_PROFILE;
  if (o.forceRefresh) {
    const before = auth.lastRefresh;
    try {
      const { auth: current } = await store.getAccessToken({ force: true, signal: o.signal });
      o.out.log(current.lastRefresh !== before ? `Token force-refreshed (${current.lastRefresh})` : "Token not refreshed");
    } catch (e) {
      return reportProbeFailure(o.out, e);
    }
  }
  return runProbe(o, store, profile, o.signal);
}

async function runProbe(o: { nemaHome: string; out: Out }, source: TokenSource, profile: TransportProfile, ownerSignal?: AbortSignal): Promise<number> {
  try {
    const ctx = { auth: source, profile, version: cliVersion(), signal: ownerSignal ? AbortSignal.any([ownerSignal, AbortSignal.timeout(PROBE_TIMEOUT_MS)]) : AbortSignal.timeout(PROBE_TIMEOUT_MS) };
    const models = await listModels(ctx);
    o.out.log(`Available models (${models.length}): ${models.join(", ") || "none"}`);
    if (models.length === 0) {
      o.out.error("Probe failed: the model list is empty");
      return 1;
    }
    const { model: configured } = loadConfig(o.nemaHome);
    const model = configured && models.includes(configured) ? configured : models[0]!;
    let streamed = "";
    const r = await streamResponse(
      {
        model,
        instructions: PROBE_INSTRUCTIONS,
        input: [{ type: "message", role: "user", content: [{ type: "input_text", text: PROBE_PROMPT }] }],
        tools: [],
        reasoning: { effort: "low", summary: "auto" },
        sessionId: randomUUID(),
      },
      { ...ctx, onTextDelta: (t) => (streamed += t) },
    );
    o.out.log(`Model: ${model}`);
    if (r.status !== "completed") {
      o.out.error(`Probe failed: incomplete response (${r.incompleteReason ?? "incomplete"})`);
      return 1;
    }
    o.out.log(`Result: ${(outputText(r.items) || streamed).trim()}`);
    return 0;
  } catch (e) {
    return reportProbeFailure(o.out, e);
  }
}

/** Listed models for the saved provider. Does not send a generation request. */
export async function listConfiguredModels(o: {
  nemaHome: string;
  codexHome?: string;
  refresher?: Refresher;
  signal?: AbortSignal;
}): Promise<string[]> {
  let config;
  try {
    config = loadConfig(o.nemaHome);
  } catch {
    throw new ModelsListError("list_failed");
  }
  // Only a codex-direct account lists models through Nema; the CLI-backed runtimes pick their own.
  if (config.adapter === "claude-code" || config.adapter === "opencode") throw new ModelsListError("not_applicable");
  const signal = o.signal ? AbortSignal.any([o.signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000);
  let source: TokenSource;
  let profile: TransportProfile;
  try {
    if (config.authMode === "compat") {
      source = new CodexFileTokenSource(o.codexHome ?? defaultCodexHome());
      await source.getAccessToken({ signal });
      profile = COMPAT_PROFILE;
    } else if (config.authMode === "byok") {
      source = new ByokTokenSource(o.nemaHome);
      await source.getAccessToken({ signal });
      profile = { ...BYOK_PROFILE, baseUrl: config.byokBaseUrl ?? BYOK_PROFILE.baseUrl };
    } else {
      const store = new AuthStore(o.nemaHome, o.refresher ?? siwcRefresher);
      const { auth } = store.inspect();
      if (!auth || auth.tokens.refresh_token === "" || auth.mode !== "siwc") throw new ModelsListError("not_connected");
      await store.getAccessToken({ signal });
      source = store;
      profile = SIWC_PROFILE;
    }
  } catch (error) {
    if (error instanceof ModelsListError) throw error;
    throw new ModelsListError("not_connected");
  }
  try {
    return await listModels({ auth: source, profile, version: cliVersion(), signal });
  } catch {
    throw new ModelsListError("list_failed");
  }
}
