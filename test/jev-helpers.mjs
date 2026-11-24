// The Jev gate set-up shared by test/jev.test.mjs and test/jev-requests.test.mjs: a repository with a task, one receipt
// per finding and a selection, the gate run, and the stand-in launcher that logs each call.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { git } from './backlog-helpers.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
export const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
export const STUB = path.join(import.meta.dirname, 'fixtures/jev/stub.mjs');
export const LAUNCHER = path.join(import.meta.dirname, 'fixtures/jev/launcher.mjs');

// The repository every gate case starts from: the backlog component under .harness/bin and one committed source file.
// It is built once per test file, the first time a case needs it; each case copies it and writes only its own findings.
let base;
function baseRepo() {
  if (base) return base;
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'jev-base-'));
  fs.cpSync(path.join(repoRoot, 'components/backlog'), path.join(root, '.harness/bin'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@t');
  git(root, 'config', 'user.name', 't');
  fs.mkdirSync(path.join(root, 'src'));
  fs.writeFileSync(path.join(root, 'src/a.txt'), 'a\n');
  fs.writeFileSync(path.join(root, 'src/blob.bin'), Buffer.from([0, 1, 2, 3]));
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'repo');
  base = { root, head: git(root, 'rev-parse', 'HEAD') };
  return base;
}

// findings: [{ text, pad }]. Each finding has its own receipt: receipts/DH-1/g.json alone, else g-<n>.json.
// pad adds that many characters to the receipt only, which makes the request large without changing the finding.
export function gateRepoWith(findings, subject = 'task') {
  const origin = baseRepo();
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'jev-gate-'));
  fs.cpSync(origin.root, root, { recursive: true });
  const head = origin.head;
  const dir = path.join(root, 'artifacts');
  fs.mkdirSync(path.join(dir, 'evidence/receipts/DH-1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'evidence/task.json'), JSON.stringify({ file: 'task.txt' }));
  fs.writeFileSync(path.join(dir, 'evidence/task.txt'), 'Task DH-1\n');
  const selected = findings.map((f, k) => {
    const receipt = findings.length === 1 ? 'receipts/DH-1/g.json' : `receipts/DH-1/g-${k + 1}.json`;
    const body = { type: 'grill', findings: [{ id: 'F1', severity: 'should', text: f.text }] };
    if (f.pad) body.note = 'x'.repeat(f.pad);
    fs.writeFileSync(path.join(dir, 'evidence', receipt), JSON.stringify(body));
    return { receipt, hash: 'h', finding: 'F1', severity: 'should', text: f.text, head: subject === 'code' ? head : null, taskVersion: 'v1', deferred: false };
  });
  fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify({ id: 'DH-1', subject, taskVersion: 'v1', ledger: 'abc1234', findings: selected }));
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ run: 'run-1' }));
  return { root, head, dir };
}

export const gateRepo = (subject = 'task', text = 'tighten the rule') => gateRepoWith([{ text }], subject);

// Runs the gate step. The launcher defaults to the stub; env overrides it, e.g. with standIn().
export function gateRun(root, dir, env = {}) {
  const res = spawnSync(process.execPath, [GATE, 'jev-adjudicate', dir], { cwd: root, encoding: 'utf8', env: { ...process.env, HB_JEV_LAUNCHER: STUB, ...env }, windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  return { stdout: res.stdout, stderr: res.stderr, route: JSON.parse(fs.readFileSync(path.join(dir, 'jev/route.json'), 'utf8')) };
}

// The environment that points a run at the stand-in launcher with this plan. Its calls are logged to calls.log.
export function standIn(plan = {}) {
  const folder = fs.mkdtempSync(path.join(TEST_TMP, 'jev-calls-'));
  return { HB_JEV_LAUNCHER: LAUNCHER, HB_JEV_TEST_PLAN: JSON.stringify(plan), HB_JEV_TEST_LOG: path.join(folder, 'calls.log') };
}

// The calls the stand-in launcher started, in order: { call, route, request }.
export function callsLogged(env) {
  if (!fs.existsSync(env.HB_JEV_TEST_LOG)) return [];
  return fs.readFileSync(env.HB_JEV_TEST_LOG, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
