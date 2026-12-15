// DH-2176: the implement stop check runs no merge trial (DH-2170 added one and DH-2176 removed it): a build whose own
// checks pass is complete even when origin's main gained a test the change fails, and the stop check neither fetches
// main nor writes main-trial.json or main-trial/. Offline: origin is a local bare repository, and the "tests" are small
// CommonJS files a stand-in quick tier runs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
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
// The stop check's outcome for a complete report whose checks pass.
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
function scenario({ task, main = null }) {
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
  writeAll(repo, { [`${SHARED}/check-tiers.json`]: JSON.stringify(TIERS) });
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

// The refs, HEAD and worktrees of the clone, which the stop check must leave as they were. A symbolic ref (origin/HEAD)
// follows its target and is left out.
const refs = (repo) => Object.fromEntries(gitIn(repo, 'for-each-ref', '--format=%(refname) %(objectname) %(symref)').split('\n').map((l) => l.split(' ')).filter((x) => !x[2]).map((x) => x.slice(0, 2)));
const state = (repo) => ({ head: gitIn(repo, 'rev-parse', 'HEAD'), branch: gitIn(repo, 'symbolic-ref', 'HEAD'), worktrees: gitIn(repo, 'worktree', 'list', '--porcelain'), status: gitIn(repo, 'status', '--porcelain') });

function stopCheck({ repo, out }) {
  fs.writeFileSync(path.join(out, 'implement-status.json'), JSON.stringify({ complete: true, remaining: [] }));
  const r = spawnSync(process.execPath, [GATE, 'implement-complete', out], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  const read = (f) => JSON.parse(fs.readFileSync(path.join(out, f), 'utf8'));
  return { ...r, text: r.stdout + r.stderr, diagnostic: read('implement-diagnostic.json'), trial: fs.existsSync(path.join(out, 'main-trial.json')) ? read('main-trial.json') : null };
}

test('no trial: a change that fails a test main gained after the claim still goes to review, and main is not fetched', () => {
  const s = scenario({ task: { 'src.txt': 'BAD\n' }, main: { 'tests/rule.t.cjs': RULE } });
  const refsBefore = refs(s.repo), before = state(s.repo);
  const r = stopCheck(s);
  assert.equal(r.status, 0, r.text);
  assert.deepEqual(r.diagnostic, COMPLETE);
  assert.doesNotMatch(r.text, /main trial/);
  assert.equal(r.trial, null);
  assert.equal(fs.existsSync(path.join(s.out, 'main-trial')), false);
  assert.deepEqual(refs(s.repo), refsBefore);
  assert.notEqual(refsBefore['refs/remotes/origin/main'], s.tip);
  assert.deepEqual(state(s.repo), before);
});
