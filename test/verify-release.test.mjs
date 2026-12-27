import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { verify } from '../scripts/verify-release.mjs';
import test from 'node:test';

const commit = 'b'.repeat(40), other = 'a'.repeat(40);
const args = ['--run', '42', '--commit', commit];
const repo = 'robertmeisner/hornbook';
const success = { status: 'completed', conclusion: 'success' };
const file = (text) => ({ encoding: 'base64', content: Buffer.from(text).toString('base64') });
const refs = (...names) => [names.map(name => ({ ref: `refs/tags/${name}` }))];

// The jobs of parts 1 to n of n for each system, by default a different number for each. The number of jobs is never three times
// a number of parts used in a case, so a check that expects as many parts everywhere refuses each case for its count alone.
const systems = { ubuntu: 2, windows: 5, macos: 4 };
const named = (os, i, n) => `test (${os}-latest, ${i}/${n})`;
const listed = (parts) => Object.entries(parts).flatMap(([os, n]) => Array.from({ length: n }, (_, i) => ({ os: `${os}-latest`, part: `${i + 1}/${n}` })));
// ci.yml as far as the release check reads it.
const workflow = (list) => `jobs:
  test:
    strategy:
      matrix:
        include: >-
          \${{ fromJSON(inputs.full && '${typeof list === 'string' ? list : JSON.stringify(list, null, 1).replace(/^/gm, '          ').trimStart()}' || '[]') }}
    steps: []
`;

function fixture(parts = systems, yml = workflow(listed(parts))) {
  const run = { ...success, id: 42, run_attempt: 2, repository: { full_name: repo },
    path: '.github/workflows/ci.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: commit,
    run_started_at: '2026-12-23T10:00:00Z' };
  const jobs = listed(parts).map(({ os, part }, i) => ({
    ...success, id: i + 1, run_id: 42, run_attempt: 2, head_sha: commit, name: `test (${os}, ${part})`, started_at: '2026-12-23T10:00:05Z',
    steps: ['npm test', 'smoke'].map(name => ({ name, ...success })),
  }));
  const pages = [{ total_count: jobs.length, jobs: jobs.slice(0, 4) }, { total_count: jobs.length, jobs: jobs.slice(4) }];
  const ci = file(yml);
  const last = { ...run }, firstMain = { commit: { sha: commit } }, finalMain = { commit: { sha: commit } };
  const manifest = file('{"version":"0.12.11"}');
  const changelog = file('# Changelog\n\n## Unreleased\n\n## [0.12.11] - 2026-12-24\n\n- [Quicker](docs/quick.md) – für alle.\n\n## [0.12.10] - 2026-12-01\n\n- Old.\n');
  // GitHub answers with every tag that starts with the text asked for.
  const published = refs('v0.12.10', 'v0.12.9', 'v1-draft'), plain = refs('0.12.110');
  const calls = [
    ['branches/main', firstMain],
    ['actions/runs/42', run],
    ['actions/runs/42/attempts/2/jobs', pages, '--paginate', '--slurp'],
    [`contents/.github/workflows/ci.yml?ref=${commit}`, ci],
    [`contents/package.json?ref=${commit}`, manifest],
    [`contents/CHANGELOG.md?ref=${commit}`, changelog],
    ['git/matching-refs/tags/v', published, '--paginate', '--slurp'],
    ['git/matching-refs/tags/0.12.11', plain, '--paginate', '--slurp'],
    ['actions/runs/42', last],
    ['branches/main', finalMain],
  ];
  function execute(program, argv) {
    const [endpoint, response, ...flags] = calls.shift();
    assert.equal(program, 'gh');
    assert.deepEqual(argv, ['api', '--hostname', 'github.com', '--method', 'GET', `repos/${repo}/${endpoint}`, ...flags]);
    return JSON.stringify(response);
  }
  return { run, jobs, pages, ci, last, firstMain, finalMain, manifest, changelog, published, plain, calls, execute };
}

test('one full dispatch of main identifies the exact commit and checks the tip twice', () => {
  const f = fixture();
  assert.equal(verify(args, f.execute).split('\n')[0], `eligible commit=${commit} version=0.12.11 run=42 attempt=2`);
  assert.equal(f.calls.length, 0);
});

test('an eligible version comes with its notes and the two commands that publish it', () => {
  const site = `https://github.com/${repo}`;
  const publish = (change = () => {}) => {
    const f = fixture();
    change(f);
    const lines = verify(args, f.execute).split('\n');
    assert.equal(f.calls.length, 0);
    const [push, release] = lines.slice(-2);
    const notes = /--notes-file '([^']+)'$/.exec(release)?.[1];
    assert.ok(notes && !path.relative(TEST_TMP, notes).startsWith('..'), release);
    assert.equal(push, `git push --atomic ${site}.git ${commit}:refs/tags/v0.12.11 ${commit}:refs/tags/0.12.11`);
    assert.equal(release, `gh release create v0.12.11 --repo ${repo} --verify-tag --title v0.12.11 --notes-file '${notes}'`);
    return fs.readFileSync(notes, 'utf8').trimEnd().split('\n\n');
  };
  const [opening, entry, evidence, ...rest] = publish();
  assert.match(opening, /^New here\? Hornbook .*\.$/);
  assert.equal(entry, `- [Quicker](${site}/blob/v0.12.11/docs/quick.md) – für alle.`);
  assert.ok(evidence.includes(`](${site}/actions/runs/42)`), evidence);
  assert.ok(evidence.includes(`](${site}/compare/v0.12.10...v0.12.11)`), evidence);
  assert.deepEqual(rest, []);
  const first = publish(f => f.published[0].splice(0)).at(-1);
  assert.ok(first.includes('/actions/runs/42)') && !first.includes('/compare/'), first);

  for (const [change, reason] of [
    [f => f.published.push(...refs('v0.12.11')), /tag v0\.12\.11 already exists/],
    [f => f.plain.push(...refs('0.12.11')), /tag 0\.12\.11 already exists/],
    [f => f.changelog.content = file('## [0.12.10]\n\n- Old.\n').content, /CHANGELOG\.md.*no entry for 0\.12\.11/],
    [f => f.manifest.content = file('{"version":"next"}').content, /package\.json.*version/],
    [f => f.manifest.encoding = 'none', /cannot read package\.json/],
  ]) {
    assert.throws(() => publish(change), reason, String(change));
  }
});

test('uncertain evidence refuses promotion with the cause', () => {
  for (const [change, reason] of [
    [f => f.run.repository.full_name = 'other/repo', /repository/],
    [f => f.run.id++, /run ID/],
    [f => f.run.path = 'other.yml', /workflow/],
    [f => f.run.event = 'push', /dispatch/],
    [f => f.run.head_branch = 'hb/task/DH-1', /branch/],
    [f => f.run.head_sha = other, /SHA/],
    [f => f.run.status = 'queued', /run/],
    [f => f.pages.pop(), /coverage/],
    [f => f.pages[1].total_count++, /coverage/],
    [f => f.pages[0].jobs = null, /page/],
    [f => f.pages.splice(0, 2, { total_count: 1, jobs: [f.jobs[2]] }), /coverage/],
    // A Mac-only run holds every part of macOS and nothing else.
    [f => f.pages.splice(0, 2, { total_count: 4, jobs: f.jobs.slice(7) }), /coverage/],
    [f => { f.pages[1].jobs.pop(); f.pages.forEach(p => p.total_count--); }, /coverage/],
    [f => f.jobs[8].name = 'test (macos-latest, 2/3)', /unexpected.*part/],
    [f => f.jobs.forEach(j => j.name = j.name.replace(/, .*\)/, ')')), /without a .*part/],
    [f => f.jobs[3].conclusion = 'failure', /windows-latest, 2\/5/],
    // GitHub lists a job that was not repeated again under the new attempt number; only its start time is older.
    [f => f.jobs[7].started_at = '2026-12-23T09:59:59Z', /macos-latest, 1\/4.*before/],
    [f => delete f.jobs[7].started_at, /macos-latest, 1\/4.*start time/],
    [f => f.jobs[7].started_at = 'soon', /macos-latest, 1\/4.*start time/],
    [f => delete f.run.run_started_at, /run start time/],
    [f => f.jobs[1].id = 1, /duplicate/],
    [f => f.jobs[1].name = f.jobs[0].name, /platform/],
    [f => f.jobs[0].run_attempt++, /attempt/],
    [f => f.jobs[0].run_id++, /run/],
    [f => f.jobs[0].head_sha = other, /SHA/],
    [f => f.jobs[0].conclusion = 'cancelled', /ubuntu/],
    [f => f.jobs[1].steps.pop(), /smoke/],
    [f => f.jobs[2].steps[0].conclusion = 'skipped', /npm test/],
    [f => f.jobs[2].steps[1].conclusion = 'failure', /smoke/],
    [f => f.last.run_attempt++, /attempt/],
    [f => f.last.conclusion = 'failure', /run/],
    [f => f.firstMain.commit.sha = other, /main/],
    [f => f.finalMain.commit.sha = other, /main/],
    [f => f.execute = () => '{', /read/],
    [f => f.execute = () => { throw Error('private'); }, /^(?!.*private).*read/],
  ]) {
    const f = fixture();
    change(f);
    assert.throws(() => verify(args, f.execute), reason, String(change));
  }
});

test("a complete run of the 18 jobs in the project's own ci.yml is accepted", () => {
  const f = fixture({ windows: 10, macos: 5, ubuntu: 3 }, fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  assert.equal(f.jobs.length, 18);
  assert.match(verify(args, f.execute), /^eligible /);
  assert.equal(f.calls.length, 0);
});

for (const [os, n] of Object.entries(systems)) {
  const refused = (change, reason) => {
    const f = fixture();
    change(f, f.jobs.find(j => j.name === named(os, 2, n)));
    assert.throws(() => verify(args, f.execute), { message: reason });
  };
  const other = Object.keys(systems).find(name => name !== os);

  test(`a run whose ${os} jobs are not exactly the listed parts is refused, naming the job or the system`, () => {
    refused((f, job) => {
      for (const p of f.pages) { p.jobs = p.jobs.filter(j => j !== job); p.total_count--; }
    }, `incomplete or inconsistent job coverage: ${named(os, 2, n)} is missing`);
    refused((f, job) => { job.name = named(os, 1, n); }, `duplicate platform part: ${named(os, 1, n)}`);
    // The same part on another system, and a second copy of a part that system has.
    refused((f, job) => { job.name = named(other, 2, n); }, `unexpected platform part: ${named(other, 2, n)}`);
    refused((f, job) => { job.name = named(other, 1, systems[other]); }, `duplicate platform part: ${named(other, 1, systems[other])}`);
    const fewer = fixture({ ...systems, [os]: n - 1 }, workflow(listed(systems)));
    assert.throws(() => verify(args, fewer.execute), { message: `wrong number of parts for ${os}-latest: expected ${n}, found ${n - 1}` });
  });

  test(`a ${os} job without one successful npm test and smoke step is refused`, () => {
    for (const step of ['npm test', 'smoke']) {
      refused((f, job) => { job.steps = job.steps.filter(s => s.name !== step); }, `${named(os, 2, n)} missing or duplicate ${step}`);
      refused((f, job) => { job.steps.find(s => s.name === step).conclusion = 'skipped'; }, `${named(os, 2, n)} ${step} did not complete successfully`);
    }
  });

  test(`a ci.yml that does not list each ${os} part once is refused, even when the run matches it`, () => {
    const at = list => list.findIndex(j => j.os === `${os}-latest` && j.part === `2/${n}`);
    for (const change of [
      list => list.splice(at(list), 1),
      list => { list[at(list)].part = `1/${n}`; },
      list => { list[at(list)].part = `2/${n + 1}`; },
      list => { list.push({ os: `${os}-latest`, part: `2/${n}` }); },
      list => { list.splice(0, list.length, ...list.filter(j => j.os !== `${os}-latest`)); },
    ]) {
      const list = listed(systems);
      change(list);
      const f = fixture(systems, workflow(list));
      f.pages.splice(0, 2, { total_count: list.length, jobs: list.map((j, i) => ({ ...f.jobs[0], id: i + 1, name: `test (${j.os}, ${j.part})` })) });
      assert.throws(() => verify(args, f.execute), { message: `.github/workflows/ci.yml at ${commit} does not list parts 1 to n of n once for ${os}-latest` }, String(change));
    }
  });
}

test('a ci.yml that cannot be read as a list of parts is refused', () => {
  for (const [yml, reason] of [
    ['', /cannot read the jobs of a full run in .*ci\.yml/],
    [workflow('[{"os":'), /cannot read the jobs of a full run in .*ci\.yml/],
    [workflow('{}'), /cannot read the jobs of a full run in .*ci\.yml/],
    [workflow('[null]'), /ci\.yml .* does not list parts/],
    [workflow([...listed(systems), { os: 'windows-11-arm', part: '1/1' }]), /ci\.yml .* lists a job of another system/],
  ]) {
    assert.throws(() => verify(args, fixture(systems, yml).execute), reason, yml);
  }
  const f = fixture();
  f.ci.encoding = 'none';
  assert.throws(() => verify(args, f.execute), /cannot read \.github\/workflows\/ci\.yml/);
  const g = fixture();
  assert.throws(() => verify(args, (program, argv) => {
    if (argv.some(a => a.includes('ci.yml'))) throw Error('private');
    return g.execute(program, argv);
  }), /^(?!.*private).*cannot read .*ci\.yml/);
});

test('reject invalid inputs before any API call', () => {
  for (const invalid of [[], args.slice(2), [...args, ...args], args.with(1, '0'), args.with(3, 'abc'), args.with(3, 'x'.repeat(40))]) {
    assert.throws(() => verify(invalid, assert.fail), /usage:.*--run.*--commit/);
  }
});
