import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { GATE_JOB, githubApi, hadNoRunner, NO_RUNNER_MESSAGE, readAttempt } from './no-runner.mjs';

// GitHub gives up on a queued job after about 15 minutes. With 10 minutes between attempts, 8 attempts cover about three
// hours; of the 11 main runs that needed a rerun on 2026-12-23, 9 had their macOS jobs by attempt 5 and the other 2 by 10.
export const MAX_ATTEMPTS = 8;
export const WAIT_MS = 10 * 60_000;
const POLL_MS = 60_000;
/** Failed rerun requests in one watcher before it ends with an error, for example because the token lacks the permission. */
export const MAX_FAILED_POSTS = 3;
// The annotation that proves a missing runner may appear just after the job ends; the gate reads as often for the same reason.
export const MAX_READS = 3;
export const READ_WAIT_MS = 10_000;

/** Every sign of a missing runner except the annotation, which may still come. */
const looksLikeNoRunner = (job) => hadNoRunner(job, [{ message: NO_RUNNER_MESSAGE }]);

/**
 * Whether to repeat the unsuccessful jobs of a completed attempt: only when every one of them had no runner, on any system.
 * `readAgain` means that nothing but a missing annotation speaks against it.
 */
export function rerunDecision(jobs, annotations) {
  const noRunner = jobs.filter((job) => hadNoRunner(job, annotations.get(job.id)));
  // The gate fails because of the others. A skipped job waits for one of them: only a failure or a missing runner skips it here.
  const other = jobs.find((job) => job.name !== GATE_JOB && !looksLikeNoRunner(job) && !['success', 'skipped'].includes(job.conclusion));
  if (other) return { rerun: false, reason: `${other.name}: ${other.conclusion ?? other.status} is not a missing runner` };
  // The gate's own annotation matters only when no other job is missing a runner.
  const unproven = jobs.find((job) => looksLikeNoRunner(job) && !noRunner.includes(job) && (job.name !== GATE_JOB || !noRunner.length));
  if (unproven) return { rerun: false, readAgain: true, reason: `${unproven.name}: cancelled without the annotation of a missing runner` };
  if (!noRunner.length) return { rerun: false, reason: 'no job is missing a runner' };
  return { rerun: true, names: noRunner.map((job) => job.name) };
}

/** Why this run is not (or no longer) ours to repeat, or null. */
function outOfScope(run, head, repository) {
  if (run?.event !== 'push' || run.head_branch !== 'main' || run.path !== '.github/workflows/ci.yml' || run.head_repository?.full_name !== repository) return 'not a CI push run on main';
  if (!Number.isInteger(run.run_attempt)) return 'the run has no attempt number';
  if (typeof head !== 'string' || run.head_sha !== head) return 'main has a newer commit';
  if (run.status === 'completed' && run.conclusion === 'success') return 'the run succeeded';
  if (run.run_attempt >= MAX_ATTEMPTS) return `attempt ${run.run_attempt} reached the limit of ${MAX_ATTEMPTS}`;
  return null;
}

/**
 * One job follows the run to its end: per GitHub's docs, events caused by GITHUB_TOKEN start no new run (workflow_run is no exception).
 * If a rerun raised workflow_run anyway, the workflow's concurrency group would queue that event, and it meets the same limit here.
 */
export async function followRun({ api, repository, runId, wait = sleep, log = console.log }) {
  const look = async () => {
    const run = await api.get(`actions/runs/${runId}`);
    const stop = outOfScope(run, (await api.get('branches/main'))?.commit?.sha, repository);
    return { run, stop };
  };
  const decide = async (attempt) => {
    for (let reads = 1; ; reads += 1) {
      const { jobs, annotations } = await readAttempt(api, runId, attempt);
      const decision = rerunDecision(jobs, annotations);
      if (!decision.readAgain || reads >= MAX_READS) return decision;
      await wait(READ_WAIT_MS);
    }
  };
  let failedPosts = 0;
  for (;;) {
    const { run, stop } = await look();
    if (stop) return log(`Nothing to rerun: ${stop}`);
    if (run.status !== 'completed') { await wait(POLL_MS); continue; }
    const decision = await decide(run.run_attempt);
    if (!decision.rerun) return log(`Nothing to rerun: ${decision.reason}`);
    log(`Attempt ${run.run_attempt}: no runner for ${decision.names.join(', ')}. Next attempt in ${WAIT_MS / 60_000} minutes.`);
    await wait(WAIT_MS);
    // main may have moved, or a person may have started a rerun during the wait. That is intended to be followed like our own:
    // the loop goes on with the new attempt, under the same attempt limit.
    const now = await look();
    if (now.stop) return log(`Nothing to rerun: ${now.stop}`);
    if (now.run.status !== 'completed' || now.run.run_attempt !== run.run_attempt) continue;
    try {
      await api.post(`actions/runs/${runId}/rerun-failed-jobs`);
    } catch (error) {
      // GitHub may have accepted the request although its answer was lost, so the next look at the run decides, not this error.
      failedPosts += 1;
      if (failedPosts >= MAX_FAILED_POSTS) throw new Error(`${failedPosts} rerun requests failed, the last with: ${error.message}`, { cause: error });
      log(`Rerun request ${failedPosts} of at most ${MAX_FAILED_POSTS} failed: ${error.message}. Looking at the run again.`);
    }
    await wait(POLL_MS);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repository, RUN_ID: runId } = process.env;
  if (!token || !repository || !/^\d+$/.test(runId ?? '')) throw new Error('GH_TOKEN, GITHUB_REPOSITORY and RUN_ID are required');
  await followRun({ api: githubApi({ repository, token }), repository, runId });
}
