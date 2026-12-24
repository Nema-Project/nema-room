// Agent CLIs (Codex, Claude Code) are never bundled or installed by Nema (#132 D-6 = A): this only reports
// whether one answers `--version` on PATH and, when not, where its official install instructions live.
import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { commandPathCandidates, commandSpec } from "./platform.js";

export type AgentCliId = "codex" | "claude-code" | "opencode";

export type AgentCliStatus = {
  id: AgentCliId;
  /** The command looked up on PATH. */
  command: string;
  installed: boolean;
  /** First line of `--version` when installed. */
  version: string | null;
  /** The vendor's own install instructions; Nema links to them and never runs an installer. */
  installUrl: string;
};

export const AGENT_CLIS: ReadonlyArray<{ id: AgentCliId; command: string; installUrl: string }> = [
  { id: "codex", command: "codex", installUrl: "https://developers.openai.com/codex/cli" },
  { id: "claude-code", command: "claude", installUrl: "https://code.claude.com/docs/en/setup" },
  { id: "opencode", command: "opencode", installUrl: "https://opencode.ai/docs/" },
];

const VERSION_TIMEOUT_MS = 10_000;
/** Grace after SIGTERM before SIGKILL: long enough for a running child that traps the signal to exit
 * (signal handling is immediate for a process that is already running), short enough that a child
 * ignoring the signal is killed promptly. The probe always ends by timeout + grace, even when a
 * descendant holds the inherited pipes open (see runVersion). */
const VERSION_KILL_GRACE_MS = 250;

/** Runs `<command> --version` and resolves with its stdout; rejects with the spawn error as Node reports it. */
export type VersionRunner = (command: string) => Promise<string>;

/** An aborted `signal` ends the command at once, without the grace. */
export async function runVersion(command: string, timeoutMs: number = VERSION_TIMEOUT_MS, signal?: AbortSignal): Promise<string> {
  const spec = commandSpec(command, ["--version"]);
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let graceTimer: NodeJS.Timeout | undefined;
    // execFile's callback waits for the stdio pipes to close, so a descendant that inherits
    // stdout/stderr can hold it open long after the direct child is gone. Collect stdout
    // ourselves so the probe can settle on the direct child's exit instead.
    let stdout = "";
    // The direct child's exit status as soon as it is observed, even before the deadline (#328):
    // when the bounded settlement below fires because a descendant still holds the pipes, a child
    // that had already exited successfully must not be discarded as a timeout.
    let exitCode: number | null | undefined;
    const clearTimers = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (graceTimer !== undefined) clearTimeout(graceTimer);
    };
    const timeoutError = () => Object.assign(new Error(`Command timed out after ${timeoutMs}ms: ${spec.bin} --version`), { killed: true, signal: "SIGTERM" });
    const child = execFile(spec.bin, spec.args, { windowsHide: true, signal }, (error, out) => {
      if (settled) return;
      settled = true;
      clearTimers();
      if (!error) return resolve(out);
      if (timedOut) return reject(timeoutError());
      reject(error);
    });
    // execFile rejects on an abort but only sends SIGTERM, which the child may ignore.
    signal?.addEventListener("abort", () => child.kill("SIGKILL"), { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.once("exit", (code) => {
      exitCode = code;
      // After the deadline fired, settle on the direct child's exit: `exit` fires when the child
      // terminates, while the callback above can lag behind until a descendant closes the
      // inherited pipes. A child that exits 0 on the signal still resolves (D-7); anything else
      // is a timeout. The version line is printed at startup, so by the deadline it has arrived.
      if (settled || !timedOut) return;
      settled = true;
      clearTimers();
      // Release our side of the pipes: a descendant may still hold them open, and the late
      // execFile callback is ignored via `settled`.
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (code === 0) return resolve(stdout);
      reject(timeoutError());
    });
    timer = setTimeout(() => {
      // The deadline, not the exit: ask the child to stop, then force it. The wait stays bounded even
      // when the child ignores SIGTERM, while a child that exits 0 on the signal still resolves above —
      // that is what execFile's own timeout reports, and the old `agents.detect` depends on it (D-7).
      timedOut = true;
      child.kill("SIGTERM");
      graceTimer = setTimeout(() => {
        // Bound the wait even when the child never exits on its own: settle the timeout here
        // instead of waiting for execFile's callback, which a descendant holding the inherited
        // pipes can delay indefinitely. Release our side of the pipes; the late callback is
        // ignored via `settled`.
        if (settled) return;
        settled = true;
        clearTimers();
        child.kill("SIGKILL");
        child.stdout?.destroy();
        child.stderr?.destroy();
        // #328: a direct child that already exited before the deadline is not a timeout — only the
        // execFile callback was late, held up by a descendant on the pipes. Settle on its recorded
        // status instead: an exit 0 resolves with the collected stdout, as the handler above does.
        // With no exit observed, this stays the timeout it always was.
        if (exitCode === 0) return resolve(stdout);
        reject(timeoutError());
      }, VERSION_KILL_GRACE_MS);
    }, timeoutMs);
  });
}

/**
 * One `--version` answer, split by how it ended (#302 D-4). `enoent` is the spawn itself failing to find a
 * file — which on POSIX also covers a dangling link or a missing shebang interpreter, so it is not yet "not
 * installed". `error` is everything else: a non-zero exit, or `commandSpec` refusing a Windows shim.
 */
export type VersionResult =
  | { kind: "ok"; version: string | null }
  | { kind: "enoent" }
  | { kind: "timeout" }
  | { kind: "error" };

export type VersionExecutor = (command: string) => Promise<VersionResult>;

function firstLine(stdout: string): string | null {
  const version = stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
  return version === "" ? null : version;
}

/** The shared executor: one runner, its outcome split. Never rejects. */
export function executeVersion(run: VersionRunner = runVersion): VersionExecutor {
  return async (command) => {
    try {
      return { kind: "ok", version: firstLine(await run(command)) };
    } catch (e) {
      const err = e as (NodeJS.ErrnoException & { killed?: boolean; signal?: string | null }) | null | undefined;
      if (err?.code === "ENOENT") return { kind: "enoent" };
      // runVersion throws this shape when the deadline fired and the child did not exit 0; a child
      // that exits 0 after the signal still resolves, matching execFile's own timeout behavior.
      if (err?.killed === true && typeof err.signal === "string") return { kind: "timeout" };
      return { kind: "error" };
    }
  };
}

/** One `--version` per CLI, in parallel. A CLI that is missing, times out or fails counts as not installed. */
export async function detectAgentClis(run: VersionRunner = runVersion): Promise<AgentCliStatus[]> {
  const execute = executeVersion(run);
  return Promise.all(
    AGENT_CLIS.map(async ({ id, command, installUrl }) => {
      const result = await execute(command);
      if (result.kind === "ok") return { id, command, installed: true, version: result.version, installUrl };
      return { id, command, installed: false, version: null, installUrl };
    }),
  );
}

/**
 * Whether PATH has a directory entry for this command, by `commandSpec`'s lookup rules. Only `lstat`: nothing
 * is executed, and a link counts even when its target is gone — that is exactly the broken-shim case.
 */
export function commandOnSearchPath(command: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): boolean {
  for (const candidate of commandPathCandidates(command, env, platform)) {
    try {
      lstatSync(candidate);
      return true;
    } catch {
      // Absent or unreadable: keep looking.
    }
  }
  return false;
}

/** What readiness reports about a command: ENOENT is resolved into "nothing on PATH" or "on PATH but broken". */
export type CliProbe =
  | { kind: "ok"; version: string | null }
  | { kind: "not_found" }
  | { kind: "broken" }
  | { kind: "timeout" }
  | { kind: "error" };

export function classifyVersion(command: string, result: VersionResult, env: NodeJS.ProcessEnv = process.env, platform = process.platform): CliProbe {
  if (result.kind !== "enoent") return result;
  return commandOnSearchPath(command, env, platform) ? { kind: "broken" } : { kind: "not_found" };
}

export const VERSION_CACHE_MS = 30_000;

type Started = { generation: number; promise: Promise<VersionResult> };

/**
 * `--version` with a short success cache, for readiness only (D-4). `detectAgentClis` does not use it, so
 * the components page keeps running a fresh probe each time.
 *
 * - Only `ok` is cached, for 30 seconds: a user who just installed the CLI must not keep reading "not found".
 * - Ordinary requests share the command's latest in-flight probe.
 * - `force` drops the cache at once and starts a new probe — unless one is already in flight, which it
 *   joins: that probe is newer than anything the cache held, and overlapping `--version` processes
 *   for one command help nobody.
 * - Only the latest started probe may write the cache; an older one that answers after a `force` cannot.
 */
export class VersionProbe {
  private readonly execute: VersionExecutor;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly cache = new Map<string, { result: VersionResult; at: number }>();
  private readonly latest = new Map<string, Started>();
  private generation = 0;

  constructor(o: { execute?: VersionExecutor; now?: () => number; ttlMs?: number } = {}) {
    this.execute = o.execute ?? executeVersion();
    this.now = o.now ?? Date.now;
    this.ttlMs = o.ttlMs ?? VERSION_CACHE_MS;
  }

  version(command: string, o: { force?: boolean } = {}): Promise<VersionResult> {
    if (o.force) {
      this.cache.delete(command);
      const inFlight = this.latest.get(command);
      if (inFlight !== undefined) return inFlight.promise;
      return this.start(command);
    }
    const cached = this.cache.get(command);
    if (cached !== undefined && this.now() - cached.at < this.ttlMs) return Promise.resolve(cached.result);
    const inFlight = this.latest.get(command);
    if (inFlight !== undefined) return inFlight.promise;
    return this.start(command);
  }

  private start(command: string): Promise<VersionResult> {
    const generation = ++this.generation;
    const promise = Promise.resolve()
      .then(() => this.execute(command))
      .catch((): VersionResult => ({ kind: "error" }))
      .then((result) => {
        if (this.latest.get(command)?.generation === generation) {
          this.latest.delete(command);
          if (result.kind === "ok") this.cache.set(command, { result, at: this.now() });
          else this.cache.delete(command);
        }
        return result;
      });
    this.latest.set(command, { generation, promise });
    return promise;
  }
}
