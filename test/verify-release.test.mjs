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

function fixture() {
  const run = { ...success, id: 42, run_attempt: 2, repository: { full_name: repo },
    path: '.github/workflows/ci.yml', event: 'workflow_dispatch', head_branch: 'main', head_sha: commit,
    run_started_at: '2026-12-23T10:00:00Z' };
  const names = ['ubuntu', 'windows', 'macos'].flatMap(os => ['1/2', '2/2'].map(part => `test (${os}-latest, ${part})`));
  const jobs = names.map((name, i) => ({
    ...success, id: i + 1, run_id: 42, run_attempt: 2, head_sha: commit, name, started_at: '2026-12-23T10:00:05Z',
    steps: ['npm test', 'smoke'].map(name => ({ name, ...success })),
  }));
  const pages = [{ total_count: 6, jobs: jobs.slice(0, 4) }, { total_count: 6, jobs: jobs.slice(4) }];
  const last = { ...run }, firstMain = { commit: { sha: commit } }, finalMain = { commit: { sha: commit } };
  const manifest = file('{"version":"0.12.11"}');
  const changelog = file('# Changelog\n\n## Unreleased\n\n## [0.12.11] - 2026-12-24\n\n- [Quicker](docs/quick.md) – für alle.\n\n## [0.12.10] - 2026-12-01\n\n- Old.\n');
  // GitHub answers with every tag that starts with the text asked for.
  const published = refs('v0.12.10', 'v0.12.9', 'v1-draft'), plain = refs('0.12.110');
  const calls = [
    ['branches/main', firstMain],
    ['actions/runs/42', run],
    ['actions/runs/42/attempts/2/jobs', pages, '--paginate', '--slurp'],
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
  return { run, jobs, pages, last, firstMain, finalMain, manifest, changelog, published, plain, calls, execute };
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
    [f => f.pages.splice(0, 2, { total_count: 2, jobs: f.jobs.slice(4) }), /coverage/],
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

test('reject invalid inputs before any API call', () => {
  for (const invalid of [[], args.slice(2), [...args, ...args], args.with(1, '0'), args.with(3, 'abc'), args.with(3, 'x'.repeat(40))]) {
    assert.throws(() => verify(invalid, assert.fail), /usage:.*--run.*--commit/);
  }
});
