// DH-1805: a fast-lane build whose after-fix check fails only on its own change's regressions goes on to the next
// implement try; any other failed after-fix check, and a coordinator item, still stops it.
// DH-1984: a failed quick check goes to the next try too; when the tries run out the run names the full route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { TEST_TMP } from './temp-root.mjs';

const gate = path.resolve('components/workflows/.shared/gate.mjs');
const dir = path.join(TEST_TMP, 'artifacts');
const repo = path.join(TEST_TMP, 'repo');
const shared = path.join(repo, '.archon/workflows/hornbook/.shared');
const failing = path.join(TEST_TMP, 'failing.json');
// The quick tier fails while this flag file exists.
const quickFails = path.join(TEST_TMP, 'quick-fails');
const quickScript = path.join(TEST_TMP, 'quick.cjs');
fs.mkdirSync(dir);
fs.mkdirSync(shared, { recursive: true });
// No case reaches a real Archon: the run id and binary are cleared unless a case stubs them.
const { WORKFLOW_ID: _run, HB_ARCHON: _archon, ...outer } = process.env;
const env = { ...outer, HB_INTEGRATION_BRANCH: 'main', HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' };
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const write = (file, data) => fs.writeFileSync(file, data);
git('init', '-q');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.invalid');
fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n.hornbook/\n');
// The suite fails the tests named in failing.json; one test run alone: `reg` passes only at the baseline, `base` always fails.
write(path.join(repo, 'state'), 'baseline');
write(path.join(repo, 'suite.cjs'), `const fs=require('fs'); const ids=JSON.parse(fs.readFileSync(${JSON.stringify(failing)},'utf8')); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify(ids.map((id)=>({id,status:'failed'})))); process.exit(1);`);
write(path.join(repo, 'one.cjs'), `const fs=require('fs'); const id=process.argv[2]; const ok=id==='reg'&&fs.readFileSync('state','utf8')==='baseline'; fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:ok?'passed':'failed'}])); process.exit(ok?0:1);`);
git('add', 'state', 'suite.cjs', 'one.cjs');
git('commit', '-qm', 'baseline');
const baseline = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/main', baseline);
write(path.join(repo, 'state'), 'changed');
git('add', 'state');
git('commit', '-qm', 'work');
write(path.join(shared, 'checks.json'), '{}');
write(path.join(shared, 'identity.json'), '{"release":"r1"}');
write(quickScript, `if (require('fs').existsSync(${JSON.stringify(quickFails)})) { console.error('QUICK-MARK missing option'); process.exit(1); }`);
write(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { quick: `node ${JSON.stringify(quickScript)}` }, full: { full: 'node suite.cjs' }, afterFix: { after: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'] }));
// The fast-lane task context, pinned by the provenance's Task context line as in test/implement-complete.test.mjs.
const context = JSON.stringify({ id: 'DH-1', derived: { fastLane: { selected: true } } });
const digest = createHash('sha256').update(context).digest('hex');
write(path.join(dir, 'task-context.json'), context);
const task = `Backlog task DH-1 (version abcdef012345): Example\n\nAcceptance criteria:\n1. Works\n\nDefinition of done:\n1. Done\n\nClaim baseline: ${baseline}\n\nTask context: source "/tmp/source.json" (SHA-256 ${digest}).`;
write(path.join(dir, 'provenance.json'), JSON.stringify({ baseline, claimBaseline: baseline, task, criteriaSnapshot: { id: 'DH-1', version: 'abcdef012345', criteria: [{ number: 1, text: 'Works' }] } }));

const evaluate = (status, ids = []) => {
  write(failing, JSON.stringify(ids));
  write(path.join(dir, 'implement-status.json'), JSON.stringify(status));
  const r = spawnSync(process.execPath, [gate, 'implement-complete', dir], { cwd: repo, env, encoding: 'utf8', windowsHide: true });
  return { ...r, diagnostic: JSON.parse(fs.readFileSync(path.join(dir, 'implement-diagnostic.json'), 'utf8')) };
};
const labels = () => JSON.parse(fs.readFileSync(path.join(dir, 'classification/results.json'), 'utf8')).evidence.map((x) => [x.id, x.classification]);
const FULL_ROUTE = /^fast lane check failed; use hb task fast-lane DH-1 --full/;

test('a fast-lane failure caused by the change goes to the next try', () => {
  const r = evaluate({ complete: true, remaining: [] }, ['reg']);
  assert.deepEqual(labels(), [['reg', 'regression']], r.stdout + r.stderr);
  assert.equal(r.diagnostic.checks, 'failed');
  assert.equal(r.diagnostic.blocked, false, r.diagnostic.message);
  assert.doesNotMatch(r.diagnostic.message, /^fast lane check failed;/);
  assert.match(r.diagnostic.message, /run: afterFix checks failed.*regression[^;]*\breg\b/s);
  assert.notEqual(r.status, 0);
});

test('a fast-lane failure not caused by the change still stops', () => {
  for (const [ids, expected] of [
    [['base'], [['base', 'baseline']]],
    [['base', 'reg'], [['base', 'baseline'], ['reg', 'regression']]],
  ]) {
    const r = evaluate({ complete: true, remaining: [] }, ids);
    assert.deepEqual(labels(), expected, r.stdout + r.stderr);
    assert.equal(r.diagnostic.blocked, true);
    assert.equal(r.diagnostic.checks, 'failed');
    assert.match(r.diagnostic.message, FULL_ROUTE);
  }
});

test('a coordinator item stops a fast-lane build', () => {
  const r = evaluate({ complete: false, remaining: ['coordinator: decide whether the test is in scope'] });
  assert.equal(r.diagnostic.blocked, true);
  assert.match(r.diagnostic.message, /^coordinator-owned work stops retries/);
  assert.doesNotMatch(r.diagnostic.message, /fast lane check failed/);
});

test('a failed quick check goes to the next fast-lane try with its output', () => {
  write(quickFails, '');
  try {
    const r = evaluate({ complete: true, remaining: [] });
    assert.equal(r.diagnostic.checks, 'failed', r.stdout + r.stderr);
    assert.equal(r.diagnostic.blocked, false, r.diagnostic.message);
    assert.doesNotMatch(r.diagnostic.message, /fast lane check failed/);
    assert.match(r.diagnostic.message, /run: checks gate:[^;]*QUICK-MARK missing option/s);
    assert.match(r.stderr, /QUICK-MARK missing option/);
    assert.notEqual(r.status, 0);
  } finally { fs.rmSync(quickFails, { force: true }); }
});

// The final stop after the last try; with node states, a stand-in Archon answers them as test/implement-complete.test.mjs does.
const finalStop = (nodes) => {
  const stub = path.join(TEST_TMP, 'archon-stub.mjs');
  write(stub, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(JSON.stringify({ nodes }))});\n`);
  fs.chmodSync(stub, 0o755);
  const extra = nodes ? { WORKFLOW_ID: 'run1', HB_ARCHON: stub } : {};
  return spawnSync(process.execPath, [gate, 'implement-complete', dir, 'final', '5'], { cwd: repo, env: { ...env, ...extra }, encoding: 'utf8', windowsHide: true });
};

test('a quick check still failing when the tries run out names the full route', () => {
  write(quickFails, '');
  try {
    for (const nodes of [null, [{ nodeId: 'implement', state: 'failed', error: "Loop node 'implement' exceeded max iterations" }]]) {
      const last = evaluate({ complete: true, remaining: [] });
      assert.equal(last.diagnostic.blocked, false, last.diagnostic.message);
      const end = finalStop(nodes);
      assert.notEqual(end.status, 0);
      assert.match(end.stderr, /fast lane check failed; use hb task fast-lane DH-1 --full[\s\S]*QUICK-MARK missing option/);
      if (nodes) assert.match(end.stderr, /QUICK-MARK missing option[\s\S]*implement failed: Loop node 'implement' exceeded max iterations/);
    }
  } finally { fs.rmSync(quickFails, { force: true }); }
});

test('an implement node that failed for another reason names no route', () => {
  write(quickFails, '');
  try {
    const last = evaluate({ complete: true, remaining: [] });
    assert.equal(last.diagnostic.blocked, false, last.diagnostic.message);
    const end = finalStop([{ nodeId: 'implement', state: 'failed', error: 'provider reported unknown: API Error: 400 Content Exists Risk' }]);
    assert.notEqual(end.status, 0);
    assert.match(end.stderr, /implement failed: .*Content Exists Risk/);
    assert.doesNotMatch(end.stderr, /fast lane check failed/);
  } finally { fs.rmSync(quickFails, { force: true }); }
});
