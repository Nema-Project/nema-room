import { runVersion } from "../agentClis.js";

// Native Skills need Claude Code 2.1.309+ (spec §3): `blockReadsOutsideWorkingDirectories` needs 2.1.257,
// and the prefix for same-named `--add-dir` Skills needs 2.1.309.

export const MIN_CLAUDE_SKILLS_VERSION = "2.1.309";
/** `--include-partial-messages` is in Claude Code's changelog from this version on. */
export const MIN_CLAUDE_PARTIAL_VERSION = "1.0.109";

/** The first `x.y.z` in `claude --version` output. */
export function parseClaudeVersion(stdout: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(stdout)?.[0] ?? null;
}

/** True when `version` is at least `min`, comparing each part as a number. */
export function versionAtLeast(version: string, min: string = MIN_CLAUDE_SKILLS_VERSION): boolean {
  const a = version.split(".").map(Number);
  const b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

type VersionRun = (signal?: AbortSignal) => Promise<string>;
type VersionCheck = { ok: boolean; version: string | null };

const runners = new Map<string, VersionRun>();

/** Runs `<bin> --version`; one function per binary, so its result is cached once. */
export function claudeVersionRunner(bin = "claude"): VersionRun {
  let run = runners.get(bin);
  if (!run) {
    run = (signal) => runVersion(bin, undefined, signal);
    runners.set(bin, run);
  }
  return run;
}

type RunningCheck = { result: Promise<VersionCheck>; waiters: number; stop: AbortController };

const kept = new WeakMap<VersionRun, VersionCheck>();
const running = new WeakMap<VersionRun, RunningCheck>();
const FAILED: VersionCheck = { ok: false, version: null };

function startCheck(run: VersionRun): RunningCheck {
  const stop = new AbortController();
  const result = run(stop.signal).then(parseClaudeVersion, () => null).then((version) => {
    if (running.get(run) === check) running.delete(run);
    if (version === null) return FAILED;
    const answer = { ok: versionAtLeast(version), version };
    kept.set(run, answer);
    return answer;
  });
  const check: RunningCheck = { result, waiters: 0, stop };
  running.set(run, check);
  return check;
}

/**
 * Whether this Claude Code can load Skills natively. A version that was read is kept for the daemon's
 * lifetime; a check that read none counts as not supported and is not kept, so a later call tries again.
 * Calls at the same time share one check. An aborted `signal` ends only its own caller's wait, as a failed
 * check; the process ends with the last caller.
 */
export async function claudeSkillsSupported(run: VersionRun = claudeVersionRunner(), signal?: AbortSignal): Promise<VersionCheck> {
  const known = kept.get(run);
  if (known) return known;
  if (signal?.aborted) return FAILED;
  const check = running.get(run) ?? startCheck(run);
  check.waiters++;
  if (!signal) return check.result;
  return new Promise((resolve) => {
    const leave = () => {
      resolve(FAILED);
      if (--check.waiters > 0) return;
      if (running.get(run) === check) running.delete(run);
      check.stop.abort();
    };
    signal.addEventListener("abort", leave, { once: true });
    void check.result.then((answer) => {
      signal.removeEventListener("abort", leave);
      resolve(answer);
    });
  });
}
