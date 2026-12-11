// DH-1461: the Delivery retrospective section of the hb ui Improvements view: the last passed hornbook-retro run, the
// deliveryRetro cadence in words and the progress toward each threshold, read-only and escaped; how to change it is in the
// manual's improvements page (DH-1846).
// Fixtures are plain folders with a settings file, a run journal, a lane record and a proposals file; the ledger read is
// a stub and `now` is fixed, so no process starts and no wall clock is read.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { improvementsView } from '../src/ui-improvements.mjs';

const NOW = Date.parse('2026-12-03T10:00:00.000Z');
const RETRO_AT = '2026-12-01T10:00:00.000Z';

// A project folder: its settings, a journal with a first run, optionally a passed retrospective with its proposals,
// a passed integration and one landed lane after it.
function project(name, { deliveryRetro, retro = true, proposals } = {}) {
  const dir = path.join(TEST_TMP, name);
  const state = path.join(dir, '.hornbook');
  fs.mkdirSync(path.join(state, 'integration', 'lane', 'L1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'hornbook.json'), JSON.stringify(deliveryRetro === undefined ? {} : { deliveryRetro }));
  const artifacts = path.join(dir, 'artifacts', 'runs', 'retro-1');
  const rows = [{ run: 'r0', workflow: 'hornbook-task', verdict: 'passed', at: '2026-11-20T08:00:00.000Z' }];
  if (retro) {
    rows.push({ run: 'retro-1', workflow: 'hornbook-retro', launch: {} });
    rows.push({ run: 'retro-1', workflow: 'hornbook-retro', verdict: 'passed', at: RETRO_AT, artifacts });
    fs.mkdirSync(artifacts, { recursive: true });
    fs.writeFileSync(path.join(artifacts, 'proposals.json'), JSON.stringify(proposals ?? [
      { kind: 'task', title: 'Split the long file', description: 'It draws conflicts.' },
      { kind: 'bug', title: '<script>alert(1)</script> crash', rootCause: 'src/x.mjs:1', reproduction: 'run it', evidence: ['log'], release: '0.1.0' },
      { kind: 'optimisation', option: 'Cache the suite' },
    ]));
  }
  rows.push({ run: 'int-1', workflow: 'hornbook-integrate', verdict: 'passed', at: '2026-12-02T09:00:00.000Z' });
  fs.writeFileSync(path.join(state, 'runs.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  fs.writeFileSync(path.join(state, 'integration', 'lane', 'L1', 'lane.json'), JSON.stringify({ outcome: 'landed', closed: '2026-12-02T12:00:00.000Z' }));
  return { key: 'shop', dir, ledger: 'abc123' };
}

// The ledger reads the view takes: an empty log and task list, and two tasks accepted since the retrospective.
const read = (args) => (args[0] === 'optimise' ? { entries: [] } : args[0] === 'report' ? { done: [{ at: '2026-12-01T12:00:00.000Z' }, { at: '2026-12-02T08:00:00.000Z' }] } : { tasks: [] });

function retroSection(p) {
  const body = improvementsView(p, { read, now: NOW });
  const at = body.indexOf('<h2>Delivery retrospective');
  assert.ok(at >= 0, 'the view has a Delivery retrospective section');
  return body.slice(at, body.indexOf('</section>', at));
}

test('last run: the section shows the passed retrospective\'s time, the cadence in words and the progress toward each threshold', () => {
  const s = retroSection(project('last-run'));
  assert.match(s, /2026-12-01 10:00 UTC/);
  assert.match(s, /every 72 hours, 10 accepted tasks or 10 landed lanes, whichever comes first/);
  assert.match(s, /48 of 72 hours/);
  assert.match(s, /2 of 10 accepted tasks/);
  assert.match(s, /2 of 10 landed lanes/);
  assert.match(s, /2026-12-04 10:00 UTC at the latest/);
  assert.doesNotMatch(s, /due now/i);
});

test('due now: a reached threshold says so, and a threshold set to null is left out of the cadence and the progress', () => {
  const s = retroSection(project('due-now', { deliveryRetro: { everyAccepted: 2, everyLanded: null } }));
  assert.match(s, /every 72 hours or 2 accepted tasks, whichever comes first/);
  assert.match(s, /Due now/);
  assert.match(s, /2 of 2 accepted tasks/);
  assert.doesNotMatch(s, /landed lanes/);
});

// DH-1846: the section no longer carries a Change it row; the manual names the keys and the by-hand command.
const MANUAL = fs.readFileSync(new URL('../docs/guide/manual/improvements.md', import.meta.url), 'utf8');

test('off: an off project says the cadence is off; the manual names the deliveryRetro keys', () => {
  const s = retroSection(project('off', { deliveryRetro: { off: true } }));
  assert.match(s, /<dt>Cadence<\/dt><dd>Off/);
  assert.doesNotMatch(s, /<dt>Change it<\/dt>/);
  for (const key of ['everyHours', 'everyAccepted', 'everyLanded', 'off']) assert.ok(MANUAL.includes(`deliveryRetro.${key}`), `the manual names deliveryRetro.${key}`);
  assert.match(MANUAL, /hornbook\.json/);
  assert.doesNotMatch(s, /of 72 hours/);
});

test('never run: a project with no retrospective says never run; the manual gives the by-hand command', () => {
  const s = retroSection(project('never', { retro: false }));
  assert.match(s, /Never run/);
  assert.ok(MANUAL.includes('hb run hornbook-retro --as <host>:<name>'), 'the manual gives the by-hand command');
  // The period starts at the journal's first run, 2026-11-20 08:00, so the hours threshold is already reached.
  assert.match(s, /Due now/);
});

test('link: the section links the latest retrospective run\'s Workflows page and lists its proposals by kind and title, escaped', () => {
  const s = retroSection(project('link'));
  // DH-1832: the Workflows run page reads the whole journal, so it opens an older retrospective too.
  assert.ok(s.includes('<a href="/p/shop/workflows/run/retro-1" title="retro-1">hornbook-retro</a>'), 'the Workflows run page link, named by its workflow');
  assert.ok(s.includes('<h3>Proposals of the last run</h3>'), 'the proposals heading names no run id');
  assert.match(s, /task<\/span> Split the long file/);
  assert.match(s, /optimisation<\/span> Cache the suite/);
  assert.ok(s.includes('bug</span> &lt;script&gt;alert(1)&lt;/script&gt; crash'), 'the bug title is escaped');
  assert.doesNotMatch(s, /<script>/);
});

test('unreadable: a proposals file that is not a list and a bad setting are each named, never shown as empty', () => {
  const s = retroSection(project('unreadable', { deliveryRetro: { everyHours: 0 }, proposals: { not: 'a list' } }));
  assert.match(s, /deliveryRetro\.everyHours must be a positive integer or null/);
  assert.match(s, /proposals\.json is not a list/);
});

// Every file under a folder with its size and modification time.
const files = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map((f) => {
  const st = fs.statSync(path.join(dir, f));
  return `${f} ${st.size} ${st.mtimeMs}`;
});

test('read-only: rendering writes no file and starts no process in the fixture project', () => {
  const p = project('read-only');
  const before = files(p.dir);
  const started = [];
  const refuse = (name) => (command) => { started.push([name, command]); throw new Error(`no process may start: ${name}`); };
  const spawn = cp.spawn;
  const spawnSync = cp.spawnSync;
  const exec = cp.exec;
  const execSync = cp.execSync;
  const execFile = cp.execFile;
  const execFileSync = cp.execFileSync;
  const fork = cp.fork;
  cp.spawn = refuse('spawn'); cp.spawnSync = refuse('spawnSync'); cp.exec = refuse('exec'); cp.execSync = refuse('execSync');
  cp.execFile = refuse('execFile'); cp.execFileSync = refuse('execFileSync'); cp.fork = refuse('fork');
  syncBuiltinESMExports();
  try { retroSection(p); } finally {
    cp.spawn = spawn; cp.spawnSync = spawnSync; cp.exec = exec; cp.execSync = execSync;
    cp.execFile = execFile; cp.execFileSync = execFileSync; cp.fork = fork;
    syncBuiltinESMExports();
  }
  assert.deepEqual(started, []);
  assert.deepEqual(files(p.dir), before);
});
