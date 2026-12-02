import { lstatSync } from "node:fs";
import path from "node:path";
import { AuthStore, usableSiwcLogin } from "../direct/authStore.js";
import { readCodexCliTokens } from "../direct/codexLogin.js";
import { assertPrivateAcl, privateModeMatches, privateOwnerMatches } from "../secrets/permissions.js";
import { readSecretLine } from "../secrets/file.js";
import { accountDir } from "./store.js";
import { hasSymlinkedComponent } from "./paths.js";
import { legacyFileName } from "./legacy.js";
import { IMPLICIT_ACCOUNT_ID, type Account } from "./schema.js";

/**
 * Where an account keeps its credential, and whether that credential can be used right now. A state is
 * only ever "connected" / "missing" / "unusable": the value itself never leaves `readAccountSecret`,
 * and no caller of this module needs it (spec 2026-10-31 §3.3).
 */

export type CredentialState = "connected" | "missing" | "unusable";

/** `inspect()` never refreshes, so it needs no refresher; a throwing one keeps that true by accident-proof. */
const neverRefresh = async (): Promise<never> => {
  throw new Error("credential inspection never refreshes");
};

const KEY_FILE = "key";
const TOKEN_FILE = "token";
const AUTH_FILE = "auth.json";

/** The paths this account is expected to own. `compat` owns none: it reads the Codex CLI's own login. */
export function accountCredentialFiles(nemaHome: string, account: Account): string[] {
  if (account.id === IMPLICIT_ACCOUNT_ID) return legacyFiles(nemaHome, account);
  const dir = accountDir(nemaHome, account.id);
  // OpenCode owns no Nema credential file: its sign-in is the CLI's own store, shared by every account.
  if (account.adapter === "opencode") return [];
  if (account.adapter === "claude-code") return [path.join(dir, TOKEN_FILE)];
  if (account.authMode === "byok") return [path.join(dir, KEY_FILE)];
  if (account.authMode === "siwc") return [path.join(dir, AUTH_FILE)];
  return []; // compat
}

/**
 * The pre-accounts file for the synthesized account (D-6). These are the paths 0.2.0 used, unchanged, so
 * a user who never touches account settings keeps exactly the layout and files they had.
 *
 * The path is checked exactly like the account layout's: a linked home (or a linked component below it)
 * is not a layout this store would read, so reporting a credential as connected through it would claim a
 * file the rest of the account code refuses to touch. Throws instead; the caller reports "unusable".
 */
function legacyFiles(nemaHome: string, account: Account): string[] {
  const name = legacyFileName(account);
  if (name === null) return [];
  const file = path.join(nemaHome, name);
  if (hasSymlinkedComponent(nemaHome, file)) {
    throw new Error("Nema 主目录或凭据路径是符号链接，已拒绝读取旧凭据。");
  }
  return [file];
}

/**
 * True when the file is a private, owned, regular file. Symlinks, foreign owners and wider modes fail, and
 * on Windows the real DACL is checked: the synthetic mode bits there do not describe who can read it.
 */
function privateStat(file: string): boolean {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) return false;
  if (!privateModeMatches(stat) || !privateOwnerMatches(stat)) return false;
  assertPrivateAcl(file);
  return true;
}

/**
 * A key or token file's state, judged by the same rules `readAccountSecret` applies when the value is
 * actually used: private, owned, and one non-empty line without control characters. An empty or malformed
 * file is "unusable", not "connected", so the settings page cannot claim a credential works when it does not.
 */
function fileState(file: string): CredentialState {
  try {
    if (!privateStat(file)) return "unusable";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unusable";
  }
  try {
    // Route through the real reader with its real rules rather than re-implementing them here: one
    // non-empty line, no control characters, private and owned.
    return readSecretLine(file, "missing", "invalid") !== "" ? "connected" : "unusable";
  } catch {
    return "unusable";
  }
}

/**
 * Names of credential files this account should not have. Spec §3.2: a directory holding more than one
 * kind, or a kind that does not belong to this account, is ambiguous; none of them is trusted.
 *
 * Only "no such file" counts as absent. Any other failure to look (permissions, I/O) means the check did
 * not happen, and a check that did not happen must not be reported as "none found": that would let a
 * compat account claim connected while an unreadable conflicting credential sits in its directory.
 */
function foreignCredentialFiles(nemaHome: string, account: Account): string[] {
  if (account.id === IMPLICIT_ACCOUNT_ID) return foreignLegacyFiles(nemaHome, account);
  const dir = accountDir(nemaHome, account.id);
  const expected = path.basename(accountCredentialFiles(nemaHome, account)[0] ?? "");
  const foreign: string[] = [];
  for (const name of [KEY_FILE, TOKEN_FILE, AUTH_FILE]) {
    if (name === expected) continue;
    try {
      lstatSync(path.join(dir, name));
      foreign.push(name);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
  }
  return foreign;
}


/**
 * The other legacy credential kinds lying beside the synthesized account's own (spec §3.2).
 *
 * The synthesized account reads one legacy file, but a user who switched auth mode can leave another kind
 * behind (`byok-key` next to `auth.json`). Reading that account as connected would hide the ambiguity the
 * same rule forbids for stored accounts, so the presence of any other kind makes it unusable. The paths are
 * the legacy paths themselves, checked like every other account path: a link is not a credential here.
 */
function foreignLegacyFiles(nemaHome: string, account: Account): string[] {
  const own = path.basename(accountCredentialFiles(nemaHome, account)[0] ?? "");
  const foreign: string[] = [];
  for (const legacyName of ["byok-key", "claude-code-token", "auth.json"]) {
    if (legacyName === own) continue;
    const file = path.join(nemaHome, legacyName);
    if (hasSymlinkedComponent(nemaHome, file)) continue;
    try {
      lstatSync(file);
      foreign.push(legacyName);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw e;
    }
  }
  return foreign;
}

/** Why the Codex CLI login cannot be used, or null when it can be. */
function codexLoginProblem(codexHome: string): "missing" | "unusable" | null {
  const file = path.join(codexHome, "auth.json");
  try {
    if (!privateStat(file)) return "unusable";
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "unusable";
  }
  try {
    readCodexCliTokens(codexHome);
    return null;
  } catch {
    // The file is there but Nema cannot use it: expired, tokenless, keyring-backed or unreadable.
    return "unusable";
  }
}

/**
 * The synthesized account's own credential, judged only by its own file (D-6).
 *
 * The account-layout rule that "a directory may hold one kind only" is not applied to it, because that
 * "directory" is the whole home: `config.json` lives there, and a user who switched from a key to a login
 * has always been allowed to keep both files. Applying the rule refused runs that 0.2.0 performed.
 *
 * A parsed SIWC record counts as connected even when it cannot refresh. The token source has a sentence for
 * that ("log in again"), and it is the one this account has always printed; deciding it here would replace it
 * with the generic "file unusable".
 */
export function implicitCredentialState(nemaHome: string, account: Account): CredentialState {
  // The token source of every other kind answers with its own sentence, so nothing is decided here.
  if (account.adapter !== "codex-direct" || account.authMode !== "siwc") return "connected";
  let file: string;
  try {
    const files = accountCredentialFiles(nemaHome, account);
    const expected = files[0];
    if (expected === undefined) return "connected";
    file = expected;
  } catch {
    return "unusable";
  }
  const inspected = new AuthStore(nemaHome, neverRefresh, Date.now, { baseDir: path.dirname(file) }).inspect();
  if (inspected.auth) return "connected";
  return inspected.reason === "unusable" ? "unusable" : "missing";
}

/**
 * The synthesized account's own legacy credential as first-run readiness sees it (#302 D-1). Read-only: no
 * refresh, no network, and the value never leaves the file readers.
 *
 * Unlike `implicitCredentialState`, which routing keeps as it is so the 0.2.0 sentences stay the ones a task
 * prints, every kind is judged here: a first-run user with no key or token must not be told they are set up.
 * SIWC is judged like a stored account's login (`usableSiwcLogin` on the parsed record), BYOK and Claude by
 * the key/token file rules, compat by the Codex CLI's own login. The "one kind per directory" rule is still
 * not applied, for the reason given on `implicitCredentialState`: that directory is the whole home.
 */
export function implicitCredentialReadiness(nemaHome: string, account: Account, codexHome: string): CredentialState {
  if (account.id !== IMPLICIT_ACCOUNT_ID) throw new Error("implicitCredentialReadiness judges only the synthesized account");
  // OpenCode's sign-in is the CLI's own store; readiness asks the CLI separately, never this file reader.
  if (account.adapter === "opencode") return "connected";
  if (account.adapter === "codex-direct" && account.authMode === "compat") return codexLoginProblem(codexHome) ?? "connected";
  let file: string | undefined;
  try {
    file = accountCredentialFiles(nemaHome, account)[0];
  } catch {
    // A linked home or credential path: nothing under it is read.
    return "unusable";
  }
  if (file === undefined) return "missing";
  if (account.adapter === "codex-direct" && account.authMode === "siwc") {
    const inspected = new AuthStore(nemaHome, neverRefresh, Date.now, { baseDir: path.dirname(file) }).inspect();
    if (inspected.auth) return usableSiwcLogin(inspected.auth) ? "connected" : "unusable";
    return inspected.reason === "unusable" ? "unusable" : "missing";
  }
  return fileState(file);
}

export function accountCredentialState(
  nemaHome: string,
  account: Account,
  codexHome: string,
): { state: CredentialState; files: string[] } {
  // OpenCode owns no Nema credential file; its sign-in belongs to the CLI and is judged at run time.
  if (account.adapter === "opencode") return { state: "connected", files: [] };
  let files: string[];
  try {
    files = accountCredentialFiles(nemaHome, account);
  } catch {
    // A symlinked or reserved account directory: nothing under it can be trusted.
    return { state: "unusable", files: [] };
  }

  let foreign: string[];
  try {
    foreign = foreignCredentialFiles(nemaHome, account);
  } catch {
    // The directory could not be inspected: an unverified account is not a connected one.
    return { state: "unusable", files };
  }

  if (account.adapter === "codex-direct" && account.authMode === "compat") {
    // A compat account owns no files, so any credential of its own contradicts what it claims to be.
    if (foreign.length > 0) return { state: "unusable", files };
    const problem = codexLoginProblem(codexHome);
    return { state: problem === null ? "connected" : problem, files };
  }

  if (foreign.length > 0) return { state: "unusable", files };

  const expected = files[0];
  if (expected === undefined) return { state: "missing", files };

  // A siwc login is a whole StoredAuth record. AuthStore already knows how to judge one (trusted stat,
  // owner, O_NOFOLLOW open, schema), so ask it rather than half-checking the file here.
  if (account.adapter === "codex-direct" && account.authMode === "siwc") {
    const inspected = new AuthStore(nemaHome, neverRefresh, Date.now, { baseDir: path.dirname(expected) }).inspect();
    // SIWC has its own requirements on top of "the file parses"; the store's parser cannot know them.
    if (inspected.auth) return { state: usableSiwcLogin(inspected.auth) ? "connected" : "unusable", files };
    return { state: inspected.reason === "unusable" ? "unusable" : "missing", files };
  }

  return { state: fileState(expected), files };
}
