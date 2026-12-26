// The build's checks gate attributes a failed leak-guard entry to the test files its hooks name (DH-1810), as hb lane check does
// (DH-1000): the owners run alone, and at the claim baseline when that leaves them open, and a guard failure nobody can be blamed for stays an unknown item.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const gateFile = path.join(root, 'components/workflows/.shared/gate.mjs');
const GUARD = 'test/process-leaks.mjs', A = 'test/a.test.mjs';

// The suite writes the results RESULTS holds, prints LOG and fails. A single run logs its argument (h at the head, b at the
// baseline); like the real guard, a file that is no .test.mjs exits 2 with no result entry. At the head FAIL_ALONE fails.
const files = {
  'suite.cjs': `require('fs').writeFileSync(process.env.HB_TEST_RESULTS,process.env.RESULTS); console.log(process.env.LOG); process.exit(1)`,
  'one.cjs': `const fs=require('fs'),id=process.argv[2],head=fs.existsSync('head'); fs.appendFileSync(process.env.SINGLES,(head?'h ':'b ')+id+'\\n'); if(!id.endsWith('.test.mjs'))process.exit(2); const failing=head&&(process.env.FAIL_ALONE||'').split(',').includes(id); fs.writeFileSync(process.env.HB_TEST_RESULTS,JSON.stringify([{id,status:failing?'failed':'passed'}])); process.exit(failing?1:0)`,
  [GUARD]: '// the guard\n',
  [A]: '// a\n',
  'test/b.test.mjs': '// b\n',
};

function scratch(t) {
  const temp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-leak-owner-'));
  t.after(() => removeFolder(temp));
  const repo = path.join(temp, 'repo'), out = path.join(temp, 'out'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
  const singles = path.join(temp, 'singles'), record = path.join(repo, '.hornbook/checks/fingerprints.json');
  fs.mkdirSync(shared, { recursive: true }); fs.mkdirSync(out);
  const run = (cmd, args, env = process.env) => spawnSync(cmd, args, { cwd: repo, env: { ...env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, encoding: 'utf8', windowsHide: true });
  const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  git('init', '-q'); fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n.hornbook/\nhead\n');
  for (const [name, data] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true }); fs.writeFileSync(path.join(repo, name), data); }
  git('add', ...Object.keys(files)); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(out, 'provenance.json'), JSON.stringify({ claimBaseline: git('rev-parse', 'HEAD') }));
  fs.writeFileSync(path.join(shared, 'checks.json'), '{}'); fs.writeFileSync(path.join(shared, 'identity.json'), '{"release":"r1"}');
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ quick: { q: 'node -e ""' }, full: { full: 'node suite.cjs' }, singleTest: ['node', 'one.cjs', '{test}'] }));
  fs.writeFileSync(path.join(repo, 'head'), '');
  const read = (name) => JSON.parse(fs.readFileSync(path.join(out, name), 'utf8'));
  // Each call starts without a fingerprint record or rerun log, so an earlier call's recorded owner is never `known`.
  const gate = ({ results, log, failAlone = '' }) => {
    fs.rmSync(record, { force: true }); fs.rmSync(singles, { force: true });
    const result = run(process.execPath, [gateFile, 'checks', out, 'verify'], { ...process.env, RESULTS: JSON.stringify(results), LOG: log, FAIL_ALONE: failAlone, SINGLES: singles });
    const reruns = fs.existsSync(singles) ? fs.readFileSync(singles, 'utf8').trim().split('\n') : [];
    return { result, reruns, check: read('checks.json')[0], evidence: read('classification/results.json').evidence };
  };
  return { repo, gate };
}

// The spec reporter's outer failure summary with one guard hook per owner, in the format test/process-leaks.mjs prints.
const hook = (owner) => `test at ${GUARD}:63:5\n✖ /tmp/x/${GUARD} (6.475465ms)\n  Error: leaked child process from ${owner} (pid 123, 456)\n      at TestContext.<anonymous> (file:///tmp/x/${GUARD}:78:13)\n`;
const summary = (...owners) => `nested suite output\n✖ failing tests:\n\n${owners.map(hook).join('\n')}`;
const guardFailed = (...more) => [{ id: GUARD, status: 'failed' }, { id: A, status: 'passed' }, { id: 'test/b.test.mjs', status: 'passed' }, ...more];
const guardRuns = (reruns) => reruns.filter((x) => x.endsWith(` ${GUARD}`));

test('a build whose only failure is the guard naming a test that passes alone goes on, without a baseline run', (t) => {
  const s = scratch(t);
  const { result, reruns, check, evidence } = s.gate({ results: guardFailed(), log: summary(A) });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(check.exitCode, 0); assert.equal(check.suiteExitCode, 1);
  assert.deepEqual(check.loadSensitive.map((x) => x.id), [A]);
  assert.deepEqual(evidence.map((x) => [x.id, x.classification]), [[A, 'suite-only']]);
  assert.deepEqual(reruns, [`h ${A}`]);
});

test('a real leak still stops the build: an owner that fails alone at the head is a regression or flaky, never suite-only', (t) => {
  const s = scratch(t);
  const { result, reruns, check, evidence } = s.gate({ results: guardFailed(), log: summary(A), failAlone: A });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(check.exitCode, 1); assert.equal('loadSensitive' in check, false);
  const owner = evidence.find((x) => x.id === A);
  assert.ok(owner, JSON.stringify(evidence));
  assert.ok(['regression', 'flaky'].includes(owner.classification), owner.classification);
  assert.deepEqual(guardRuns(reruns), []);
});

test('a guard failure nobody can be blamed for stays an unknown guard item that is never rerun, and keeps the check failed', (t) => {
  const s = scratch(t);
  const unknownGuard = ({ result, reruns, check, evidence }) => {
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(check.exitCode, 1); assert.equal('loadSensitive' in check, false);
    const guard = evidence.find((x) => x.id === GUARD);
    assert.ok(guard, JSON.stringify(evidence));
    assert.equal(guard.classification, 'unknown');
    assert.match(guard.reason, /attribution/);
    assert.equal(guard.isolated ?? null, null);
    assert.deepEqual(guardRuns(reruns), []);
    return evidence;
  };
  // A hook names a test file the results list does not hold.
  unknownGuard(s.gate({ results: guardFailed(), log: summary('test/c.test.mjs') }));
  // An after-suite descendant leak names no test.
  const descendant = unknownGuard(s.gate({ results: guardFailed(), log: `${summary(A)}\nleaked Node process from ${path.join(s.repo, A)} (pid 789, could not stop safely)` }));
  assert.equal(descendant.some((x) => x.id === A), false);
  // One hook names a listed owner that passes alone, another hook cannot be attributed: the owner is still classified.
  const mixed = unknownGuard(s.gate({ results: guardFailed(), log: summary(A, 'test/unlisted.test.mjs') }));
  assert.equal(mixed.find((x) => x.id === A)?.classification, 'suite-only');
});

test('the lane and the build share one leak-owner module: the two copies are byte-identical', () => {
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
  assert.equal(read('components/workflows/.shared/leak-owners.mjs'), read('components/backlog/lib/leak-owners.mjs'));
});
