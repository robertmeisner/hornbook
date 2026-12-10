// The self-test's required check runs the quick tier in a project with check tiers, and the full checks otherwise (DH-1799).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const gateFile = path.join(root, 'components/workflows/.shared/gate.mjs');
const repo = path.join(TEST_TMP, 'repo'), shared = path.join(repo, '.archon/workflows/hornbook/.shared');
const marks = path.join(TEST_TMP, 'marks');
const run = (cmd, args) => spawnSync(cmd, args, { cwd: repo, encoding: 'utf8', env: { ...process.env, HB_HEAVY_CHECKS: '0', HB_TEST_CHECK_GRACE_MS: '0' }, windowsHide: true });
const git = (...args) => { const r = run('git', args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
// Each command appends its own marker; `bad` fails after writing it.
const mark = (m, code = 0) => `node -e "require('fs').appendFileSync(process.env.MARKS,'${m}');process.exit(${code})"`;
const tiers = (quick) => ({ quick: { quick }, full: { full: mark('f') }, singleTest: ['node', 'one.cjs', '{test}'] });

before(() => {
  fs.mkdirSync(shared, { recursive: true });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, '.git/info/exclude'), '.archon/\n');
  fs.writeFileSync(path.join(repo, 'state'), 'x');
  git('add', 'state'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base');
  fs.writeFileSync(path.join(shared, 'identity.json'), '{"release":"r1"}');
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify({ checks: mark('c') }));
  fs.mkdirSync(path.join(repo, '.harness'));
  fs.writeFileSync(path.join(repo, '.harness/active.json'), '{"release":"r1"}');
  fs.mkdirSync(path.join(repo, '.archon/workflows/hornbook/hornbook-selftest'));
  fs.writeFileSync(path.join(repo, '.archon/workflows/hornbook/hornbook-selftest/hornbook-selftest.yaml'), 'workflow');
  process.env.MARKS = marks;
});

// One artifacts folder per case, with the provenance a run starts from; the tier file is set or removed per case.
function gate(name, tierFile, ...args) {
  const out = path.join(TEST_TMP, name);
  fs.mkdirSync(out);
  const file = path.join(shared, 'check-tiers.json');
  if (tierFile) fs.writeFileSync(file, JSON.stringify(tierFile)); else fs.rmSync(file, { force: true });
  const provenance = run(process.execPath, [gateFile, 'provenance', out, 'run', 'hornbook-selftest', 'self-test']);
  assert.equal(provenance.status, 0, provenance.stderr);
  fs.rmSync(marks, { force: true });
  const result = run(process.execPath, [gateFile, 'checks', out, ...args]);
  return { result, marks: fs.existsSync(marks) ? fs.readFileSync(marks, 'utf8') : '', checks: JSON.parse(fs.readFileSync(path.join(out, 'checks.json'), 'utf8')) };
}

test('with tiers the self-test check runs only the quick commands', () => {
  const { result, marks: m, checks } = gate('quick-pass', tiers(mark('q')), 'required-check');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(m, 'q');
  assert.deepEqual(checks.map((r) => r.name), ['quick']);
});

test('the shipped self-test asks for the quick tier and keeps its deliberate failure', () => {
  const yaml = fs.readFileSync(path.join(root, 'components/workflows/hornbook-selftest/hornbook-selftest.yaml'), 'utf8');
  assert.match(yaml, /gate\.mjs checks "\$ARTIFACTS_DIR" required-check\n/);
  assert.match(yaml, /\*FAIL\*\) echo "deliberate failure requested" >&2; exit 7 ;;/);
});

test('a failing quick check still stops the self-test', () => {
  const { result, marks: m, checks } = gate('quick-fail', tiers(mark('q', 1)), 'required-check');
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.equal(m, 'q');
  assert.deepEqual(checks.map((r) => [r.name, r.exitCode !== 0]), [['quick', true]]);
});

test('without tiers the self-test check runs the configured checks', () => {
  const { result, marks: m, checks } = gate('untiered', null, 'required-check');
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(m, 'c');
  assert.deepEqual(checks.map((r) => r.name), ['checks']);
});

test('a checks call with no step keeps the full tier', () => {
  const { result, marks: m, checks } = gate('no-step', tiers(mark('q')));
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(m, 'f');
  assert.deepEqual(checks.map((r) => r.name), ['full']);
});
