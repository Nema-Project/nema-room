import path from "node:path";
import { secretTerminalError } from "../secrets/terminalError.js";
import { readSecretLine, readStdinLine, saveSecretLine, SecretFileError } from "../secrets/file.js";
import { CodedError, TASK_ERROR } from "@nema/shared";
import { accountCode, MISSING_BYOK_KEY } from "../routing/messages.js";
import type { Out } from "./authCommands.js";
import type { StoredAuth } from "./authStore.js";
import type { TokenSource } from "./transport.js";

const INVALID_KEY = "BYOK key must be a single non-empty line of text";
const SYMLINK_KEY = "BYOK key 文件是符号链接，已拒绝。";
/** Shared with the routing layer, so the sentence a run prints and the one the settings page shows agree. */
const MISSING_KEY = MISSING_BYOK_KEY;
const KEY_MODE = "BYOK key 文件权限必须是 0600";
const INVALID_STORED_KEY = "BYOK key 文件内容无效。请重新把钥匙从标准输入交给 nema auth byok。";

/**
 * Keeps BYOK's own wording for the helpers' generic errors. A refused read is coded (#299 batch 3a); a refused
 * save is only ever shown where it was typed, so it keeps its text alone.
 */
function byokError(e: unknown): unknown {
  if (!(e instanceof SecretFileError)) return e;
  if (e.kind === "invalid") return new Error(INVALID_KEY);
  return e.kind === "symlink" ? new CodedError(TASK_ERROR.byokKeySymlink, SYMLINK_KEY) : new CodedError(TASK_ERROR.byokKeyMode, KEY_MODE);
}

export const byokKeyPath = (nemaHome: string): string => path.join(nemaHome, "byok-key");

export function saveByokKey(nemaHome: string, key: string): void {
  try {
    saveSecretLine(byokKeyPath(nemaHome), key);
  } catch (e) {
    throw byokError(e);
  }
}

export function readByokKey(nemaHome: string): string {
  try {
    return readSecretLine(
      byokKeyPath(nemaHome),
      { code: accountCode(MISSING_KEY), message: MISSING_KEY },
      { code: TASK_ERROR.byokKeyInvalid, message: INVALID_STORED_KEY },
    );
  } catch (e) {
    throw byokError(e);
  }
}

export class ByokTokenSource implements TokenSource {
  constructor(private readonly nemaHome: string) {}

  async getAccessToken(_opts: { force?: boolean; rejectedAccessToken?: string; signal?: AbortSignal } = {}): Promise<{ accessToken: string; auth: StoredAuth }> {
    const accessToken = readByokKey(this.nemaHome);
    return {
      accessToken,
      auth: {
        version: 1,
        mode: "byok",
        clientId: "",
        tokens: { access_token: accessToken, refresh_token: "" },
        lastRefresh: "",
      },
    };
  }

  async recordAuthError(_reason: { code: string; message: string }, _forAuth: StoredAuth): Promise<void> {}
}

export async function authByok(o: { nemaHome: string; out: Out; stdin: NodeJS.ReadableStream }): Promise<number> {
  const key = await readStdinLine(o.stdin);
  try {
    saveByokKey(o.nemaHome, key);
    o.out.log("Saved the BYOK API key");
    return 0;
  } catch (e) {
    o.out.error(secretTerminalError(e));
    return 1;
  }
}
