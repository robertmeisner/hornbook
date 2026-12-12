// hb soak: whether a release has run enough real work since its latest activation. Each case writes a temporary
// project's active.json history, runs.jsonl lines, run records and, through a stand-in task script, the ledger's receipts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { soak, soakLines } from '../src/soak.mjs';
import { readsOnly } from '../src/session.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const T0 = Date.parse('2026-12-01T10:00:00.000Z');
const iso = (minutes) => new Date(T0 + minutes * 60_000).toISOString();
const NOW = new Date(T0 + 3 * 3_600_000);
let n = 0;

// A project whose release `rel-a` was activated at T0; `rel-0` before it. `runs` and `receipts` add evidence.
function fixture(history = [{ release: 'rel-0', action: 'activate', at: iso(-600) }, { release: 'rel-a', action: 'activate', from: 'rel-0', at: iso(0) }]) {
  const project = path.join(TEST_TMP, `p${n++}`);
  const state = path.join(project, '.hornbook');
  fs.mkdirSync(path.join(state, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(state, 'active.json'), JSON.stringify({ release: history.at(-1).release, history }));
  fs.writeFileSync(path.join(state, 'runs.jsonl'), '');
  // The task script stands in for the ledger: `history --json` prints the receipts the test wrote, and `--task <id>` keeps
  // only that id's receipts, as the real script does ('*' holds the ledger-wide receipts, never every task's).
  fs.writeFileSync(path.join(state, 'bin', 'task.mjs'), "import fs from 'node:fs';\nconst i = process.argv.indexOf('--task');\nconst all = JSON.parse(fs.readFileSync(new URL('./receipts.json', import.meta.url), 'utf8'));\nprocess.stdout.write(JSON.stringify({ ledger: 'x', history: i < 0 ? all : all.filter((r) => r.task === process.argv[i + 1]) }));\n");
  const receipts = [];
  const saveReceipts = () => fs.writeFileSync(path.join(state, 'bin', 'receipts.json'), JSON.stringify(receipts));
  saveReceipts();
  return {
    project,
    // One run: its verdict line and, unless `record` is null, its run record.
    run(run, { workflow = 'hornbook-task', verdict = 'passed', release = 'rel-a', minutes = 10, record = {} } = {}) {
      const artifacts = path.join(project, 'artifacts', run);
      fs.mkdirSync(artifacts, { recursive: true });
      if (record) fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, workflow, verdict, ...record }));
      fs.appendFileSync(path.join(state, 'runs.jsonl'), `${JSON.stringify({ run, workflow, verdict, release, artifacts, at: iso(minutes) })}\n`);
    },
    receipt(task, type, minutes) { receipts.push({ task, type, at: iso(minutes), receipt: `receipts/${task}/${type}.json` }); saveReceipts(); },
  };
}
const condition = (r, start) => r.conditions.find((c) => c.name.startsWith(start));

test('groom, build and landing', () => {
  const f = fixture([{ release: 'rel-a', action: 'activate', at: iso(0) }, { release: 'rel-b', action: 'activate', from: 'rel-a', at: iso(60) }]);
  f.run('g-old', { workflow: 'hornbook-groom', minutes: -5 });
  f.run('t-other', { release: 'rel-0' });
  f.receipt('DH-1', 'verify', -1);
  f.receipt('DH-2', 'claim', 5);
  let r = soak(f.project, { release: 'rel-a', now: NOW });
  assert.equal(r.activatedAt, iso(0));
  for (const name of ['a passed hornbook-groom run', 'a passed hornbook-task run', 'a landed task']) assert.equal(condition(r, name).met, false, name);

  // A run of a release activated since counts; a run whose last line is a block does not pass.
  f.run('g-new', { workflow: 'hornbook-groom', release: 'rel-b', minutes: 70 });
  f.run('t-1', { minutes: 20 });
  f.run('t-1', { verdict: 'blocked', minutes: 25, record: { problems: ['implement did not finish'] } });
  r = soak(f.project, { release: 'rel-a', now: NOW });
  assert.equal(condition(r, 'a passed hornbook-groom run').met, true);
  assert.equal(condition(r, 'a passed hornbook-groom run').detail, 'g-new');
  assert.equal(condition(r, 'a passed hornbook-task run').met, false);

  f.run('t-2', { minutes: 30 });
  f.receipt('DH-3', 'direct', 40);
  r = soak(f.project, { release: 'rel-a', now: NOW });
  assert.equal(condition(r, 'a passed hornbook-task run').detail, 't-2');
  assert.equal(condition(r, 'a landed task').met, true);
  assert.equal(condition(r, 'a landed task').detail, 'DH-3');
  // The default is the active release, whose window starts at its own activation.
  assert.equal(soak(f.project, { now: NOW }).release, 'rel-b');
  assert.equal(condition(soak(f.project, { now: NOW }), 'a passed hornbook-task run').met, false);
});

test('run count and time', () => {
  const f = fixture();
  for (const id of ['r1', 'r2', 'r3']) f.run(id);
  f.run('r4', { verdict: 'blocked', record: { problems: ['implement did not finish'] } });
  f.run('r5', { verdict: 'interrupted' });
  f.run('probe', { workflow: 'hornbook-selftest', verdict: 'blocked', record: { gates: { provenance: 'completed', 'required-check': 'failed' }, problems: ['gate required-check is failed'] } });
  const nearly = new Date(T0 + 119 * 60_000);
  let r = soak(f.project, { now: nearly });
  assert.deepEqual([condition(r, '5 finished runs').met, condition(r, '5 finished runs').detail], [false, '4 of 5']);
  assert.equal(condition(r, '2 hours').met, false);
  f.run('r6', { workflow: 'hornbook-groom', verdict: 'blocked', record: { failedChecks: ['test'] } });
  r = soak(f.project, { now: new Date(T0 + 120 * 60_000) });
  assert.equal(condition(r, '5 finished runs').met, true);
  assert.equal(condition(r, '2 hours').met, true);
});

test('blocked runs', () => {
  const f = fixture();
  f.run('harness-1', { verdict: 'blocked', record: { problems: ['gate provenance is failed: stale', 'second'] } });
  f.run('odd-1', { workflow: 'hornbook-groom', verdict: 'blocked', record: { problems: ['something new'] } });
  f.run('gone-1', { verdict: 'blocked', record: null });
  f.run('task-1', { verdict: 'blocked', record: { failedChecks: ['test'] } });
  f.run('provider-1', { verdict: 'blocked', record: { nodeErrors: { implement: 'failed: provider reported overloaded' } } });
  f.run('probe-1', { workflow: 'hornbook-selftest', verdict: 'blocked', record: { gates: { provenance: 'completed', 'verdict-gate': 'failed' }, problems: ['gate verdict-gate is failed'] } });
  let r = soak(f.project, { now: NOW });
  assert.deepEqual(r.blocked.map((b) => [b.workflow, b.run, b.cause, b.problem]), [
    ['hornbook-task', 'harness-1', 'harness', 'gate provenance is failed: stale'],
    ['hornbook-groom', 'odd-1', 'unclassified', 'something new'],
    ['hornbook-task', 'gone-1', 'unreadable', 'its run record cannot be read'],
  ]);
  assert.equal(condition(r, 'no blocked run').met, false);
  const lines = soakLines(r).join('\n');
  assert.match(lines, /hornbook-task harness-1 \(harness\): gate provenance is failed: stale/);
  assert.doesNotMatch(lines, /task-1|provider-1|probe-1/);

  r = soak(f.project, { now: NOW, workFault: ['odd-1', 'harness-1'] });
  assert.equal(condition(r, 'no blocked run').met, false);
  r = soak(f.project, { now: NOW, workFault: ['odd-1', 'harness-1', 'gone-1'] });
  assert.equal(condition(r, 'no blocked run').met, true);
  assert.throws(() => soak(f.project, { now: NOW, workFault: ['harness-1', 'task-1'] }), /--work-fault names task-1,/);
});

test('rollback', () => {
  const later = [
    { release: 'rel-a', action: 'activate', at: iso(0) },
    { release: 'rel-b', action: 'activate', from: 'rel-a', at: iso(30) },
    { release: 'rel-a', action: 'rollback', from: 'rel-b', at: iso(60) },
  ];
  // rel-a's latest activation is itself the rollback; rel-b was rolled back after its activation.
  for (const release of ['rel-a', 'rel-b']) {
    const r = soak(fixture(later).project, { release, now: NOW });
    assert.equal(condition(r, 'no rollback').met, false, release);
    assert.equal(condition(r, 'no rollback').detail, `rel-a at ${iso(60)}`);
  }
  // A rollback before the activation is outside the window.
  const before = [...later, { release: 'rel-c', action: 'activate', from: 'rel-a', at: iso(90) }];
  assert.equal(condition(soak(fixture(before).project, { release: 'rel-c', now: NOW }), 'no rollback').met, true);
});

test('exit codes', () => {
  assert.equal(readsOnly('soak', [], {}), true);
  const f = fixture();
  for (const id of ['g', 't1', 't2', 't3']) f.run(id, { workflow: id === 'g' ? 'hornbook-groom' : 'hornbook-task' });
  f.run('b1', { verdict: 'blocked', record: { problems: ['gate provenance is failed: x'] } });
  f.receipt('DH-1', 'verify', 50);
  const hb = (...args) => spawnSync(process.execPath, [CLI, 'soak', '--project', f.project, ...args], { cwd: f.project, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });

  let res = hb();
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stdout, /not met {2}no blocked run the harness may have caused: 1 listed, 1 not named in --work-fault/);
  assert.match(res.stdout, /has not soaked; not met: no blocked run the harness may have caused\.$/m);
  res = hb('--work-fault', 'b1');
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /rel-a has soaked: all seven conditions are met\./);
  res = hb('--work-fault', 'b1,nope');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /--work-fault names nope,/);
  res = hb('rel-z');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /release rel-z has no activation in \.hornbook\/active\.json/);

  // Each unmet condition is named.
  const empty = soakLines(soak(fixture().project, { now: new Date(T0 + 60_000) })).at(-1);
  assert.equal(empty, 'rel-a has not soaked; not met: a passed hornbook-groom run; a passed hornbook-task run; a landed task; 5 finished runs; 2 hours since the activation.');
});
