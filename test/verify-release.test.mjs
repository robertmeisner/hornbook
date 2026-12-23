import assert from 'node:assert/strict';
import { verify } from '../scripts/verify-release.mjs';
import test from 'node:test';

const main = 'a'.repeat(40), delivery = 'b'.repeat(40);
const args = ['--run', '42', '--delivery', delivery, '--main', main];
const branch = 'codex/hornbook-delivery';
const repo = 'robertmeisner/hornbook';
const success = { status: 'completed', conclusion: 'success' };

function fixture() {
  const run = { ...success, id: 42, run_attempt: 2, repository: { full_name: repo },
    path: '.github/workflows/ci.yml', event: 'workflow_dispatch', head_branch: branch, head_sha: delivery,
    run_started_at: '2026-12-23T10:00:00Z' };
  const names = ['ubuntu', 'windows', 'macos'].flatMap(os => ['1/2', '2/2'].map(part => `test (${os}-latest, ${part})`));
  const jobs = names.map((name, i) => ({
    ...success, id: i + 1, run_id: 42, run_attempt: 2, head_sha: delivery, name, started_at: '2026-12-23T10:00:05Z',
    steps: ['npm test', 'smoke'].map(name => ({ name, ...success })),
  }));
  const pages = [{ total_count: 6, jobs: jobs.slice(0, 4) }, { total_count: 6, jobs: jobs.slice(4) }];
  const compare = { status: 'ahead', merge_base_commit: { sha: main } };
  const last = { ...run }, finalMain = { commit: { sha: main } }, finalDelivery = { commit: { sha: delivery } };
  const calls = [
    ['branches/main', { commit: { sha: main } }],
    [`branches/${branch}`, { commit: { sha: delivery } }],
    [`compare/${main}...${delivery}?per_page=1`, compare, '--jq', '{status: .status, merge_base_commit: {sha: .merge_base_commit.sha}}'],
    ['actions/runs/42', run],
    ['actions/runs/42/attempts/2/jobs', pages, '--paginate', '--slurp'],
    ['actions/runs/42', last],
    ['branches/main', finalMain],
    [`branches/${branch}`, finalDelivery],
  ];
  function execute(file, argv) {
    const [endpoint, response, ...flags] = calls.shift();
    assert.equal(file, 'gh');
    if (response === compare && !argv.includes('--jq')) {
      assert.ok(Buffer.byteLength(JSON.stringify(response)) <= 1024 * 1024, 'ENOBUFS');
    }
    assert.deepEqual(argv, ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${repo}/${endpoint}`, ...flags]);
    if (response === compare) {
      return JSON.stringify({ status: compare.status, merge_base_commit: { sha: compare.merge_base_commit?.sha } });
    }
    return JSON.stringify(response);
  }
  return { run, jobs, pages, compare, last, finalMain, finalDelivery, calls, execute };
}

test('one full dispatch identifies the exact promotion and checks both tips twice', () => {
  const f = fixture();
  assert.ok(verify, 'no release verifier');
  // Even per_page=1 includes file patches that exceed execFileSync's default buffer.
  f.compare.files = [{ patch: '+line\n'.repeat(200_000) }];
  assert.equal(verify(args, f.execute), `eligible delivery=${delivery} main=${main} run=42 attempt=2`);
  assert.equal(f.calls.length, 0);
});

test('uncertain evidence refuses promotion with the cause', () => {
  for (const [change, reason] of [
    [f => f.run.repository.full_name = 'other/repo', /repository/],
    [f => f.run.id++, /run ID/],
    [f => f.run.path = 'other.yml', /workflow/],
    [f => f.run.event = 'push', /dispatch/],
    [f => f.run.head_branch = 'main', /branch/],
    [f => f.run.head_sha = main, /SHA/],
    [f => f.run.status = 'queued', /run/],
    [f => f.compare.status = 'diverged', /ancestor/],
    [f => f.compare.merge_base_commit.sha = delivery, /ancestor/],
    [f => f.pages.pop(), /coverage/],
    [f => f.pages[1].total_count++, /coverage/],
    [f => f.pages[0].jobs = null, /page/],
    [f => f.pages.splice(0, 2, { total_count: 1, jobs: [f.jobs[2]] }), /coverage/],
    [f => { f.pages[1].jobs.pop(); f.pages.forEach(p => p.total_count--); }, /coverage/],
    [f => f.jobs[5].name = 'test (macos-latest, 2/3)', /unexpected.*part/],
    [f => f.jobs.forEach(j => j.name = j.name.replace(/, .*\)/, ')')), /without a .*part/],
    [f => f.jobs[3].conclusion = 'failure', /windows-latest, 2\/2/],
    // GitHub lists a job that was not repeated again under the new attempt number; only its start time is older.
    [f => f.jobs[4].started_at = '2026-12-23T09:59:59Z', /macos-latest, 1\/2.*before/],
    [f => delete f.jobs[4].started_at, /macos-latest, 1\/2.*start time/],
    [f => f.jobs[4].started_at = 'soon', /macos-latest, 1\/2.*start time/],
    [f => delete f.run.run_started_at, /run start time/],
    [f => f.jobs[1].id = 1, /duplicate/],
    [f => f.jobs[1].name = f.jobs[0].name, /platform/],
    [f => f.jobs[0].run_attempt++, /attempt/],
    [f => f.jobs[0].run_id++, /run/],
    [f => f.jobs[0].head_sha = main, /SHA/],
    [f => f.jobs[0].conclusion = 'cancelled', /ubuntu/],
    [f => f.jobs[1].steps.pop(), /smoke/],
    [f => f.jobs[2].steps[0].conclusion = 'skipped', /npm test/],
    [f => f.jobs[2].steps[1].conclusion = 'failure', /smoke/],
    [f => f.last.run_attempt++, /attempt/],
    [f => f.last.conclusion = 'failure', /run/],
    [f => f.finalMain.commit.sha = delivery, /main/],
    [f => f.finalDelivery.commit.sha = main, /delivery/],
    [f => f.execute = () => '{', /read/],
    [f => f.execute = () => { throw Error('private'); }, /^(?!.*private).*read/],
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => verify(args, f.execute), reason, String(change));
  }
});

test('reject invalid inputs before any API call', () => {
  for (const invalid of [[], args.slice(2), [...args, ...args], args.with(1, '0'), args.with(3, 'abc'), args.with(5, 'x'.repeat(40))]) {
    assert.throws(() => verify(invalid, assert.fail), /usage:.*--run.*--delivery.*--main/);
  }
});
