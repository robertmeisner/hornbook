// hornbook-integrate launch: who may start it, the task state it needs, and the journal it pins before Archon starts.
// A stub task script answers `show`; nothing here starts Archon.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { cancelLaunch, journals, launchIntegrate, settleLaunch } from '../src/integrate.mjs';
import { settleFailedLaunch } from '../src/run-start.mjs';
import { sha256 } from '../src/util.mjs';
import { sealRelease } from './release-fixture.mjs';

const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
const COORD = 'claude:coord';
const ALLOW = { allow: [{ target: 'main', actors: [COORD] }] };

function project(integration = ALLOW) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-launch-'));
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  const dir = path.join(root, 'p');
  git(root, 'clone', '-q', remote, dir);
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.com'], ['commit.gpgsign', 'false']]) git(dir, 'config', k, v);
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ integration }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  const target = git(dir, 'rev-parse', 'HEAD');
  git(dir, 'push', '-q', 'origin', 'main');
  fs.mkdirSync(path.join(dir, '.harness/bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/active.json'), JSON.stringify({ release: 'rel' }));
  fs.mkdirSync(path.join(dir, '.harness/releases/rel/archon/hornbook/.shared'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness/releases/rel/archon/hornbook/.shared/checks.json'), JSON.stringify({ test: 'node --version' }));
  sealRelease(path.join(dir, '.harness/releases/rel'));
  fs.writeFileSync(path.join(dir, '.harness/bin/task.mjs'), `import fs from 'node:fs';
process.stdout.write(JSON.stringify(JSON.parse(fs.readFileSync(new URL('../stub.json', import.meta.url), 'utf8'))[process.argv[2]]));
`);
  const head = 'b'.repeat(40);
  const show = { ledger: 'c'.repeat(40), id: 'DH-9', version: 'v1', meta: { coordinator: COORD, po: 'human:robert', integration: 'main' },
    derived: { stage: 'VERIFY', claim: { baseline: target }, released: null, batchBaseline: target, reviewedHead: head, inputs: { taskBranch: head } } };
  const stub = (change = (s) => s) => fs.writeFileSync(path.join(dir, '.harness/stub.json'), JSON.stringify({ show: change(structuredClone(show)) }));
  stub();
  return { dir, target, head, stub };
}

const none = () => ({ runs: [] });
const launch = (p, opts = {}) => launchIntegrate(p.dir, { task: 'DH-9', actor: COORD, listRuns: none, ...opts });
const code = (fn) => { try { fn(); } catch (e) { return e.code ?? e.message; } return 'launched'; };
const bases = (p) => git(p.dir, 'branch', '--list', 'hb/integrate-base/*');

test('launch refuses every missing authority or task condition by name and starts nothing', () => {
  const p = project();
  const cases = [
    ['implementer', {}, { actor: 'codex:w1' }, 'not-authorized'],
    ['pool actor', (s) => { s.meta.coordinator = 'pool:agents'; return s; }, { actor: 'pool:agents' }, 'not-authorized'],
    ['absent roles', (s) => { s.meta.coordinator = ''; s.meta.po = ''; return s; }, {}, 'not-authorized'],
    ['unnamed actor', {}, { actor: 'robert' }, 'not-authorized'],
    ['no task', {}, { task: '' }, 'no-task'],
    ['--no-worktree', {}, { noWorktree: true }, 'no-worktree'],
    ['unattested fast lane', (s) => { s.derived.fastLane = { selected: true, eligible: false, reason: 'diff attestation missing or stale' }; return s; }, {}, 'fast-lane-ineligible'],
    ['not VERIFY', (s) => { s.derived.stage = 'ACCEPTANCE'; return s; }, {}, 'wrong-stage'],
    ['no claim baseline', (s) => { s.derived.claim = null; return s; }, {}, 'no-claim-baseline'],
    ['branch moved after review', (s) => { s.derived.inputs.taskBranch = 'd'.repeat(40); return s; }, {}, 'reviewed-head-mismatch'],
    // Refresh merges that keep the reviewed patch cover the moved head, so the next check is the one that refuses (DH-1103).
    ['branch moved by refresh merges', (s) => { s.derived.inputs.taskBranch = 'd'.repeat(40); s.derived.inputs.refreshMerges = ['d'.repeat(40)]; s.meta.integration = ''; return s; }, {}, 'no-integration'],
    ['refresh merges of an older head', (s) => { s.derived.inputs.taskBranch = 'd'.repeat(40); s.derived.inputs.refreshMerges = ['e'.repeat(40)]; return s; }, {}, 'reviewed-head-mismatch'],
    ['no integration', (s) => { s.meta.integration = ''; return s; }, {}, 'no-integration'],
    ['integration not on origin', (s) => { s.meta.integration = 'release'; return s; }, {}, 'no-origin-target'],
    ['Archon runs one', {}, { listRuns: () => ({ runs: [{ id: 'r1', workflow_name: 'hornbook-integrate', status: 'paused', user_message: 'DH-9 target=x' }] }) }, 'run-unfinished'],
  ];
  for (const [why, change, opts, want] of cases) {
    p.stub(typeof change === 'function' ? change : undefined);
    assert.equal(code(() => launch(p, opts)), want, why);
    assert.deepEqual(journals(p.dir), [], why);
    assert.equal(bases(p), '', why);
  }
  p.stub();
  // The PO may launch too, and another task's or a finished Archon run does not block.
  const runs = () => ({ runs: [{ id: 'r1', workflow_name: 'hornbook-integrate', status: 'running', user_message: 'DH-10 target=x' }, { id: 'r2', workflow_name: 'hornbook-integrate', status: 'completed', user_message: 'DH-9 target=x' }] });
  assert.equal(launch(p, { actor: 'human:robert', listRuns: runs }).actor, 'human:robert');
});

test('a head moved by refresh merges launches and still pins the reviewed head (DH-1103)', () => {
  const p = project();
  p.stub((s) => { s.derived.inputs.taskBranch = 'd'.repeat(40); s.derived.inputs.refreshMerges = ['d'.repeat(40)]; return s; });
  const saved = JSON.parse(fs.readFileSync(launch(p).file, 'utf8'));
  assert.equal(saved.reviewedHead, p.head);
  assert.match(saved.message, new RegExp(` reviewed=${p.head} `));
});

test('launch pins the task, target, release and checks in a journal and a base branch before any run', () => {
  const p = project();
  const j = launch(p);
  assert.match(j.launch, /^[\w-]+$/);
  assert.equal(j.file, path.join(p.dir, '.harness/integration', `${j.launch}.json`));
  const saved = JSON.parse(fs.readFileSync(j.file, 'utf8'));
  assert.equal(saved.message, `DH-9 target=${p.target} reviewed=${p.head} launch=${j.launch} actor=${saved.actor}`);
  assert.deepEqual(
    [saved.phase, saved.actor, saved.taskVersion, saved.batchBaseline, saved.claimBaseline, saved.reviewedHead, saved.ledger, saved.integration, saved.target, saved.release, saved.workflow, saved.base],
    ['launching', COORD, 'v1', p.target, p.target, p.head, 'c'.repeat(40), 'main', p.target, 'rel', 'hornbook-integrate', `hb/integrate-base/${j.launch}`],
  );
  assert.deepEqual(saved.checks, { test: 'node --version' });
  assert.deepEqual(saved.permissionAtLaunch, { ok: true, reason: `integration.allow names ${COORD} for main` });
  assert.equal(git(p.dir, 'rev-parse', `hb/integrate-base/${j.launch}`), p.target);
  fs.writeFileSync(path.join(p.dir, 'later.txt'), 'later\n');
  git(p.dir, 'add', 'later.txt');
  git(p.dir, 'commit', '-qm', 'move target');
  git(p.dir, 'push', '-q', 'origin', 'main');
  assert.notEqual(git(p.dir, 'rev-parse', 'origin/main'), p.target);
  assert.equal(git(p.dir, 'rev-parse', `hb/integrate-base/${j.launch}`), p.target);
  assert.equal(JSON.parse(fs.readFileSync(j.file, 'utf8')).target, p.target);
  assert.equal(code(() => launch(p)), 'run-unfinished');
  // Bound to the run Archon named: renamed, and the per-launch base stays until that run has ended.
  settleLaunch(p.dir, j, 'run-1', 1);
  assert.deepEqual(journals(p.dir).map((x) => [path.basename(x.file), x.j.run, x.j.phase]), [['run-1.json', 'run-1', 'running']]);
  assert.equal(bases(p), j.base);
});

test('the merge suffix is read from the pinned target commit and pinned in the journal and the message', () => {
  // No setting, null and an empty string all keep today's message and pin no suffix.
  for (const mergeMessageSuffix of [undefined, null, '']) {
    const p = project({ ...ALLOW, mergeMessageSuffix });
    const j = launch(p);
    const saved = JSON.parse(fs.readFileSync(j.file, 'utf8'));
    assert.equal(saved.message, `DH-9 target=${p.target} reviewed=${p.head} launch=${j.launch} actor=${COORD}`, String(mergeMessageSuffix));
    assert.equal('mergeSuffix' in saved, false, String(mergeMessageSuffix));
  }
  // The target commit's value wins over a different, uncommitted worktree copy, and its encoding sits before actor=.
  const p = project({ ...ALLOW, mergeMessageSuffix: '[skip ci]' });
  fs.writeFileSync(path.join(p.dir, 'harness.json'), JSON.stringify({ integration: ALLOW }));
  const j = launch(p);
  const saved = JSON.parse(fs.readFileSync(j.file, 'utf8'));
  assert.equal(saved.mergeSuffix, '[skip ci]');
  assert.equal(saved.message, `DH-9 target=${p.target} reviewed=${p.head} launch=${j.launch} suffix=%5Bskip%20ci%5D actor=${COORD}`);
  assert.equal(git(p.dir, 'rev-parse', `hb/integrate-base/${j.launch}`), p.target);
});

test('a malformed merge suffix refuses the launch by name with no journal and no base branch', () => {
  const cases = [
    ['not a string', 5],
    ['a control character', '[skip\u0001ci]'],
    ['a lone surrogate', '\ud800'],
    ['over 200 characters', 'x'.repeat(201)],
  ];
  for (const [why, mergeMessageSuffix] of cases) {
    const p = project({ ...ALLOW, mergeMessageSuffix });
    assert.equal(code(() => launch(p)), 'bad-merge-suffix', why);
    assert.deepEqual(journals(p.dir), [], why);
    assert.equal(bases(p), '', why);
  }
});

test('zero or multiple matching runs leave the launch pending and block the task', () => {
  const p = project();
  const a = launch(p);
  assert.throws(() => settleLaunch(p.dir, a, null, 0), (e) => e.code === 'ambiguous-launch');
  assert.equal(journals(p.dir).length, 1);
  assert.notEqual(bases(p), '');
  assert.equal(code(() => launch(p)), 'run-unfinished');
  const q = project();
  const b = launch(q);
  assert.throws(() => settleLaunch(q.dir, b, null, 2), (e) => e.code === 'ambiguous-launch' && e.message.includes(b.file));
  assert.deepEqual(journals(q.dir).map((x) => [x.j.phase, x.j.refusal.code, x.j.refusal.kind]), [['refused', 'ambiguous-launch', 'hold']]);
  assert.equal(code(() => launch(q)), 'run-unfinished');
});

test('a launch whose Archon child fails to start is removed with its base branch, so it blocks nothing', () => {
  const p = project();
  const a = launch(p);
  settleFailedLaunch(p.dir, { ...a, started: true }, 'hornbook-integrate', Object.assign(new Error('spawn archon ENOENT'), { syscall: 'spawn archon' }));
  assert.deepEqual(journals(p.dir), []);
  assert.equal(bases(p), '');
  assert.equal(code(() => launch(p)), 'launched');
});

test('a finished or finally refused journal does not block a new launch; every unfinished one does, retryable or not', () => {
  const p = project();
  const dir = path.join(p.dir, '.harness/integration');
  const write = (name, j) => fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ v: 1, task: 'DH-9', launch: name, run: name, ...j }));
  const reset = () => { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); };
  fs.mkdirSync(dir, { recursive: true });
  write('done', { phase: 'done' });
  write('final', { phase: 'refused', refusal: { code: 'fast-forward', kind: 'final', from: 'running' } });
  write('other', { task: 'DH-10', phase: 'intent' });
  assert.equal(code(() => launch(p)), 'launched');
  // A retryable refusal before the intent still blocks: hb run --check may finish that run, so a second one must not start.
  reset();
  write('early', { phase: 'refused', refusal: { code: 'permission', kind: 'retry', from: 'checked' } });
  assert.equal(code(() => launch(p)), 'run-unfinished');
  reset();
  write('late', { phase: 'refused', refusal: { code: 'ambiguous-update', kind: 'hold', from: 'intent' } });
  assert.equal(code(() => launch(p)), 'run-unfinished');
});

test('a second launcher is refused while the first holds the per-task lock', () => {
  const p = project();
  const lock = path.join(p.dir, '.harness/integration/locks', `task-${sha256('DH-9').slice(0, 16)}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, host: os.hostname(), at: 'x' }));
  assert.equal(code(() => launch(p)), 'lock-held');
  assert.deepEqual(journals(p.dir), []);
  fs.rmSync(lock);
  assert.equal(typeof launch(p).launch, 'string');
});

test('a signal closes a landing and drops its base branch only when its run has ended', () => {
  for (const [status, phase, kept] of [['running', 'running', true], [null, 'running', true], ['cancelled', 'refused', false]]) {
    const p = project();
    const j = launch(p);
    cancelLaunch(p.dir, j, 'run-1', status);
    assert.deepEqual([journals(p.dir)[0].j.phase, bases(p) !== ''], [phase, kept], String(status));
  }
});
