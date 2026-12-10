// DH-1469: the hb ui reader of a project's runs in progress from Archon's run list (the list `hb report` reads), so the
// page shows them with no console running. The list is injected and the clock is fixed: no Archon, network or timers
// beyond one lowered bound.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { T0, box, runObject, writeJournal } from './ui-workflow-helpers.mjs';
import * as own from '../src/ui-own-runs.mjs';
import { ownRunsReader } from '../src/ui-own-runs.mjs';
import { shell } from '../src/ui-shell.mjs';

const ID = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const cb = { id: 'cb1' };

// A plain folder is its own checkout (no .git); `launched` writes its run journal's launch rows.
function project(launched = []) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'own-runs-'));
  if (launched.length) writeJournal(dir, box('own-runs-journal'), launched.map((run) => ({ run, task: 'DH-1' })));
  return { dir, key: 'shop', name: 'shop' };
}
const at = (dir, id, status, startedAt = 0, extra = {}) => runObject({ id, status, origin: dir, codebase: cb, startedAt, ...extra });

test('the reader keeps the runs in progress of this checkout, paused ones included, newest start first', async () => {
  const p = project([ID(6)]);
  const temp = path.join(TEST_TMP, 'hb-workflow-source-abc');
  const runs = [
    at(p.dir, ID(1), 'running', 0),
    at(p.dir, ID(2), 'queued', 2),
    at(p.dir, ID(3), 'paused', 4),
    at(p.dir, ID(4), 'completed', 6),
    at(p.dir, ID(5), 'failed', 8),
    at(path.join(TEST_TMP, 'another-checkout'), ID(7), 'running', 10),
    at(temp, ID(6), 'pending', 12),
    at(temp, ID(8), 'running', 14),
    at(undefined, ID(9), 'running', 16),
  ];
  const read = ownRunsReader({ list: async () => ({ runs }), now: () => T0 });
  const got = await read(p);
  assert.equal(got.error, undefined);
  assert.deepEqual(got.runs.map((x) => [x.id, x.status]), [[ID(6), 'pending'], [ID(3), 'paused'], [ID(2), 'queued'], [ID(1), 'running']],
    'settled runs, another checkout, an unlaunched temporary source and a run with no origin are left out');
});

test('a list that cannot be read is an error, not a count, and is asked again on the next load', async () => {
  const p = project();
  let calls = 0;
  const answers = [() => { throw new Error('archon exited 1'); }, () => ({ total: 0 }), () => ({ runs: [at(p.dir, ID(1), 'running')] })];
  const read = ownRunsReader({ list: async () => answers[calls++](), now: () => T0 });
  assert.deepEqual(await read(p), { error: 'archon exited 1' });
  assert.deepEqual(await read(p), { error: "Archon's run list is unreadable" });
  assert.deepEqual((await read(p)).runs.map((x) => x.id), [ID(1)]);
  assert.equal(calls, 3, 'a failed read is never reused');
});

test('one read serves 15 seconds; a list slower than the bound is an error now and its late answer serves the next load', async () => {
  const p = project();
  let clock = T0, calls = 0, answer;
  const list = () => { calls++; return new Promise((resolve) => { answer = resolve; }); };
  const read = ownRunsReader({ list, now: () => clock, timeoutMs: 20 });
  const first = await read(p);
  assert.match(first.error, /Archon's run list gave no answer within/);
  answer({ runs: [at(p.dir, ID(1), 'running')] });
  assert.deepEqual((await read(p)).runs.map((x) => x.id), [ID(1)], 'the late answer is kept');
  clock += 14999;
  await read(p);
  assert.equal(calls, 1, 'reused within 15 seconds of its answer');
  clock += 1;
  const fresh = read(p);
  answer({ runs: [] });
  assert.deepEqual(await fresh, { runs: [] });
  assert.equal(calls, 2, 'read again after 15 seconds');
});

test('the counter is a dash whose title names the reason when the list cannot be read', () => {
  const p = { key: 'shop', name: 'shop' };
  const html = shell([p], p, 'overview', '', { views: [], pagePort: 1, running: { error: 'archon exited 1' } });
  assert.match(html, /<span class="counter running unread"><span class="dash" title="Active runs are not counted: Archon&#39;s run list cannot be read \(archon exited 1\)\. The next page load asks again">—<\/span> running<\/span>/);
  assert.match(shell([p], p, 'overview', '', { views: [], pagePort: 1, running: 0 }), /<span class="counter running">0 running<\/span>/);
});

// DH-1579: one unreadable project no longer hides the count of the others; the mark's hover names it and why.
test('the counter counts the projects that answered and its mark names each unread project and why', async () => {
  const a = { ...project(), key: 'alpha', name: 'alpha' }, b = { ...project(), key: 'beta', name: 'beta' };
  const partial = { count: 1, unread: [{ name: 'beta', error: 'archon exited 1' }] };
  const html = shell([a, b], a, 'overview', '', { views: [], pagePort: 1, running: partial });
  assert.match(html, /<span class="counter running"><span class="live-dot" aria-hidden="true"><\/span>1 running <span class="dash" title="Not counted: beta, whose Archon run list cannot be read \(archon exited 1\)\. The next page load asks again">\?<\/span><\/span>/);
  const ownRuns = async (p) => (p === a ? { runs: [at(a.dir, ID(1), 'running')] } : { error: 'archon exited 1' });
  assert.deepEqual(await own.runningCount([a, b], ownRuns), { ...partial, paused: 0 });
  assert.deepEqual(await own.runningCount([a, b], async () => ({ error: 'archon exited 1' })), { error: 'archon exited 1' }, 'all unread keeps the dash');
  assert.deepEqual(await own.runningCount([a, b], async () => ({ runs: [{}] })), { count: 2, paused: 0 });
});

test('a read still in flight a bound after it started answers { error } at once and asks the list no second time', async () => {
  const p = project();
  let clock = T0, calls = 0;
  const read = ownRunsReader({ list: () => { calls++; return new Promise(() => {}); }, now: () => clock, timeoutMs: 20 });
  const first = read(p);
  clock += 20;
  assert.match((await first).error, /no answer within/);
  const order = [];
  const second = read(p).then((value) => { order.push('read'); return value; });
  await new Promise((resolve) => { setImmediate(() => { order.push('immediate'); resolve(); }); });
  assert.deepEqual(order, ['read', 'immediate'], 'the second read does not wait the bound again');
  assert.match((await second).error, /no answer within/);
  assert.equal(calls, 1);
});

// The default list reads in a child hb; these stand-ins take its place and get its one JSON argument.
const standIn = (name, body) => { const file = path.join(TEST_TMP, name); fs.writeFileSync(file, body); return file; };
const ANSWERS = standIn('answers.cjs', `const fs = require('fs'), path = require('path');
const { dir, out } = JSON.parse(process.argv[2]);
fs.appendFileSync(path.join(dir, 'starts'), 'x');
fs.writeFileSync(out, fs.readFileSync(path.join(dir, 'answer.json')));
`);
const HANGS = standIn('hangs.cjs', `const fs = require('fs'), path = require('path');
fs.writeFileSync(path.join(JSON.parse(process.argv[2]).dir, 'pid'), String(process.pid));
setInterval(() => {}, 1000);
`);

test("the default list reads in one child process and returns that child's answer", async () => {
  const p = project();
  fs.writeFileSync(path.join(p.dir, 'answer.json'), JSON.stringify({ listed: { runs: [at(p.dir, ID(1), 'running')] } }));
  const got = await ownRunsReader({ childScript: ANSWERS, timeoutMs: 20000 })(p);
  assert.deepEqual(got.runs?.map((x) => x.id), [ID(1)], JSON.stringify(got));
  assert.equal(fs.readFileSync(path.join(p.dir, 'starts'), 'utf8'), 'x', 'one read starts the child once');
});

test('a child alive past its bound is ended and its read gives an error', async () => {
  const p = project();
  const file = path.join(p.dir, 'pid');
  // The bound starts once the stand-in has recorded its pid, so a slow start on a busy machine cannot end it first.
  const got = await ownRunsReader({ childScript: HANGS, childMs: 50, childReady: file, timeoutMs: 20000 })(p);
  assert.ok(got.error, JSON.stringify(got));
  assert.ok(fs.existsSync(file), 'the stand-in recorded its pid');
  assert.throws(() => process.kill(Number(fs.readFileSync(file, 'utf8')), 0), 'the stand-in is no longer alive');
});
