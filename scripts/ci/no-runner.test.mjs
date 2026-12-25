import assert from 'node:assert/strict';
import test from 'node:test';
import { githubApi, hadNoRunner, NO_RUNNER_MESSAGE, readAttempt } from './no-runner.mjs';
import { followRun, MAX_ATTEMPTS, MAX_FAILED_POSTS, MAX_READS, READ_WAIT_MS, rerunDecision, WAIT_MS } from './rerun-no-runner.mjs';

const MAC = 'verify / Platform checks (macos-latest)';
const MAC_PACK = 'verify / npm pack smoke (macos-latest)';
const note = [{ message: NO_RUNNER_MESSAGE }, { message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.' }];
const lost = { conclusion: 'cancelled', runner_id: 0, runner_name: '', steps: [] };
const failed = { conclusion: 'failure' };
// What GitHub lists for a run of the macOS checks: the jobs verify.yml leaves out are one skipped entry each.
const skipped = ['verify / Workflow lint', 'verify / Application tests (${{ matrix.shard }}/6)', 'verify / Application build and Compose smoke'];

/** The jobs of one attempt of the macOS checks; `change` maps a job name to other fields or adds a job. */
function attempt(change = {}, { notes = note } = {}) {
  const names = new Set(['Commit to check', MAC, MAC_PACK, ...skipped, ...Object.keys(change)]);
  const jobs = [...names].map((name, i) => ({
    id: i + 1, name, status: 'completed', conclusion: skipped.includes(name) ? 'skipped' : 'success', runner_id: 7, runner_name: 'GitHub Actions 7', steps: [{}], run_attempt: 1, ...change[name],
  }));
  return { jobs, annotations: new Map(jobs.filter((job) => job.conclusion === 'cancelled').map((job) => [job.id, notes])) };
}

test('each sign of a missing runner is required on its own', () => {
  assert.equal(hadNoRunner({ status: 'completed', ...lost }, note), true);
  for (const change of [{ conclusion: 'failure' }, { conclusion: 'skipped' }, { conclusion: 'timed_out' }, { conclusion: null, status: 'queued' }, { runner_id: 7 }, { runner_id: undefined }, { runner_name: 'x' }, { runner_name: undefined }, { steps: [{}] }, { steps: undefined }]) {
    assert.equal(hadNoRunner({ status: 'completed', ...lost, ...change }, note), false, JSON.stringify(change));
  }
  // A person cancelled the queued job: same fields, no annotation.
  for (const notes of [[], [note[1]], null, { message: NO_RUNNER_MESSAGE }]) assert.equal(hadNoRunner({ status: 'completed', ...lost }, notes), false);
});

/** GitHub answers for one attempt, `size` jobs to a page. */
const answers = ({ jobs, annotations }, { size = 100, total = jobs.length } = {}) => async (path) => {
  if (path.startsWith('check-runs/')) return annotations.get(Number(path.split('/')[1]));
  const page = Number(/&page=(\d+)$/.exec(path)[1]);
  return { total_count: total, jobs: jobs.slice((page - 1) * size, page * size) };
};

test('an attempt is read whole, or not at all', async () => {
  const data = attempt({ [MAC]: lost });
  assert.equal((await readAttempt({ get: answers(data, { size: 4 }) }, 1, 1)).jobs.length, data.jobs.length);
  await assert.rejects(readAttempt({ get: answers(data, { total: data.jobs.length + 1 }) }, 1, 1), /lists 6 of 7/);
  await assert.rejects(readAttempt({ get: answers(data) }, 1, 2), /another attempt/);
  await assert.rejects(readAttempt({ get: async () => ({ message: 'Not Found' }) }, 1, 1), /unreadable/);
});

test('the API client repeats reads, never writes', async () => {
  let calls = 0;
  const api = githubApi({ repository: 'o/r', token: 'x', wait: async () => {}, fetchImpl: async () => { calls += 1; return { ok: false, status: 502 }; } });
  await assert.rejects(api.get('a'), /HTTP 502/); assert.equal(calls, 3);
  await assert.rejects(api.post('a'), /HTTP 502/); assert.equal(calls, 4);
});

test('a rerun needs every unsuccessful job to have had no runner', () => {
  const decide = (change, options) => { const { jobs, annotations } = attempt(change, options); return rerunDecision(jobs, annotations); };
  assert.deepEqual(decide({ [MAC]: lost }), { rerun: true, names: [MAC] });
  assert.deepEqual(decide({ [MAC]: lost, [MAC_PACK]: lost }), { rerun: true, names: [MAC, MAC_PACK] });
  assert.equal(decide({ 'Commit to check': lost, [MAC]: { conclusion: 'skipped' }, [MAC_PACK]: { conclusion: 'skipped' } }).rerun, true, 'any system');
  assert.equal(decide({ [MAC]: lost, [MAC_PACK]: failed }).rerun, false);
  assert.equal(decide({ [MAC]: lost, [MAC_PACK]: { conclusion: 'cancelled' } }).rerun, false);
  assert.equal(decide({ [MAC]: lost }, { notes: [] }).rerun, false);
  assert.equal(decide({ 'Commit to check': failed }).rerun, false);
  assert.equal(decide().rerun, false, 'nothing is missing');
});

const mainRun = { event: 'push', head_branch: 'main', path: '.github/workflows/macos.yml', head_repository: { full_name: 'o/r' }, head_sha: 'a', status: 'completed', conclusion: 'failure', run_attempt: 1 };
/** Runs the watcher against a fake GitHub and returns what it did; `notes` gets the number of the annotation read. */
const follow = async ({ run = {}, change = { [MAC]: lost }, heal = Infinity, notes = () => note, onPost = () => {}, onWait = () => {} } = {}) => {
  const state = { ...mainRun, ...run, main: 'a', posts: [], waits: [], reads: 0, logs: [] };
  const api = {
    get: async (path) => {
      if (path === 'branches/main') return { commit: { sha: state.main } };
      if (path === 'actions/runs/5') return { ...state };
      const data = attempt(change, { notes: path.startsWith('check-runs/') ? notes(state.reads += 1) : note }); data.jobs.forEach((job) => { job.run_attempt = state.run_attempt; });
      return answers(data)(path);
    },
    post: async (path) => { state.posts.push(path); onPost(state); state.run_attempt += 1; if (state.run_attempt >= heal) state.conclusion = 'success'; },
  };
  state.error = await followRun({ api, repository: 'o/r', runId: '5', log: (line) => state.logs.push(line), wait: async (ms) => { state.waits.push(ms); onWait(state); } }).then(() => null, (error) => error);
  return state;
};

test('the watcher waits between attempts, stops at the limit, and leaves every other run alone', async () => {
  const limit = await follow();
  assert.deepEqual([...new Set(limit.posts)], ['actions/runs/5/rerun-failed-jobs']);
  assert.equal(limit.posts.length, MAX_ATTEMPTS - 1);
  assert.equal(limit.waits.filter((ms) => ms === WAIT_MS).length, MAX_ATTEMPTS - 1);
  assert.equal((await follow({ heal: 3 })).posts.length, 2);
  for (const run of [{ event: 'pull_request' }, { event: 'workflow_dispatch' }, { head_branch: 'x' }, { path: '.github/workflows/ci.yml' }, { head_repository: { full_name: 'fork/r' } }, { head_sha: 'old' }, { conclusion: 'success' }, { run_attempt: MAX_ATTEMPTS }, { run_attempt: MAX_ATTEMPTS, status: 'in_progress' }, { run_attempt: undefined }]) {
    const state = await follow({ run });
    assert.deepEqual([state.posts, state.waits], [[], []], JSON.stringify(run));
  }
  assert.equal((await follow({ change: { [MAC]: lost, [MAC_PACK]: failed } })).posts.length, 0);
  assert.equal((await follow({ onWait: (state) => { state.main = 'b'; } })).posts.length, 0, 'main moved during the wait');
  assert.equal((await follow({ onWait: (state) => { state.run_attempt = MAX_ATTEMPTS; } })).posts.length, 0, 'a person repeated the run during the wait');
});

test('a failed rerun request does not end the watcher, whether or not GitHub accepted it', async () => {
  // Accepted, but the answer was lost: the new attempt is followed and no second request is sent for it.
  const accepted = await follow({ heal: 2, onPost: (state) => { state.run_attempt += 1; state.conclusion = 'success'; throw new Error('timeout'); } });
  assert.equal(accepted.error, null); assert.equal(accepted.posts.length, 1);
  assert.ok(accepted.logs.some((line) => line.includes('failed: timeout')), accepted.logs.join('\n'));
  // Accepted and still running at the next look: waiting for it, not asking again.
  let looks = 0;
  const running = await follow({
    onPost: (state) => { state.run_attempt += 1; state.status = 'in_progress'; throw new Error('timeout'); },
    onWait: (state) => { if (state.status === 'in_progress' && (looks += 1) === 3) Object.assign(state, { status: 'completed', conclusion: 'success' }); },
  });
  assert.equal(running.error, null); assert.equal(running.posts.length, 1);
  // Not accepted: the loop decides again and repeats the request.
  const refused = await follow({ heal: 2, onPost: (state) => { if (state.posts.length === 1) throw new Error('HTTP 502'); } });
  assert.equal(refused.error, null); assert.equal(refused.posts.length, 2);
  assert.equal(refused.waits.filter((ms) => ms === WAIT_MS).length, 2);
});

test('the watcher ends with an error after too many failed rerun requests, also when others worked between them', async () => {
  const denied = await follow({ onPost: () => { throw new Error('HTTP 403'); } });
  assert.match(denied.error.message, /3 rerun requests failed.*HTTP 403/); assert.equal(denied.posts.length, MAX_FAILED_POSTS);
  const mixed = await follow({ onPost: (state) => { if (state.posts.length % 2) throw new Error('HTTP 502'); } });
  assert.match(mixed.error.message, /HTTP 502/); assert.equal(mixed.posts.length, 5);
});

test('the watcher reads again for a late annotation, but not beside a real failure', async () => {
  const shortWaits = (state) => state.waits.filter((ms) => ms === READ_WAIT_MS).length;
  const late = await follow({ heal: 2, notes: (read) => (read < MAX_READS ? [] : note) });
  assert.equal(late.posts.length, 1); assert.equal(shortWaits(late), MAX_READS - 1);
  // A person cancelled the queued job: the annotation never comes.
  const never = await follow({ notes: () => [] });
  assert.equal(never.error, null); assert.equal(never.posts.length, 0); assert.equal(never.reads, MAX_READS);
  assert.deepEqual(never.waits, Array(MAX_READS - 1).fill(READ_WAIT_MS));
  for (const other of [failed, { conclusion: 'cancelled' }]) {
    const real = await follow({ change: { [MAC]: lost, [MAC_PACK]: other }, notes: () => [] });
    assert.deepEqual([real.posts, real.waits], [[], []]);
  }
});
