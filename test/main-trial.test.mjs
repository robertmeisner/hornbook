// DH-2170: once a build's own checks pass, the implement stop check runs the quick tier again on the task head merged with
// the fetched origin/<integration>, in a temporary checkout, without changing the task branch. Offline: origin is a local
// bare repository, and the "tests" are small CommonJS files a stand-in quick tier and singleTest run.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { classifyTrial, skipReason } from '../components/workflows/.shared/main-trial.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.join(import.meta.dirname, '..');
const GATE = path.join(root, 'components/workflows/.shared/gate.mjs');
const REF_LOCK = path.join(root, 'components/backlog/lib/ref-lock.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
// The quick tier runs every tests/*.t.cjs file, the single test one named file; each writes the HB_TEST_RESULTS list.
const RUNNER = `const fs = require('fs'), path = require('path');
const files = process.argv[2] ? [process.argv[2]] : fs.readdirSync('tests').filter((f) => f.endsWith('.t.cjs')).map((f) => 'tests/' + f);
const results = files.map((id) => { try { require(path.resolve(id)); return { id, status: 'passed' }; } catch (e) { console.error(id + ': ' + e.message); return { id, status: 'failed' }; } });
if (process.env.HB_TEST_RESULTS) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify(results));
process.exit(results.some((r) => r.status === 'failed') ? 1 : 0);
`;
const TIERS = { quick: { quick: 'node run.cjs' }, full: { full: 'node run.cjs' }, singleTest: ['node', 'run.cjs', '{test}'] };
// A rule main gains after the claim: src.txt may not say BAD.
const RULE = `if (require('fs').readFileSync('src.txt', 'utf8').includes('BAD')) throw new Error('src.txt says BAD');\n`;
const { WORKFLOW_ID: _run, HB_ARCHON: _archon, HB_WORKFLOW_REFS: _refs, ...outer } = process.env;
const env = { ...outer, HB_INTEGRATION_BRANCH: 'main', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' };
// The stop check's outcome for a complete report whose checks pass, as it is without the trial.
const COMPLETE = { ok: true, blocked: false, message: 'complete', count: 0, checks: 'passed' };

function gitIn(dir, ...a) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...a], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
const writeAll = (dir, files) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), text);
  }
};

// A bare origin whose main holds the base; the run's clone on a task branch with `task` committed; then main gains
// `main` on origin, which the clone has not fetched. Returns the clone and its artifacts folder.
function scenario({ task, main = null, tiers = TIERS }) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-main-trial-'));
  const seed = path.join(dir, 'seed'), origin = path.join(dir, 'origin.git'), repo = path.join(dir, 'repo'), out = path.join(dir, 'artifacts');
  gitIn(dir, 'init', '-q', '-b', 'main', seed);
  writeAll(seed, { 'src.txt': 'good\n', 'run.cjs': RUNNER, 'tests/base.t.cjs': "require('fs').readFileSync('src.txt');\n" });
  gitIn(seed, 'add', '-A');
  gitIn(seed, 'commit', '-qm', 'base');
  const base = gitIn(seed, 'rev-parse', 'HEAD');
  gitIn(dir, 'clone', '-q', '--bare', seed, origin);
  gitIn(seed, 'remote', 'add', 'origin', origin);
  gitIn(dir, 'clone', '-q', origin, repo);
  gitIn(repo, 'checkout', '-q', '-b', 'hb/task-1');
  writeAll(repo, task);
  gitIn(repo, 'add', '-A');
  gitIn(repo, 'commit', '-qm', 'task work');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.hornbook/\n');
  if (tiers) writeAll(repo, { [`${SHARED}/check-tiers.json`]: JSON.stringify(tiers) });
  else writeAll(repo, { [`${SHARED}/checks.json`]: JSON.stringify({ test: 'node run.cjs' }) });
  writeAll(repo, { [`${SHARED}/identity.json`]: '{"release":"r1"}' });
  fs.mkdirSync(path.join(repo, '.hornbook/bin/lib'), { recursive: true });
  fs.copyFileSync(REF_LOCK, path.join(repo, '.hornbook/bin/lib/ref-lock.mjs'));
  if (main) {
    writeAll(seed, main);
    gitIn(seed, 'add', '-A');
    gitIn(seed, 'commit', '-qm', 'main moves on');
    gitIn(seed, 'push', '-q', 'origin', 'main');
  }
  fs.mkdirSync(out);
  const taskText = `Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done\n\nClaim baseline: ${base}`;
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ baseline: base, claimBaseline: base, task: taskText, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } }));
  return { repo, out, tip: main ? gitIn(seed, 'rev-parse', 'HEAD') : base };
}

// The refs, HEAD and worktrees of the clone, which the trial must leave as they were. A symbolic ref (origin/HEAD)
// follows its target and is left out.
const refs = (repo) => Object.fromEntries(gitIn(repo, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)').split('\n').map((l) => l.split(' ')).filter((x) => !x[2]).map((x) => x.slice(0, 2)));
const state = (repo) => ({ head: gitIn(repo, 'rev-parse', 'HEAD'), branch: gitIn(repo, 'symbolic-ref', 'HEAD'), worktrees: gitIn(repo, 'worktree', 'list', '--porcelain'), status: gitIn(repo, 'status', '--porcelain') });

function stopCheck({ repo, out }) {
  fs.writeFileSync(path.join(out, 'implement-status.json'), JSON.stringify({ complete: true, remaining: [] }));
  const r = spawnSync(process.execPath, [GATE, 'implement-complete', out], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const read = (f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'));
  return { ...r, text: r.stdout + r.stderr, diagnostic: read('implement-diagnostic.json'), trial: fs.existsSync(path.join(out, 'main-trial.json')) ? read('main-trial.json') : null };
}

test('new rule on main: the change that breaks it goes back to the builder, and the task branch is untouched', () => {
  const s = scenario({ task: { 'src.txt': 'BAD\n' }, main: { 'tests/rule.t.cjs': RULE } });
  const refsBefore = refs(s.repo), before = state(s.repo);
  const r = stopCheck(s);
  assert.notEqual(r.status, 0, r.text);
  assert.equal(r.diagnostic.ok, false);
  assert.equal(r.diagnostic.blocked, false);
  assert.match(r.diagnostic.message, /run: main trial: tests\/rule\.t\.cjs fails once this change is merged with origin\/main/);
  assert.match(r.diagnostic.message, /git show origin\/main:<file>/);
  assert.match(r.diagnostic.message, /in this task's own files, without merging, rebasing or cherry-picking origin\/main/);
  assert.equal(r.trial.state, 'failed', JSON.stringify(r.trial));
  assert.deepEqual(r.trial.failing, ['tests/rule.t.cjs']);
  assert.deepEqual(r.trial.mainsOwn, []);
  assert.equal(r.trial.tip, s.tip);
  assert.match(r.trial.mergedTree, /^[0-9a-f]{40}$/);
  assert.ok(fs.existsSync(r.trial.log), r.trial.log);
  // Only the fetch moved origin/main; no ref names the trial commit, and its checkouts are gone.
  assert.deepEqual(refs(s.repo), { ...refsBefore, 'refs/remotes/origin/main': s.tip });
  assert.deepEqual(state(s.repo), before);
});

test("main's own failure: a test that fails on main alone does not stall the build", () => {
  const s = scenario({ task: { 'src.txt': 'fine\n' }, main: { 'tests/broken.t.cjs': "throw new Error('broken on main');\n" } });
  const r = stopCheck(s);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(r.diagnostic, COMPLETE);
  assert.equal(r.trial.state, 'passed', JSON.stringify(r.trial));
  assert.deepEqual(r.trial.mainsOwn, ['tests/broken.t.cjs']);
  assert.deepEqual(r.trial.failing, []);
});

test('a build with nothing to try records why it skipped, and its outcome is unchanged', async (t) => {
  const cases = [
    ['up-to-date branch', { task: { 'src.txt': 'BAD\n' } }, /origin\/main is already in the task head/],
    ['conflicting merge', { task: { 'src.txt': 'task\n' }, main: { 'src.txt': 'main\n', 'tests/rule.t.cjs': RULE } }, /conflicts with origin\/main; hornbook-conflict handles that at landing/],
    ['unreachable origin', { task: { 'src.txt': 'BAD\n' }, main: { 'tests/rule.t.cjs': RULE }, unreachable: true }, /the fetch of origin\/main failed/],
    ['project without a quick tier', { task: { 'src.txt': 'BAD\n' }, main: { 'tests/rule.t.cjs': RULE }, tiers: null }, /the project has no quick tier/],
  ];
  for (const [name, spec, reason] of cases) await t.test(name, () => {
    const s = scenario(spec);
    if (spec.unreachable) gitIn(s.repo, 'remote', 'set-url', 'origin', path.join(path.dirname(s.repo), 'gone.git'));
    const before = state(s.repo);
    const r = stopCheck(s);
    assert.equal(r.status, 0, r.text);
    assert.deepEqual(r.diagnostic, COMPLETE);
    assert.equal(r.trial.state, 'skipped');
    assert.match(r.trial.reason, reason);
    assert.deepEqual(state(s.repo), before);
  });
});

test('classifyTrial: a file passing alone on the merged tree failed only under load; one failing alone on the tip is main\'s own', () => {
  const merged = { a: 'failed', b: 'failed', c: 'passed', d: null };
  const tip = { a: 'passed', b: 'failed', d: null };
  assert.deepEqual(classifyTrial(['a', 'b', 'c', 'd'], merged, tip), { own: ['a', 'd'], mains: ['b'], load: ['c'] });
});

test('skipReason checks the quick tier, the fetch, the ancestor and the merge in that order', () => {
  const all = { quick: false, fetchError: 'down', ancestor: true, conflict: true, integration: 'main' };
  assert.match(skipReason(all), /no quick tier/);
  assert.match(skipReason({ ...all, quick: true }), /fetch of origin\/main failed: down/);
  assert.match(skipReason({ ...all, quick: true, fetchError: null }), /already in the task head/);
  assert.match(skipReason({ ...all, quick: true, fetchError: null, ancestor: false }), /conflicts/);
  assert.equal(skipReason({ quick: true, integration: 'main' }), null);
});
