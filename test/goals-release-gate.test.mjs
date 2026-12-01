// DH-1300: a minor or major release waits for a goal review of the current release cycle when docs/goals.md has goal
// questions, and hb brief shows how old the last review is. Upgrades run in-process with validation stubbed; the
// hb release preflight runs in a copy of the source checkout (as test/release-command.test.mjs does) with the ledger
// reads injected. Clock values are passed in, never read.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { readGoals, upgrade } from '../src/upgrade.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { setup, task, tmp } from './backlog-helpers.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const COORD = 'claude:coord';
const NOW = '2026-11-06T12:00:00.000Z';
const REVIEW = /hb task goals review --as <coordinator>/;
process.env.HB_HOME = path.join(TEST_TMP, 'home');
process.env.HB_FETCH_WINDOW = '0';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const validate = () => ({ ok: true, results: [] });
const GOALS = ['# Goals', '', '1. **G1 Speed.** Fast.', '', '## Goal questions', '',
  '- Q0.1 Does it ship? (check: `hb metrics`)', '- Q1.1 Is it fast? (check: `hb runs report`)', '- Q2.1 Does it hold? (check: the release notes)', ''].join('\n');
const answers = (map) => Object.entries(map).flatMap(([id, a]) => ['--answer', `${id}=${a}`]);
const review = (p, map) => task(p, ['goals', 'review', ...answers(map), '--now', NOW, '--json'], { as: COORD });
const SKILL = 'mine/skill/SKILL.md';
const skill = (n) => `---\nname: skill\ndescription: test\n---\nedit ${n}\n`;
const ALL_YES = { 'Q0.1': 'yes:ships', 'Q1.1': 'yes:fast', 'Q2.1': 'yes:holds' };

// A project with goal questions, a backlog component, its first release active and a ledger.
async function project() {
  const dir = tmp();
  git(dir, 'init', '-q', '--bare', '-b', 'main', path.join(dir, 'remote.git'));
  git(dir, 'clone', '-q', path.join(dir, 'remote.git'), 'p');
  const p = path.join(dir, 'p');
  git(p, 'config', 'user.name', 't');
  git(p, 'config', 'user.email', 't@t');
  writeFile(path.join(p, 'docs/goals.md'), GOALS);
  writeFile(path.join(p, SKILL), skill(0));
  writeJson(manifestPath(p), {
    name: 'fixture', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' },
    components: { mine: { kind: 'skills', source: { type: 'local', path: 'mine' } }, policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } } },
  });
  git(p, 'add', '-A');
  git(p, 'commit', '-qm', 'fixture');
  git(p, 'push', '-q', 'origin', 'main');
  assert.equal((await upgrade(p, { validate, bump: 'patch' })).activated, true);
  task(p, ['init', '--prefix', 'DH'], { as: COORD });
  return p;
}

// A skill edit that gives the next upgrade something to build.
let edits = 0;
const touch = (p) => writeFile(path.join(p, SKILL), skill(++edits));
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
const list = (d) => (fs.existsSync(d) ? fs.readdirSync(d).sort() : []);
// What a refused upgrade must leave as it was: the manifest, the lock, the active release and every built release.
const state = (p) => ({ manifest: read(manifestPath(p)), lock: list(p).filter((f) => f.endsWith('.lock.json')).map((f) => read(path.join(p, f))),
  active: read(statePath(p, 'active.json')), releases: list(statePath(p, 'releases')), builds: list(statePath(p, 'build')) });
const cycleOf = (p) => JSON.parse(read(manifestPath(p))).version.split('.').slice(0, 2).join('.');

let shared;
test('an upgrade that builds nothing is not gated', async () => {
  shared = await project();
  const r = await upgrade(shared, { validate, bump: 'minor' });
  assert.equal(r.upToDate, true);
  assert.match(r.message, /^nothing newer/);
});

test('minor and major refuse without a review', async () => {
  const p = shared;
  touch(p);
  const before = state(p);
  for (const bump of ['minor', 'major']) {
    await assert.rejects(upgrade(p, { validate, bump }), (e) => REVIEW.test(e.message) && e.message.includes(`cycle ${cycleOf(p)}`), bump);
    assert.deepEqual(state(p), before, `--bump ${bump} built nothing`);
  }
  // The default bump is the CLI's; it is refused before validation, so the real validator never runs.
  const cli = spawnSync(process.execPath, [HB, 'upgrade', '--project', p], { cwd: p, encoding: 'utf8', env: process.env, windowsHide: true });
  assert.notEqual(cli.status, 0, cli.stdout);
  assert.match(cli.stderr, REVIEW);
  assert.deepEqual(state(p), before, 'the default bump built nothing');
  const patch = await upgrade(p, { validate, bump: 'patch' });
  assert.equal(patch.activated, true, patch.message);
});

test('a review opens one minor release', async () => {
  const p = shared;
  review(p, ALL_YES);
  touch(p);
  const opened = await upgrade(p, { validate, bump: 'minor' });
  assert.equal(opened.activated, true, opened.message);
  touch(p);
  const before = state(p);
  await assert.rejects(upgrade(p, { validate, bump: 'minor' }), (e) => REVIEW.test(e.message) && /the last review, GR1, was of cycle/.test(e.message));
  assert.deepEqual(state(p), before, 'the second minor release built nothing');
});

test('brief shows the review age', () => {
  const { project: p } = setup(0);
  writeFile(path.join(p, 'docs/goals.md'), GOALS);
  writeJson(manifestPath(p), { name: 'demo', version: '1.4.7' });
  const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
  const goalsPart = () => briefText(brief(p, { fetch: false, now: NOW, archon })).split('\ngoals\n')[1] ?? '';
  assert.match(goalsPart(), /^ {2}goal review: never$/m);
  review(p, { 'Q0.1': 'partly:slow', 'Q1.1': 'no:fails', 'Q2.1': 'yes:holds' });
  assert.match(goalsPart(), /^ {2}goal review: today, 2 partly or no$/m);
  const later = briefText(brief(p, { fetch: false, now: '2026-11-09T11:00:00.000Z', archon }));
  assert.match(later, /^ {2}goal review: 2 days ago, 2 partly or no$/m);
  // A project without goal questions gets no line.
  writeFile(path.join(p, 'docs/goals.md'), '# Goals\n\n1. **G1 Speed.** Fast.\n');
  assert.doesNotMatch(briefText(brief(p, { fetch: false, now: NOW, archon })), /goal review:/);
});

test('a project without goal questions is not gated and its ledger is not read', () => {
  // No Git repository and no origin: a ledger read would fail, so null proves none was attempted.
  const p = tmp();
  writeFile(statePath(p, 'bin/task.mjs'), 'process.exit(3);\n');
  assert.equal(readGoals(p), null, 'no docs/goals.md');
  writeFile(path.join(p, 'docs/goals.md'), '# Goals\n\n1. **G1 Speed.** Fast.\n');
  assert.equal(readGoals(p), null, 'docs/goals.md without goal questions');
  writeFile(path.join(p, 'docs/goals.md'), GOALS);
  assert.throws(() => readGoals(p), /the goal reviews cannot be read/, 'with questions the ledger is read and its failure refuses');
});

// A copy of the source checkout with its first release installed, on main level with a local bare origin.
async function sourceCopy() {
  const work = path.join(tmp(), 'work');
  fs.mkdirSync(work);
  for (const name of ['bin', 'src', 'components', 'profiles', 'model-sets', 'docs', 'package.json', 'LICENSE']) fs.cpSync(path.join(root, name), path.join(work, name), { recursive: true });
  writeJson(path.join(work, 'harness.json'), {
    name: 'hornbook', version: '1.2.3', agents: ['codex'], checks: { ok: 'node -e 0' },
    integration: { allow: [{ target: 'main', actors: [COORD] }] },
    components: { policy: { kind: 'policy', source: { type: 'local', path: 'components/policy' } } },
  });
  writeJson(path.join(work, 'package-lock.json'), { version: '0.1.0', packages: { '': { version: '0.1.0' } } });
  git(work, 'init', '-q', '-b', 'main');
  git(work, 'config', 'user.email', 't@t'); git(work, 'config', 'user.name', 't');
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'initial');
  fs.mkdirSync(path.join(work, '.harness'));
  const mod = (f) => import(pathToFileURL(path.join(work, 'src', f)).href);
  const { buildRelease } = await mod('build.mjs');
  const { install } = await mod('project.mjs');
  install(work, (await buildRelease(work)).dir);
  git(work, 'add', '.'); git(work, 'commit', '-qm', 'first release');
  const bare = `${work}-origin.git`;
  git(path.dirname(work), 'clone', '-q', '--bare', work, bare);
  git(work, 'remote', 'add', 'origin', bare);
  git(work, 'fetch', '-q', 'origin');
  return { work, release: (await mod('release.mjs')).release };
}

test('hb release refuses too', async () => {
  const { work, release } = await sourceCopy();
  const tree = () => ({ head: git(work, 'rev-parse', 'HEAD'), status: git(work, 'status', '--porcelain', '--untracked-files=all'), manifest: read(path.join(work, 'harness.json')) });
  const before = tree();
  const stop = async () => { throw new Error('stopped after the preflight'); };
  const go = (goals) => release(work, { actor: COORD, bump: 'minor', push: false, io: { integration: () => 'main', claims: () => [], upgrade: stop, goals: () => goals } });
  const withQuestions = { cycle: '1.2', lastReview: null, questions: [{ id: 'Q0.1', answer: null }] };
  const refused = await go(withQuestions);
  assert.deepEqual(refused.map((s) => [s.step, s.status]), [['preflight', 'failed']]);
  assert.match(refused[0].detail, REVIEW);
  assert.deepEqual(tree(), before, 'a refused preflight changes no file');
  // No goal questions: the preflight passes and the (stubbed) upgrade is reached.
  const open = await go({ cycle: '1.2', lastReview: null, questions: [] });
  assert.deepEqual(open.slice(0, 2).map((s) => [s.step, s.status]), [['preflight', 'ok'], ['upgrade', 'failed']]);
});
