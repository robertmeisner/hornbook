// DH-2314: the Jev advice a build or a review may ask, through the gate, with the stub launcher. Each request is recorded.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';
import { GATE, STUB } from './jev-helpers.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');

// A repository with the backlog component under .harness/bin, a baseline commit and one task commit after it, and a run's
// artifacts holding message.md with three criteria and the verify step's check results.
function project() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'jev-advice-'));
  fs.cpSync(path.join(repoRoot, 'components/backlog'), path.join(root, '.harness/bin'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/b.mjs'), "export const B = 'committed-marker';\n");
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'baseline');
  const baseline = git(root, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(root, 'src/b.mjs'), "export const B = 'committed-marker';\nexport const added = 'task-change-line';\n");
  git(root, 'commit', '-qam', 'task change');
  const dir = path.join(root, 'artifacts');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'message.md'), [
    'Backlog task DH-1 (version abcdef123456): A title', '', 'Review range: origin/main...HEAD', '',
    'Acceptance criteria:', '1. The parser reads the file.', '2. The writer adds `added` to src/b.mjs.', '   Check: a test reads it.', '3. The log names the run.', '',
    'Definition of done:', '1. Tests pass.', '', `Claim baseline: ${baseline}`, '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'checks.json'), JSON.stringify([{ name: 'test', command: 'npm run test:changed', exitCode: 0, head: git(root, 'rev-parse', 'HEAD') }]));
  return { root, dir, keep: path.join(root, 'kept-request.json') };
}

const gate = (p, args, env) => spawnSync(process.execPath, [GATE, ...args], { cwd: p.root, encoding: 'utf8', env, windowsHide: true });
const withStub = (p) => ({ ...process.env, HB_JEV_LAUNCHER: STUB, HB_JEV_STUB_KEEP: p.keep });
const records = (p) => fs.readFileSync(path.join(p.dir, 'jev-advice/requests.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

test('a builder asks about each criterion once and the answer is printed and recorded', () => {
  const p = project();
  const ready = gate(p, ['jev-ready', p.dir], withStub(p));
  assert.equal(ready.status, 0, ready.stderr);
  assert.ok(fs.existsSync(path.join(p.dir, 'jev-advice/ready.json')), 'jev-ready writes ready.json when the launcher exists');
  const res = gate(p, ['jev-advice', p.dir, 'criteria', '--step', 'implement'], withStub(p));
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.split('\n').filter((l) => /^jev criterion #\d+:/.test(l));
  assert.deepEqual(lines, [1, 2, 3].map((n) => `jev criterion #${n}: met (selected, p=0.9)`));
  const [record] = records(p);
  assert.equal(records(p).length, 1);
  assert.deepEqual({ ...record, answers: undefined }, { step: 'implement', kind: 'criteria', called: true, questions: 3, model: 'jev-stub-1.0.0', answers: undefined, request: 1 });
  assert.deepEqual(record.answers.map((a) => [a.criterion, a.value, a.status, a.probability]), [[1, true, 'selected', 0.9], [2, true, 'selected', 0.9], [3, true, 'selected', 0.9]]);
  // The request carries the criteria, the diff since the claim baseline and the latest check results.
  const sent = JSON.parse(fs.readFileSync(p.keep, 'utf8'));
  assert.equal(Object.keys(sent.questions).length, 3);
  assert.deepEqual(sent.state.criteria.map((c) => c.text), ['The parser reads the file.', 'The writer adds `added` to src/b.mjs.\n   Check: a test reads it.', 'The log names the run.']);
  const evidence = JSON.stringify(sent.state.evidence);
  assert.match(evidence, /task-change-line/);
  assert.match(evidence, /test: exit 0/);
  assert.ok(fs.existsSync(path.join(p.dir, 'jev-advice/1/request.json')) && fs.existsSync(path.join(p.dir, 'jev-advice/1/response.json')));
});

test("a reviewer's second opinion sends the named file as it is at HEAD and is recorded as a finding", () => {
  const p = project();
  // The worktree copy differs from HEAD; only the committed text is evidence.
  fs.writeFileSync(path.join(p.root, 'src/b.mjs'), 'uncommitted-text\n');
  const finding = path.join(p.root, 'finding.txt');
  fs.writeFileSync(finding, 'src/b.mjs:2 exports a constant nobody reads; reported by a@example.com\n');
  const res = gate(p, ['jev-advice', p.dir, 'finding', finding, '--step', 'review'], withStub(p));
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^jev finding: defect present \(selected, p=0\.9\)$/m);
  const sent = JSON.parse(fs.readFileSync(p.keep, 'utf8'));
  assert.equal(Object.keys(sent.questions).length, 1);
  const evidence = JSON.stringify(sent.state.evidence);
  assert.match(evidence, /committed-marker/);
  assert.match(evidence, /task-change-line/);
  assert.doesNotMatch(evidence, /uncommitted-text/);
  assert.match(sent.state.finding, /<email>/, 'the finding text is scrubbed');
  const [record] = records(p);
  assert.deepEqual([record.kind, record.step, record.called, record.questions, record.model], ['finding', 'review', true, 1, 'jev-stub-1.0.0']);
  assert.deepEqual(record.answers.map((a) => [a.value, a.status, a.probability]), [[true, 'selected', 0.9]]);
});

test('without a launcher nothing is offered or called, and the request is recorded as not called', () => {
  const p = project();
  const env = { ...process.env, HB_JEV_STUB_KEEP: p.keep };
  delete env.HB_JEV_LAUNCHER;
  delete env.LOCALAPPDATA;
  const ready = gate(p, ['jev-ready', p.dir], env);
  assert.equal(ready.status, 0, ready.stderr);
  assert.ok(!fs.existsSync(path.join(p.dir, 'jev-advice/ready.json')));
  const res = gate(p, ['jev-advice', p.dir, 'criteria', '--step', 'implement'], env);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^jev: unavailable \(Jev launcher is not configured: .+\)$/m);
  assert.ok(!fs.existsSync(p.keep), 'no launcher was started');
  const [record] = records(p);
  assert.equal(records(p).length, 1);
  assert.deepEqual([record.step, record.kind, record.called, record.questions], ['implement', 'criteria', false, 0]);
  assert.match(record.cause, /^Jev launcher is not configured/);
});
