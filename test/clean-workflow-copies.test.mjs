// DH-2320: hb clean lists the workflow copies Archon keeps for finished runs that can no longer be continued, with their
// bytes, and removes them on --yes; copies a run may still need, another project's copies and the shared store stay.
// DH-3140: so does the message folder a run's recorded message names, when its supervisor could not remove it.
import { test } from 'node:test';
import { esc } from './clean-paths.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, makeProject } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { setEnv } from './archon-homes-fixture.mjs';
import { prepareMessage } from '../src/run-preflight.mjs';
import { cleanPlan, cleanRemove, formatClean, retireRun } from '../src/clean.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const EXE = path.basename(process.execPath);
const HOME = path.join(TEST_TMP, 'home');
const ACTIVE = '0.18.0';
const OLD = '0.17.2';
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

// Stand-in Archon for the two versioned homes only; the legacy base (engine 0.14.0) has no engine program here. `workflow
// runs` prints the runs.json of the ARCHON_HOME it runs under, and fails when that home holds `runs-fail`.
for (const v of [ACTIVE, OLD]) placeStandIn(path.join(HOME, '.dev-harness/tools/archon', v, EXE));
const SHIM = path.join(TEST_TMP, 'archon-shim.cjs');
fs.writeFileSync(SHIM, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const home = process.env.ARCHON_HOME;
  const [cmd, sub] = [path.basename(process.argv[1] ?? ''), process.argv[2]];
  if (cmd === 'workflow' && sub === 'runs') {
    if (fs.existsSync(path.join(home, 'runs-fail'))) { process.stderr.write('listing failed\\n'); process.exit(1); }
    const f = path.join(home, 'runs.json');
    process.stdout.write(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '{"runs":[],"total":0}');
  } else process.stdout.write('{"runs":[]}');
  process.exit(0);
}\n`);

let n = 0;
// A project on the active engine, an Archon base under the test folder (the legacy home) and two versioned homes.
function fixture(t) {
  n += 1;
  const base = path.join(TEST_TMP, `base [1]+-${n}`);
  const home = (v) => (v ? path.join(base, 'hornbook-engines', v) : base);
  for (const v of [ACTIVE, OLD]) fs.mkdirSync(home(v), { recursive: true });
  setEnv(t, 'ARCHON_HOME', base);
  setEnv(t, 'HB_HOME', HOME);
  setEnv(t, 'NODE_OPTIONS', `--require="${SHIM.replaceAll('\\', '/')}"`);
  delete process.env.HB_READONLY;
  const { project } = makeProject();
  fs.mkdirSync(path.join(project, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  fs.writeFileSync(path.join(project, '.harness/releases/test/release.json'), JSON.stringify({ id: 'test', tools: { archon: { version: ACTIVE, bin: { [`${process.platform}-${process.arch}`]: EXE } } } }));
  const journal = [];
  const listed = new Map();
  const f = {
    project, home,
    gone: path.join(base, 'no-such-worktree'),
    // A run of this project: its runs.jsonl line (a verdict, or a launch line when verdict is null) and its Archon row.
    run(k, { verdict = 'passed', v = ACTIVE, status = 'completed', working_path, ...row } = {}) {
      journal.push(verdict ? { run: id(k), verdict, at: '2026-12-11T10:00:00Z' } : { run: id(k), workflow: 'hornbook-task', launched: '2026-12-11T10:00:00Z' });
      fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), journal.map((l) => JSON.stringify(l) + '\n').join(''));
      if (status) f.list(v, { id: id(k), workflow_name: 'hornbook-task', status, ...(working_path ? { working_path } : {}), ...row });
    },
    list(v, row) {
      const rows = [...(listed.get(v) ?? []).filter((r) => r.id !== row.id), row];
      listed.set(v, rows);
      fs.writeFileSync(path.join(home(v), 'runs.json'), JSON.stringify({ runs: rows, total: rows.length }));
    },
    // A full workflow copy (3000 bytes), or with link a 0.18.0-style link into the home's shared store.
    copy(k, v, { link = false, runId = id(k) } = {}) {
      const ws = path.join(home(v), 'workspaces/o/r/workflow-source');
      const dir = path.join(ws, 'runs', runId);
      fs.mkdirSync(path.dirname(dir), { recursive: true });
      if (link) {
        fs.mkdirSync(path.join(ws, 'store', `h${k}`), { recursive: true });
        fs.writeFileSync(path.join(ws, 'store', `h${k}`, 'workflow.yaml'), 'x'.repeat(3000));
        fs.symlinkSync(path.join('..', 'store', `h${k}`), dir, 'dir');
      } else {
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'workflow.yaml'), 'x'.repeat(3000));
      }
      return dir;
    },
  };
  return f;
}
const present = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const copies = (r) => r.filter((i) => i.kind === 'workflow-copy');

test('AC1: a passed run\'s copy and a blocked run\'s copy whose worktree is gone are listed with their bytes and go on --yes', (t) => {
  const f = fixture(t);
  f.run(1, { v: OLD });
  f.run(2, { verdict: 'blocked', status: 'failed', working_path: f.gone });
  const passed = f.copy(1, OLD);
  const blocked = f.copy(2, ACTIVE);
  const plan = cleanPlan(f.project);
  assert.deepEqual(copies(plan.remove).map((i) => [i.path, i.run]), [[passed, id(1)], [blocked, id(2)]]);
  for (const i of copies(plan.remove)) assert.ok(i.bytes >= 3000, `${i.path}: ${i.bytes}`);
  const text = formatClean(plan);
  assert.match(text, new RegExp(`^remove workflow-copy ${esc(passed)}: run ${esc(id(1))} passed; [\\d.]+ MB$`, 'm'), text);
  assert.match(text, new RegExp(`^remove workflow-copy ${esc(blocked)}: run ${esc(id(2))} is blocked and its worktree is gone; [\\d.]+ MB$`, 'm'), text);
  assert.match(text, /^total: .*, 2 workflow copies \([\d.]+ MB\); keep \d+ items$/m, text);
  const r = cleanRemove(f.project);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(copies(r.removed).map((i) => i.path), [passed, blocked]);
  assert.ok(!present(passed) && !present(blocked));
});

test('AC2: copies a run may still need are kept with their own reason and stay after --yes', (t) => {
  const f = fixture(t);
  const wt = path.join(f.home(OLD), 'workspaces/o/r/worktrees/task-3');
  fs.mkdirSync(wt, { recursive: true });
  f.run(1, { verdict: null, v: OLD, status: 'running' });
  f.run(2, { verdict: 'interrupted', status: 'paused', working_path: f.gone });
  f.run(3, { verdict: 'blocked', v: OLD, status: 'failed', working_path: wt });
  f.run(4, { verdict: 'blocked', status: null });
  f.run(5, { verdict: 'passed', status: 'failed', metadata: { stop_reason: { reason: 'outcome_unknown' } } });
  const kept = [f.copy(1, OLD), f.copy(2, ACTIVE), f.copy(3, OLD), f.copy(4), f.copy(5, ACTIVE)];
  const reasons = [
    `hb has not recorded a verdict for run ${id(1)}`,
    `Archon lists run ${id(2)} as paused`,
    `run ${id(3)} is failed and its worktree ${wt} exists, so hb run --resume may still continue it`,
    `its engine home ${f.home()} has no engine program (Archon 0.14.0) here, so hb cannot list that home's runs`,
    `run ${id(5)} has an unresolved operator stop; inspect it with hb run --check ${id(5)}`,
  ];
  const plan = cleanPlan(f.project);
  assert.deepEqual(copies(plan.remove), []);
  assert.deepEqual(new Map(copies(plan.keep).map((i) => [i.path, i.reason])), new Map(kept.map((p, i) => [p, reasons[i]])));
  const r = cleanRemove(f.project);
  assert.deepEqual(copies([...r.removed, ...r.failed]), []);
  for (const p of kept) assert.ok(present(p), p);
});

test('AC3: a passed run\'s link into the store goes as the link; the store file and another project\'s copy stay', (t) => {
  const f = fixture(t);
  f.run(1);
  const link = f.copy(1, ACTIVE, { link: true });
  const store = path.join(f.home(ACTIVE), 'workspaces/o/r/workflow-source/store/h1/workflow.yaml');
  const other = f.copy(2, ACTIVE, { runId: id(99) });
  const r = cleanRemove(f.project);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(copies(r.removed).map((i) => i.path), [link]);
  assert.ok(!present(link));
  assert.equal(fs.readFileSync(store, 'utf8'), 'x'.repeat(3000));
  assert.equal(fs.readFileSync(path.join(other, 'workflow.yaml'), 'utf8'), 'x'.repeat(3000));
  assert.ok(!copies([...r.remove, ...r.keep]).some((i) => i.path === other), 'another project\'s copy is never listed');
});

test('AC4: a run Archon lists as running before removal keeps its copy and is reported failed', (t) => {
  const f = fixture(t);
  f.run(1, { verdict: 'blocked', status: 'failed', working_path: f.gone });
  const blocked = f.copy(1, ACTIVE);
  const r = cleanRemove(f.project, {
    beforeRemove: ({ remove }) => {
      assert.deepEqual(copies(remove).map((i) => i.path), [blocked]);
      f.list(ACTIVE, { id: id(1), workflow_name: 'hornbook-task', status: 'running', working_path: f.gone });
    },
  });
  assert.deepEqual(copies(r.removed), []);
  assert.deepEqual(r.failed.map((i) => [i.path, i.reason]), [[blocked, `Archon lists run ${id(1)} as running since the listing`]]);
  assert.ok(present(blocked));
});

test('AC4: a run\'s retirement after its check leaves every workflow copy, its own included', (t) => {
  const f = fixture(t);
  f.run(1, { verdict: 'blocked', status: 'failed', working_path: f.gone });
  const blocked = f.copy(1, ACTIVE);
  const wt = path.join(f.home(ACTIVE), 'workspaces/o/r/worktrees/task-2');
  git(f.project, 'worktree', 'add', '-q', '-b', 'hb/hornbook-task-2', wt, 'main');
  const real = fs.realpathSync(wt);
  f.run(2, { working_path: real });
  const own = f.copy(2, ACTIVE);
  const lines = retireRun(f.project, id(2), real);
  assert.ok(lines.includes(`retired worktree ${real}`), lines.join('\n'));
  assert.ok(!lines.some((l) => l.includes('workflow-copy')), lines.join('\n'));
  assert.ok(present(blocked) && present(own));
});

test('AC5: a failed run listing stops hb clean --yes before it plans, and no copy goes', (t) => {
  const f = fixture(t);
  f.run(1, { v: OLD });
  const passed = f.copy(1, OLD);
  fs.writeFileSync(path.join(f.home(ACTIVE), 'runs-fail'), '');
  assert.throws(() => cleanRemove(f.project), /^Error: Archon did not return every run of this project from its known homes$/);
  assert.ok(present(passed));
});

const folders = (r) => r.filter((i) => i.kind === 'message-folder');

test('DH-3140: the message folder a run left behind is listed once the run is over and its result is recorded, and goes on --yes', (t) => {
  const f = fixture(t);
  const [passed, failed, open] = [1, 2, 3].map((k) => prepareMessage(`Backlog task DH-${k} (task-1)\nthe whole assignment\n`));
  f.run(1, { v: OLD, user_message: passed.text });
  f.run(2, { verdict: 'blocked', status: 'failed', working_path: f.project, user_message: failed.text });
  f.run(3, { verdict: 'interrupted', status: 'running', user_message: open.text });
  const plan = cleanPlan(f.project);
  assert.deepEqual(new Map(folders(plan.remove).map((i) => [i.path, i.run])), new Map([[passed.dir, id(1)], [failed.dir, id(2)]]));
  const text = formatClean(plan);
  assert.match(text, new RegExp(`^remove message-folder ${esc(passed.dir)}: run ${esc(id(1))} ended`, 'm'), text);
  assert.match(text, /^total: .*, 2 message folders\b.*; keep \d+ items$/m, text);
  // The first run is listed as open again between the listing and its removal.
  const r = cleanRemove(f.project, { beforeRemove: () => f.list(OLD, { id: id(1), workflow_name: 'hornbook-task', status: 'running', user_message: passed.text }) });
  assert.deepEqual(folders(r.removed).map((i) => i.path), [failed.dir]);
  assert.deepEqual(r.failed.map((i) => [i.path, i.reason]), [[passed.dir, `Archon lists run ${id(1)} as running since the listing`]]);
  assert.deepEqual([passed, failed, open].map((m) => present(m.dir)), [true, false, true]);
});

test('DH-3140: a message folder that a run still needs, or that is not hb\'s own any more, stays after --yes with its reason', (t) => {
  const f = fixture(t);
  const rows = [
    ['running', { status: 'running' }, /^Archon lists run \S+ as running$/],
    ['paused', { verdict: 'interrupted', status: 'paused' }, /^Archon lists run \S+ as paused$/],
    ['no recorded result', { verdict: null }, /^hb has not recorded a verdict for run /],
    ['operator stop', { status: 'failed', metadata: { stop_reason: { reason: 'outcome_unknown' } } }, /has an unresolved operator stop/],
    ['link', {}, /is a link/, (m) => { fs.renameSync(m.dir, `${m.dir}-real`); fs.symlinkSync(`${m.dir}-real`, m.dir, 'junction'); }],
    ['another file', {}, /holds more than message\.md/, (m) => fs.writeFileSync(path.join(m.dir, 'notes.txt'), 'mine')],
    ['another digest', {}, /message\.md .*digest/, (m) => fs.appendFileSync(m.file, 'changed')],
    ['another name', {}, /not a message folder of hb/, (m) => {
      const dir = path.join(path.dirname(m.dir), `my-notes-${path.basename(m.dir)}`);
      fs.renameSync(m.dir, dir);
      return { ...m, dir, text: m.text.replace(/ at .+$/, ` at ${path.join(dir, 'message.md').replaceAll('\\', '/')}`) };
    }],
  ].map(([name, run, reason, change], i) => {
    let m = prepareMessage(`Backlog task DH-${i} (task-1)\n${name}\n`);
    m = change?.(m) ?? m;
    f.run(i + 1, { ...run, user_message: m.text });
    return { name, reason, dir: m.dir };
  });
  const plan = cleanPlan(f.project);
  assert.deepEqual(folders(plan.remove), []);
  const kept = new Map(folders(plan.keep).map((i) => [i.path, i.reason]));
  for (const { name, dir, reason } of rows) assert.match(kept.get(dir) ?? 'not listed', reason, name);
  const r = cleanRemove(f.project);
  assert.deepEqual(folders([...r.removed, ...r.failed]), []);
  for (const { name, dir } of rows) assert.ok(present(path.join(dir, 'message.md')), name);
});
