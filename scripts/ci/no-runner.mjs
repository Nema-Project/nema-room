import { setTimeout as sleep } from 'node:timers/promises';

/** The text GitHub writes on a job it cancelled itself; a job a person cancelled in the queue has no such annotation. */
export const NO_RUNNER_MESSAGE = 'The job was not acquired by Runner of type hosted even after multiple attempts';
export const GATE_JOB = 'CI gate';

const PLATFORM = 'verify / Platform checks';
const NPM_PACK = 'verify / npm pack smoke';
const legs = (prefix, systems) => systems.map((os) => `${prefix} (${os})`);
const ALWAYS = ['classify', 'docs', 'verify / Workflow lint', ...[1, 2, 3, 4, 5, 6].map((shard) => `verify / Application tests (${shard}/6)`), 'verify / Application build and Compose smoke'];
const MACOS_JOBS = [PLATFORM, NPM_PACK].map((prefix) => `${prefix} (macos-latest)`);

/** Every job of a CI run besides the gate, by exact name. workflows.test.mjs holds this list to verify.yml. */
export function requiredJobs({ platform, npmPack }) {
  return [
    ...ALWAYS,
    ...(platform ? legs(PLATFORM, ['macos-latest', 'windows-latest']) : []),
    ...(npmPack ? legs(NPM_PACK, ['ubuntu-latest', 'windows-latest', 'macos-latest']) : []),
  ];
}

/** GitHub cancelled the job, assigned no runner, ran no step, and says so. All four, or it is an ordinary cancellation. */
export function hadNoRunner(job, annotations) {
  return job?.status === 'completed' && job.conclusion === 'cancelled'
    && job.runner_id === 0 && job.runner_name === ''
    && Array.isArray(job.steps) && job.steps.length === 0
    && Array.isArray(annotations) && annotations.some((item) => item?.message === NO_RUNNER_MESSAGE);
}

/**
 * The gate's one exception. `inputs` are the values gatePasses refused, `jobs` this attempt's jobs, `annotations` a Map by job id.
 * GitHub leaves every output of the reusable workflow empty when one of its jobs got no runner, so the job list decides;
 * an output that is present must still agree. Returns the macOS jobs that did not run, or why the gate stays blocked.
 */
export function macosExcused(inputs, jobs, annotations) {
  const blocked = (reason) => ({ excused: false, reason });
  const { mode, classify, docs, lint, app, platform, npmPack, platformRequired, npmPackRequired } = inputs;
  if (mode !== 'app' && mode !== 'full') return blocked('this mode has no macOS job to excuse');
  if (typeof platformRequired !== 'boolean' || typeof npmPackRequired !== 'boolean') return blocked('required classes are unknown');
  if (mode === 'full' && !(platformRequired && npmPackRequired)) return blocked('a full run requires every class');
  if (classify !== 'success' || docs !== 'success') return blocked('classify or docs did not succeed');
  const agrees = (value, required) => ['', 'success', required ? 'cancelled' : 'skipped'].includes(value);
  if (!['', 'success'].includes(lint) || !['', 'success'].includes(app) || !agrees(platform, platformRequired) || !agrees(npmPack, npmPackRequired)) {
    return blocked('a verify result is not success');
  }
  const required = requiredJobs({ platform: platformRequired, npmPack: npmPackRequired });
  const notRun = [];
  for (const name of required) {
    const found = jobs.filter((job) => job?.name === name);
    if (found.length !== 1) return blocked(`${name}: listed ${found.length} times`);
    const [job] = found;
    if (job.status === 'completed' && job.conclusion === 'success') continue;
    if (!MACOS_JOBS.includes(name) || !hadNoRunner(job, annotations.get(job.id))) return blocked(`${name}: ${job.conclusion ?? job.status}`);
    notRun.push(name);
  }
  // A class that was not required is one skipped entry under its unexpanded matrix name. Nothing else may be in the run.
  const skipped = [...(platformRequired ? [] : [PLATFORM]), ...(npmPackRequired ? [] : [NPM_PACK])].map((prefix) => `${prefix} (\${{ matrix.os }})`);
  const other = jobs.find((job) => job?.name !== GATE_JOB && !required.includes(job?.name) && !(skipped.includes(job?.name) && job.conclusion === 'skipped'));
  if (other) return blocked(`${other.name}: not a job this run should have`);
  return notRun.length ? { excused: true, notRun } : blocked('no macOS job is missing');
}

/** A small GitHub REST client. Reads are repeated on an error; a write is sent once. */
export function githubApi({ repository, token, base = 'https://api.github.com', fetchImpl = fetch, wait = sleep }) {
  const call = async (path, method) => {
    const response = await fetchImpl(`${base}/repos/${repository}/${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'x-github-api-version': '2026-03-10' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status}`);
    return method === 'GET' ? response.json() : undefined;
  };
  const get = async (path) => {
    for (let left = 2; ; left -= 1) {
      try { return await call(path, 'GET'); } catch (error) { if (!left) throw error; await wait(5_000); }
    }
  };
  return { get, post: (path) => call(path, 'POST') };
}

/**
 * All jobs of one attempt, with the annotations of the cancelled ones. A rerun attempt lists the whole run again: the jobs it
 * did not repeat are carried over with new ids, the new run_attempt and their earlier result.
 */
export async function readAttempt(api, runId, attempt) {
  const jobs = [];
  for (let page = 1; ; page += 1) {
    const answer = await api.get(`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100&page=${page}`);
    if (!Array.isArray(answer?.jobs) || !Number.isInteger(answer.total_count)) throw new Error('unreadable jobs answer');
    jobs.push(...answer.jobs);
    if (jobs.length === answer.total_count) break;
    if (!answer.jobs.length || jobs.length > answer.total_count) throw new Error(`the jobs answer lists ${jobs.length} of ${answer.total_count} jobs`);
  }
  if (jobs.some((job) => !Number.isInteger(job?.id) || job.run_attempt !== attempt)) throw new Error('a job of another attempt is listed');
  const cancelled = jobs.filter((job) => job.conclusion === 'cancelled');
  const annotations = new Map(await Promise.all(cancelled.map(async (job) => [job.id, await api.get(`check-runs/${job.id}/annotations?per_page=100`)])));
  return { jobs, annotations };
}
