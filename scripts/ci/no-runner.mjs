import { setTimeout as sleep } from 'node:timers/promises';

/** The text GitHub writes on a job it cancelled itself; a job a person cancelled in the queue has no such annotation. */
export const NO_RUNNER_MESSAGE = 'The job was not acquired by Runner of type hosted even after multiple attempts';

/** GitHub cancelled the job, assigned no runner, ran no step, and says so. All four, or it is an ordinary cancellation. */
export function hadNoRunner(job, annotations) {
  return job?.status === 'completed' && job.conclusion === 'cancelled'
    && job.runner_id === 0 && job.runner_name === ''
    && Array.isArray(job.steps) && job.steps.length === 0
    && Array.isArray(annotations) && annotations.some((item) => item?.message === NO_RUNNER_MESSAGE);
}

/** A small GitHub REST client. Reads are repeated on an error; a write is sent once. */
export function githubApi({ repository, token, fetchImpl = fetch, wait = sleep }) {
  const call = async (path, method) => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}/${path}`, {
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
