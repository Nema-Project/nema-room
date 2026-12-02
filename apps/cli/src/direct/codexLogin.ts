import { closeSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkCodexAuth } from "../codex/isolation.js";
import { CodedError, TASK_ERROR, type CodeParams } from "@nema/shared";
import { NotPrivateFileError, openPrivateFileChecked } from "../secrets/permissions.js";
import type { StoredAuth } from "./authStore.js";
import { decodeJwtPayload, jwtExp } from "./jwt.js";

// Hermes `_import_codex_cli_tokens` (hermes_cli/auth_codex.py): read `$CODEX_HOME/auth.json`
// (default ~/.codex) and use tokens.access_token / tokens.refresh_token only while the access
// token is unexpired. Never write that file. Nema also does not refresh it: a refresh rotates
// the single-use refresh token and invalidates the Codex CLI's own login.

export const CODEX_AUTH_CLAIM = "https://api.openai.com/auth";

/**
 * Coded (#299 batch 3a): each refusal has a code, so a task that fails on it is shown in the user's language.
 * The `checkCodexAuth` preflight refusals carry the missing-login and keyring codes.
 */
export class CodexLoginError extends CodedError {
  constructor(code: string | undefined, message: string, params?: CodeParams) {
    // An empty code is not a code: `codedFields` drops it, so the failure is shown as text.
    super(code ?? "", message, params);
    this.name = "CodexLoginError";
  }
}

export function defaultCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.CODEX_HOME?.trim();
  return raw ? raw : path.join(os.homedir(), ".codex");
}

type AuthClaim = { chatgpt_account_id?: unknown; chatgpt_data_residency?: unknown; chatgpt_compute_residency?: unknown };

function authClaim(accessToken: string): AuthClaim {
  try {
    const claim = decodeJwtPayload(accessToken)[CODEX_AUTH_CLAIM];
    return claim && typeof claim === "object" && !Array.isArray(claim) ? (claim as AuthClaim) : {};
  } catch {
    return {};
  }
}

/** Account headers Hermes sends on chatgpt.com/backend-api/codex. A malformed token yields none. */
export function codexAccountHeaders(accessToken: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const claim = authClaim(accessToken);
  if (typeof claim.chatgpt_account_id === "string" && claim.chatgpt_account_id !== "") {
    headers["ChatGPT-Account-ID"] = claim.chatgpt_account_id;
  }
  const residency = claim.chatgpt_data_residency ?? claim.chatgpt_compute_residency;
  if (typeof residency === "string" && residency.trim() !== "") headers["x-openai-internal-codex-residency"] = residency.trim();
  return headers;
}

export type CodexCliTokens = { accessToken: string; refreshToken: string; accountId?: string; exp: number | null };

/**
 * Read the Codex CLI login. Throws CodexLoginError when it cannot be used. Does not write the file.
 *
 * The file is opened with `openPrivateFileChecked`, which refuses a symlink, checks that the file really is
 * a regular file, verifies the Windows DACL, and checks the POSIX mode and owner of the opened descriptor: a
 * login other users can read is not a login Nema should send to a provider, whichever platform it is on.
 * The tokens are taken from the bytes read through that descriptor.
 */
export function readCodexCliTokens(codexHome: string, now = Date.now()): CodexCliTokens {
  const checked = checkCodexAuth(codexHome);
  if (!checked.ok) throw new CodexLoginError(checked.kind === "keyring" ? TASK_ERROR.codexLoginKeyring : TASK_ERROR.codexLoginMissing, checked.error);
  let raw: string;
  try {
    const fd = openPrivateFileChecked(checked.authPath);
    try {
      raw = readFileSync(fd, "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    const authPath = checked.authPath;
    if (code === "ELOOP") throw new CodexLoginError(TASK_ERROR.codexLoginSymlink, `The Codex login file ${authPath} is a symbolic link; reading was refused.`, { path: authPath });
    const why = e instanceof Error ? e.message : String(e);
    // A file other users can read: its own code and an English detail, not the Chinese sentence inside `error`.
    if (e instanceof NotPrivateFileError) throw new CodexLoginError(TASK_ERROR.codexLoginNotPrivate, `Cannot read the Codex login file ${authPath}: it is not a private file (permissions or owner do not match).`, { path: authPath });
    // A refused Windows ACL keeps its own code and params (file name, reason word), not its bilingual sentence.
    if (e instanceof CodedError && e.code === TASK_ERROR.secretFileAclUnverifiable) {
      const acl = typeof e.params?.acl === "string" ? e.params.acl : "rejected";
      throw new CodexLoginError(e.code, `Cannot read the Codex login file ${authPath}: the private Windows ACL could not be verified (${acl}).`, e.params);
    }
    throw new CodexLoginError(TASK_ERROR.codexLoginUnreadable, `Cannot read the Codex login file ${authPath}: ${why}`, { path: authPath, error: why });
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // No parser diagnostic here, in the text or the params: V8 quotes a window of the input in some of
    // its messages, the input is a credential file, and the params are stored and broadcast by the hub.
    throw new CodexLoginError(TASK_ERROR.codexLoginUnreadable, `Cannot read the Codex login file ${checked.authPath}: it is not valid JSON.`, { path: checked.authPath, error: "it is not valid JSON" });
  }
  const tokens = parsed && typeof parsed === "object" ? (parsed as { tokens?: unknown }).tokens : undefined;
  const access = tokens && typeof tokens === "object" ? (tokens as { access_token?: unknown }).access_token : undefined;
  const refresh = tokens && typeof tokens === "object" ? (tokens as { refresh_token?: unknown }).refresh_token : undefined;
  if (typeof access !== "string" || access === "" || typeof refresh !== "string" || refresh === "") {
    throw new CodexLoginError(
      TASK_ERROR.codexLoginNoTokens,
      `The Codex login file ${checked.authPath} has no usable access_token and refresh_token. Run \`codex login\` again.`,
      { path: checked.authPath },
    );
  }
  const exp = jwtExp(access);
  // Hermes import uses skew 0: only a numeric exp at or before now is expired. A missing exp is kept.
  if (exp !== null && exp * 1000 <= now) {
    throw new CodexLoginError(
      TASK_ERROR.codexLoginExpired,
      `The Codex access token has expired (${checked.authPath}). Open Codex once so it refreshes the login. Nema only reads this file and never refreshes it, so it does not invalidate Codex's own login.`,
      { path: checked.authPath },
    );
  }
  const accountId = authClaim(access).chatgpt_account_id;
  return { accessToken: access, refreshToken: refresh, accountId: typeof accountId === "string" && accountId !== "" ? accountId : undefined, exp };
}

/**
 * Token source for authMode=compat. Re-reads the Codex file on every call, including after a 401,
 * so a token Codex itself rotated is picked up. Never refreshes and never writes the file.
 */
export class CodexFileTokenSource {
  constructor(private readonly codexHome: string, private readonly now: () => number = Date.now) {}

  async getAccessToken(opts: { force?: boolean; rejectedAccessToken?: string; signal?: AbortSignal } = {}): Promise<{ accessToken: string; auth: StoredAuth }> {
    opts.signal?.throwIfAborted();
    const t = readCodexCliTokens(this.codexHome, this.now());
    if (opts.rejectedAccessToken !== undefined && t.accessToken === opts.rejectedAccessToken) {
      throw new CodexLoginError(TASK_ERROR.codexLoginRejected, "The model API rejected the current Codex login. Nema does not refresh ~/.codex/auth.json. Log in again in Codex and retry.");
    }
    const auth: StoredAuth = {
      version: 1,
      mode: "compat",
      clientId: "codex-cli-file",
      tokens: { access_token: t.accessToken, refresh_token: t.refreshToken },
      accountId: t.accountId,
      lastRefresh: new Date(this.now()).toISOString(),
    };
    return { accessToken: t.accessToken, auth };
  }

  async recordAuthError(): Promise<void> {
    /* The Codex file is not ours to annotate. */
  }
}
