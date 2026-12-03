import { execFile } from "node:child_process";
import { commandSpec } from "../platform.js";

/**
 * Whether the OpenCode CLI has at least one signed-in integration.
 *
 * Nema never reads or copies the credential: `opencode auth list` prints integration names only, and this
 * module keeps even those out of its answer. A Go subscription is just the integration the user signed in
 * with, so no provider-specific branch is needed here.
 *
 * `--standalone` uses a private server instead of the user's background one, which keeps readiness from
 * depending on a service the user may not have running. The command is local: it makes no model request.
 */

export type OpencodeAuthState = "signed_in" | "signed_out" | "error";

export type OpencodeAuthResult = { ok: boolean; stdout: string };

/** Runs `opencode auth list --standalone`; the default spawns the real CLI. */
export type OpencodeAuthRunner = (bin: string) => Promise<OpencodeAuthResult>;

const AUTH_TIMEOUT_MS = 10_000;

export function runOpencodeAuthList(bin: string): Promise<OpencodeAuthResult> {
  // Resolved the same way the version probe resolves it, so a Windows npm `.cmd` shim (which a bare-name
  // no-shell spawn cannot start) reads the same sign-in state the run itself would use.
  const spec = commandSpec(bin, ["auth", "list", "--standalone"]);
  return new Promise((resolve) => {
    execFile(spec.bin, spec.args, { timeout: AUTH_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 }, (error, stdout) => {
      resolve({ ok: error === null, stdout: typeof stdout === "string" ? stdout : "" });
    });
  });
}

/** `No authenticated integrations` is the CLI's own signed-out sentence; anything else non-empty is a login. */
export function judgeOpencodeAuth(result: OpencodeAuthResult): OpencodeAuthState {
  if (!result.ok) return "error";
  const text = result.stdout.trim();
  if (text === "" || /No authenticated integrations/i.test(text)) return "signed_out";
  return "signed_in";
}

export async function readOpencodeAuthState(o: { bin?: string; run?: OpencodeAuthRunner } = {}): Promise<OpencodeAuthState> {
  try {
    return judgeOpencodeAuth(await (o.run ?? runOpencodeAuthList)(o.bin ?? "opencode"));
  } catch {
    return "error";
  }
}
