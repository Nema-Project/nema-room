import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { githubApi, hadNoRunner, macosExcused, NO_RUNNER_MESSAGE, readAttempt, requiredJobs } from './no-runner.mjs';
import { askMacosExcused } from './policy.mjs';
import { followRun, MAX_ATTEMPTS, MAX_FAILED_POSTS, MAX_READS, READ_WAIT_MS, rerunDecision, WAIT_MS } from './rerun-no-runner.mjs';

const MAC = 'verify / Platform checks (macos-latest)';
const MAC_PACK = 'verify / npm pack smoke (macos-latest)';
const WINDOWS = 'verify / Platform checks (windows-latest)';
const note = [{ message: NO_RUNNER_MESSAGE }, { message: 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.' }];
const lost = { conclusion: 'cancelled', runner_id: 0, runner_name: '', steps: [] };
const failed = { conclusion: 'failure' };
// What the gate really receives when a job of the reusable workflow got no runner: empty outputs (run 51415757333).
const full = { mode: 'full', classify: 'success', docs: 'success', lint: '', app: '', platform: '', npmPack: '', platformRequired: true, npmPackRequired: true };

/** The jobs of one attempt; `change` maps a job name to other fields, or to null for a job that is not listed. */
function attempt(change = {}, { platform = true, npmPack = true, extra = [], notes = note } = {}) {
  const names = [...requiredJobs({ platform, npmPack }), ...extra.map((job) => job.name)];
  const jobs = names.filter((name) => change[name] !== null).map((name, i) => ({
    id: i + 1, name, status: 'completed', conclusion: 'success', runner_id: 7, runner_name: 'GitHub Actions 7', steps: [{}], run_attempt: 1,
    ...extra.find((job) => job.name === name), ...change[name],
  }));
  jobs.push({ id: 99, name: 'CI gate', status: 'in_progress', conclusion: null, runner_id: 8, runner_name: 'GitHub Actions 8', steps: [{}], run_attempt: 1 });
  return { jobs, annotations: new Map(jobs.filter((job) => job.conclusion === 'cancelled').map((job) => [job.id, notes])) };
}
const gate = ({ jobs, annotations }, inputs = full) => macosExcused(inputs, jobs, annotations);

test('the gate excuses macOS jobs without a runner and names them', () => {
  assert.deepEqual(gate(attempt({ [MAC]: lost })), { excused: true, notRun: [MAC] });
  assert.deepEqual(gate(attempt({ [MAC]: lost, [MAC_PACK]: lost })), { excused: true, notRun: [MAC, MAC_PACK] });
  assert.equal(gate(attempt({ [MAC]: lost }), { ...full, lint: 'success', app: 'success', platform: 'cancelled', npmPack: 'success' }).excused, true);
});

test('each sign of a missing runner is required on its own', () => {
  for (const change of [{ conclusion: 'failure' }, { conclusion: 'skipped' }, { conclusion: 'timed_out' }, { conclusion: null, status: 'queued' }, { runner_id: 7 }, { runner_id: undefined }, { runner_name: 'x' }, { runner_name: undefined }, { steps: [{}] }, { steps: undefined }]) {
    assert.equal(hadNoRunner({ status: 'completed', ...lost, ...change }, note), false, JSON.stringify(change));
    assert.equal(gate(attempt({ [MAC]: { ...lost, ...change } })).excused, false, JSON.stringify(change));
  }
  // A person cancelled the queued job: same fields, no annotation.
  for (const notes of [[], [note[1]], null, { message: NO_RUNNER_MESSAGE }]) assert.equal(gate(attempt({ [MAC]: lost }, { notes })).excused, false);
});

test('any other gap keeps the gate blocked', () => {
  assert.equal(gate(attempt()).excused, false, 'nothing is missing, so the refusal has another cause');
  for (const name of requiredJobs({ platform: true, npmPack: true })) {
    if (name !== MAC) {
      assert.equal(gate(attempt({ [MAC]: lost, [name]: failed })).excused, false, `${name} failed`);
      assert.equal(gate(attempt({ [MAC]: lost, [name]: null })).excused, false, `${name} missing`);
    }
    if (!name.includes('macos')) assert.equal(gate(attempt({ [MAC]: lost, [name]: lost })).excused, false, `${name} without a runner`);
  }
  assert.equal(gate(attempt({ [MAC]: lost }, { extra: [{ name: 'verify / New check' }] })).excused, false, 'unknown job');
  assert.equal(gate(attempt({}, { extra: [{ name: MAC, ...lost }] })).excused, false, 'job listed twice');
  for (const key of ['classify', 'docs', 'lint', 'app', 'platform', 'npmPack']) assert.equal(gate(attempt({ [MAC]: lost }), { ...full, [key]: 'failure' }).excused, false, key);
  for (const key of ['platformRequired', 'npmPackRequired']) for (const value of [false, undefined]) assert.equal(gate(attempt({ [MAC]: lost }), { ...full, [key]: value }).excused, false, key);
});

test('app mode follows the required classes; docs mode has nothing to excuse', () => {
  const app = { ...full, mode: 'app', npmPackRequired: false };
  const skipped = { name: 'verify / npm pack smoke (${{ matrix.os }})', conclusion: 'skipped' };
  assert.deepEqual(gate(attempt({ [MAC]: lost }, { npmPack: false, extra: [skipped] }), app), { excused: true, notRun: [MAC] });
  assert.equal(gate(attempt({ [MAC]: lost }, { npmPack: false, extra: [{ ...skipped, conclusion: 'failure' }] }), app).excused, false);
  assert.equal(gate(attempt({ [MAC]: lost }, { npmPack: false, extra: [skipped] }), { ...app, npmPackRequired: true }).excused, false);
  assert.equal(gate(attempt({ [MAC]: lost }), { ...full, mode: 'docs', platformRequired: false, npmPackRequired: false }).excused, false);
  assert.equal(gate(attempt({ [MAC]: lost }), { ...full, mode: '' }).excused, false);
});

/** GitHub answers for one attempt, `size` jobs to a page. */
const answers = ({ jobs, annotations }, { size = 100, total = jobs.length } = {}) => async (path) => {
  if (path.startsWith('check-runs/')) return annotations.get(Number(path.split('/')[1]));
  const page = Number(/&page=(\d+)$/.exec(path)[1]);
  return { total_count: total, jobs: jobs.slice((page - 1) * size, page * size) };
};

test('an attempt is read whole, and any API doubt blocks the gate', async () => {
  const data = attempt({ [MAC]: lost });
  assert.equal((await readAttempt({ get: answers(data, { size: 5 }) }, 1, 1)).jobs.length, data.jobs.length);
  await assert.rejects(readAttempt({ get: answers(data, { total: data.jobs.length + 1 }) }, 1, 1), /lists 16 of 17/);
  await assert.rejects(readAttempt({ get: answers(data) }, 1, 2), /another attempt/);
  await assert.rejects(readAttempt({ get: async () => ({ message: 'Not Found' }) }, 1, 1), /unreadable/);
  const ask = (get) => askMacosExcused(full, { api: { get }, runId: 1, attempt: 1, wait: async () => {} });
  assert.equal((await ask(answers(data))).excused, true);
  assert.deepEqual(await ask(async () => { throw new Error('HTTP 502'); }), { excused: false, reason: 'HTTP 502' });
  // The annotation can come a moment later than the end of the job.
  let reads = 0;
  assert.equal((await ask(async (path) => (path.startsWith('check-runs/') && (reads += 1) === 1 ? [] : answers(data)(path)))).excused, true);
});

test('the gate command names the jobs as NOT RUN in the log and the summary, and never as passed', async (t) => {
  let data;
  const server = createServer(async (request, response) => response.end(JSON.stringify(await answers(data)(request.url.replace('/repos/o/r/', '')))));
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const dir = mkdtempSync(join(tmpdir(), 'ci-gate-'));
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }); });
  const summary = join(dir, 'summary.md');
  const env = { ...process.env, MODE: 'full', CLASSIFY: 'success', DOCS: 'success', LINT: '', APP: '', PLATFORM: '', NPM_PACK: '', PLATFORM_REQUIRED: 'true', NPM_PACK_REQUIRED: 'true',
    GH_TOKEN: 'x', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '1', GITHUB_RUN_ATTEMPT: '1', GITHUB_STEP_SUMMARY: summary, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}` };
  const run = () => new Promise((done) => execFile(process.execPath, ['scripts/ci/policy.mjs'], { env }, (error, stdout) => done({ code: error?.code ?? 0, stdout })));
  data = attempt({ [MAC]: lost, [MAC_PACK]: lost });
  const open = await run();
  assert.equal(open.code, 0, open.stdout);
  for (const text of [open.stdout, readFileSync(summary, 'utf8')]) {
    for (const name of [MAC, MAC_PACK]) assert.ok(text.includes(`NOT RUN: ${name}`), text);
    assert.doesNotMatch(text, /passed/i);
  }
  data = attempt({ [MAC]: lost, [WINDOWS]: failed });
  const blocked = await run();
  assert.equal(blocked.code, 1); assert.match(blocked.stdout, /CI gate blocked/);
});

test('the API client repeats reads, never writes', async () => {
  let calls = 0;
  const api = githubApi({ repository: 'o/r', token: 'x', wait: async () => {}, fetchImpl: async () => { calls += 1; return { ok: false, status: 502 }; } });
  await assert.rejects(api.get('a'), /HTTP 502/); assert.equal(calls, 3);
  await assert.rejects(api.post('a'), /HTTP 502/); assert.equal(calls, 4);
});

test('a rerun needs every unsuccessful job besides the gate to have had no runner', () => {
  const decide = (change, options) => { const { jobs, annotations } = attempt(change, options); return rerunDecision(jobs.map((job) => (job.name === 'CI gate' ? { ...job, status: 'completed', conclusion: 'failure' } : job)), annotations); };
  assert.deepEqual(decide({ [MAC]: lost }), { rerun: true, names: [MAC] });
  assert.equal(decide({ [WINDOWS]: lost, 'verify / Workflow lint': lost }).rerun, true, 'any system');
  assert.equal(decide({ [MAC]: lost, [WINDOWS]: failed }).rerun, false);
  assert.equal(decide({ [MAC]: lost, [WINDOWS]: { conclusion: 'cancelled' } }).rerun, false);
  assert.equal(decide({ [MAC]: lost }, { notes: [] }).rerun, false);
  assert.equal(decide().rerun, false, 'only the gate failed');
});

const mainRun = { event: 'push', head_branch: 'main', path: '.github/workflows/ci.yml', head_repository: { full_name: 'o/r' }, head_sha: 'a', status: 'completed', conclusion: 'failure', run_attempt: 1 };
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
  for (const run of [{ event: 'pull_request' }, { event: 'workflow_dispatch' }, { head_branch: 'x' }, { path: '.github/workflows/pages.yml' }, { head_repository: { full_name: 'fork/r' } }, { head_sha: 'old' }, { conclusion: 'success' }, { run_attempt: MAX_ATTEMPTS }, { run_attempt: MAX_ATTEMPTS, status: 'in_progress' }, { run_attempt: undefined }]) {
    const state = await follow({ run });
    assert.deepEqual([state.posts, state.waits], [[], []], JSON.stringify(run));
  }
  assert.equal((await follow({ change: { [MAC]: lost, [WINDOWS]: failed } })).posts.length, 0);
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
    const real = await follow({ change: { [MAC]: lost, [WINDOWS]: other }, notes: () => [] });
    assert.deepEqual([real.posts, real.waits], [[], []]);
  }
});
