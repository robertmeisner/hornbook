// DH-2163: hb run --retire keeps Archon's final status on the retirement line (archonStatus), completes a retirement an
// older hb wrote without it, and refuses a run whose linked worktree holds work no other branch keeps.
// retireSettledRun is called in-process against the stand-in Archon, set up as test/run-retire.test.mjs's release case.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { retireSettledRun } from '../src/run-cancel.mjs';
import { builderIdentity } from '../src/build.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const BY = 'claude:retire';
const root = fs.mkdtempSync(path.join(TEST_TMP, 'run-retire-historical-'));
const home = path.join(root, 'home');
const p = path.join(root, 'project');
const STATE = path.join(root, 'state');
const journal = path.join(p, '.harness/runs.jsonl');
const plat = `${process.platform}-${process.arch}`;
const g = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'gc.auto=0', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const lines = () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

placeStandIn(path.join(home, '.dev-harness/tools/archon/0.14.0', path.basename(process.execPath)));
const rel = path.join(p, '.harness/releases/test');
fs.mkdirSync(rel, { recursive: true });
fs.mkdirSync(STATE, { recursive: true });
g(root, 'init', '-q', '-b', 'main', p);
const gates = { 'hornbook-selftest': ['x'] };
writeWorkflows(rel, gates);
installWorkflows(p, rel);
const tools = { archon: { version: '0.14.0', bin: { [plat]: path.basename(process.execPath) } } };
const lockFingerprint = writeLock(rel, tools);
const content = releaseContent(rel);
const builder = builderIdentity();
fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} }));
fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates, tools }));
g(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json');
g(p, 'commit', '-qm', 'release');
const baseline = g(p, 'rev-parse', 'HEAD');

// A run's linked worktree on a branch of its own, cut from main.
const worktree = (name) => {
  const wt = path.join(root, 'wt', name);
  g(p, 'worktree', 'add', '-q', '-b', `run-${name}`, wt);
  return wt;
};
const RUNS = {
  failed: ['aaaaaaaa-1111-4111-8111-111111111111', 'failed', worktree('failed')],
  older: ['bbbbbbbb-2222-4222-8222-222222222222', 'completed', worktree('older')],
  dirty: ['cccccccc-3333-4333-8333-333333333333', 'cancelled', worktree('dirty')],
  ahead: ['dddddddd-4444-4444-8444-444444444444', 'completed', worktree('ahead')],
  again: ['eeeeeeee-5555-4555-8555-555555555555', 'failed', worktree('again')],
};
const rows = Object.fromEntries(Object.entries(RUNS).map(([k, [id, status, wt]]) => [k, { id, workflow_name: 'hornbook-selftest', status,
  metadata: {}, nodes: [], working_path: wt, transcript_path: path.join(root, 'logs', `${id}.jsonl`), checkout_baseline: { commit: baseline } }]));
publishStandInState(fs, STATE, { runs: Object.values(rows) });
const shim = path.join(root, 'shim.cjs');
fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: RUNS.failed[0], HELLO_GRANDCHILD: '' }));
const previous = Object.fromEntries(['HB_HOME', 'NODE_OPTIONS'].map((k) => [k, process.env[k]]));
Object.assign(process.env, { HB_HOME: home, NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
after(() => {
  for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  removeFolder(root);
});
const retire = (row) => retireSettledRun(p, { runId: row.id, actor: BY, reason: 'too old to check', runs: [row] });

test('a failed run whose release hb cannot verify is retired with Archon\'s final status', () => {
  const dir = path.join(root, 'artifacts/runs', rows.failed.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'provenance.json'), JSON.stringify({ release: 'gone-1.0.0', lockFingerprint, builder, baseline }));
  fs.rmSync(journal, { force: true });
  retire(rows.failed);
  const [written, ...rest] = lines();
  assert.equal(rest.length, 0, 'exactly one line');
  assert.equal(written.run, rows.failed.id);
  assert.equal(written.archonStatus, 'failed');
  assert.match(written.reason, /release gone-1\.0\.0 named in provenance\.json is not installed/);
});

test('a retirement an older hb wrote without archonStatus is completed by one appended line', () => {
  const older = { run: rows.older.id, workflow: 'hornbook-selftest', retired: true, reason: 'retired by 0.12.517', by: BY, retiredAt: '2026-11-20T00:00:00.000Z' };
  fs.writeFileSync(journal, `${JSON.stringify(older)}\n`);
  const before = fs.readFileSync(journal);
  retire(rows.older);
  const after = fs.readFileSync(journal);
  assert.deepEqual(after.subarray(0, before.length), before, 'the earlier bytes are unchanged');
  const added = after.subarray(before.length).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(added.length, 1, 'one appended line');
  assert.deepEqual([added[0].run, added[0].retired, added[0].archonStatus], [rows.older.id, true, 'completed']);
  assert.throws(() => retire(rows.older), /already retired/, 'a retirement with archonStatus still refuses a third');
  assert.equal(lines().length, 2);
});

test('an older retirement followed by a later line naming the run is not retired again (DH-2164)', () => {
  const older = { run: rows.older.id, workflow: 'hornbook-selftest', retired: true, reason: 'retired by 0.12.517', by: BY, retiredAt: '2026-11-20T00:00:00.000Z' };
  fs.writeFileSync(journal, `${JSON.stringify(older)}\n${JSON.stringify({ run: rows.older.id, log: path.join(root, 'logs/relaunch.log') })}\n`);
  const before = fs.readFileSync(journal);
  assert.throws(() => retire(rows.older), /run bbbbbbbb-2222-4222-8222-222222222222 is already retired; nothing recorded/);
  assert.deepEqual(fs.readFileSync(journal), before, 'the journal is byte for byte the same');
});

test('two older retirements with nothing after them are completed by one appended line (DH-2164)', () => {
  const older = (at) => ({ run: rows.older.id, workflow: 'hornbook-selftest', retired: true, reason: 'retired by 0.12.517', by: BY, retiredAt: at });
  fs.writeFileSync(journal, `${JSON.stringify(older('2026-11-20T00:00:00.000Z'))}\n${JSON.stringify(older('2026-11-21T00:00:00.000Z'))}\n`);
  retire(rows.older);
  const all = lines();
  assert.equal(all.length, 3, 'one appended line');
  assert.equal(all[2].archonStatus, 'completed');
});

// DH-2168 (issue 239): a task launch, a blocked result, then the same run launched again for the same task.
const launchLine = (id, at) => ({ launch: true, run: id, workflow: 'hornbook-task', token: `t-${at}`, log: path.join(root, 'logs', `${at}.log`),
  task: 'APP-1', deliveryLaunch: { task: 'APP-1', branch: 'hb/task/APP-1' }, at });
const blockedLine = (id) => ({ run: id, workflow: 'hornbook-task', verdict: 'blocked', artifacts: path.join(root, 'artifacts/runs', id), at: '2026-11-16T12:40:04Z' });
const writeJournal = (...rowsOut) => fs.writeFileSync(journal, rowsOut.map((r) => `${JSON.stringify(r)}\n`).join(''));

test('a finished run started again after an earlier result is retired with Archon\'s final status (DH-2168)', () => {
  const id = rows.again.id;
  writeJournal(launchLine(id, '2026-11-16T12:38:50Z'), blockedLine(id), launchLine(id, '2026-11-16T13:54:20Z'));
  const before = fs.readFileSync(journal);
  retire(rows.again);
  const after = fs.readFileSync(journal);
  assert.deepEqual(after.subarray(0, before.length), before, 'the earlier bytes are unchanged');
  const added = after.subarray(before.length).toString().trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(added.length, 1, 'one appended line');
  assert.deepEqual([added[0].run, added[0].retired, added[0].archonStatus], [id, true, 'failed']);
  assert.throws(() => retire(rows.again), /is already retired; nothing recorded/, 'the retirement after the last start still refuses another');
});

test('a run whose last line is a result is still refused (DH-2168)', () => {
  const id = rows.again.id;
  writeJournal(launchLine(id, '2026-11-16T12:38:50Z'), blockedLine(id));
  const before = fs.readFileSync(journal);
  assert.throws(() => retire(rows.again), new RegExp(`run ${id} is already recorded with verdict blocked; nothing recorded`));
  assert.deepEqual(fs.readFileSync(journal), before, 'the journal is byte for byte the same');
});

test('a run whose worktree holds unsaved work is refused, naming the folder and how to save it', () => {
  const [, , dirtyWt] = RUNS.dirty;
  fs.writeFileSync(path.join(dirtyWt, 'notes.md'), 'unsaved\n');
  const [, , aheadWt] = RUNS.ahead;
  fs.writeFileSync(path.join(aheadWt, 'work.txt'), 'committed\n');
  g(aheadWt, 'add', 'work.txt');
  g(aheadWt, 'commit', '-qm', 'run work');
  fs.rmSync(journal, { force: true });
  for (const [row, wt, what] of [[rows.dirty, dirtyWt, /notes\.md/], [rows.ahead, aheadWt, /1 commit.*run-ahead/]]) {
    assert.throws(() => retire(row), (e) => {
      assert.ok(e.message.includes(wt), e.message);
      assert.match(e.message, what);
      assert.match(e.message, /commit them to another branch, push them, or copy them out/);
      assert.match(e.message, /nothing recorded/);
      return true;
    });
    assert.deepEqual(lines(), [], 'no line is written');
  }
});
