// DH-2206: the acceptance packet's criterion commands share one short slot (the top slot a long check leaves free,
// DH-1667) and run as admitted, so they wait only for other short checks, never behind whole suites.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { acquireHeavyCheckSync, lockDirectory, slotName, takenSlots } from '../components/backlog/lib/heavy-checks.mjs';
import { packetResults } from '../src/packet-commands.mjs';

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const criteria = (...files) => files.map((f) => ({ text: `\`node --test ${f}\`: red before, green after.` }));

// A private slot store with the limit 3 and a repository whose head holds `files`; the environment is restored after.
function fixture(t, files = {}, limit = '3') {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'dh-2206-'));
  const previous = process.env;
  process.env = { ...previous, HB_HOME: path.join(root, 'home'), HB_HEAVY_CHECKS: limit, HB_TEST_PROC_ROOT: path.join(root, 'home') };
  delete process.env.HB_HEAVY_ADMITTED;
  delete process.env.HB_HEAVY_CUSTODY;
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, 'test'), { recursive: true });
  for (const [file, body] of Object.entries({ 'test/a.test.mjs': '', 'test/b.test.mjs': '', ...files })) fs.writeFileSync(path.join(project, file), body);
  git(project, 'init', '-q');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'head');
  const held = [];
  t.after(() => {
    for (const h of held) h.releaseSync();
    process.env = previous;
    removeFolder(root);
  });
  return { project, head: git(project, 'rev-parse', 'HEAD'), held, dir: lockDirectory() };
}
// The record in the top slot, or null when it is free.
const topRecord = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, slotName(3)), 'utf8')); } catch { return null; } };

test('criterion commands run under one short slot while long checks hold every other slot, and give it back', (t) => {
  const f = fixture(t, { 'test/probe.test.mjs': '' });
  for (const run of ['one', 'two']) f.held.push(acquireHeavyCheckSync({ project: f.project, run }));
  assert.equal(takenSlots(f.dir), 2);
  const seen = [];
  // Waiting before the first command means queueing for a slot; giving the slot back may wait for its custody to settle.
  const wait = Atomics.wait;
  t.mock.method(Atomics, 'wait', (...args) => { if (!seen.length) throw new Error('the packet waited for a slot'); return wait(...args); });
  const runner = (call) => {
    seen.push({ admitted: call.env.HB_HEAVY_ADMITTED, record: topRecord(f.dir), run: call.run });
    return { exitCode: 0, timedOut: false, output: '' };
  };
  const results = packetResults(f.project, { criteria: criteria('test/a.test.mjs', 'test/b.test.mjs'), integrated: f.head, runner });
  Atomics.wait.mock.restore();
  assert.deepEqual(results.map((r) => r.status), ['pass', 'pass'], JSON.stringify(results));
  const run = `acceptance-${f.head.slice(0, 12)}`;
  assert.match(run, /^acceptance-[0-9a-f]{12}$/);
  for (const s of seen) {
    assert.equal(s.admitted, '1');
    assert.equal(s.run, run);
    assert.equal(s.record?.run, run);
    assert.equal(s.record?.short, true);
  }
  assert.equal(seen.length, 2);
  assert.equal(topRecord(f.dir), null);
  assert.equal(takenSlots(f.dir), 2);
});

test('a command the default runner starts sees the admitted flag while the short slot is held', (t) => {
  const f = fixture(t);
  const dir = lockDirectory();
  const probe = "import { test } from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs';\n"
    + `test('admitted', () => { assert.equal(process.env.HB_HEAVY_ADMITTED, '1'); assert.match(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(dir, slotName(3)))}, 'utf8')).run, /^acceptance-/); });\n`;
  fs.writeFileSync(path.join(f.project, 'test/probe.test.mjs'), probe);
  git(f.project, 'add', '-A');
  git(f.project, 'commit', '-q', '-m', 'probe');
  const head = git(f.project, 'rev-parse', 'HEAD');
  for (const run of ['one', 'two']) f.held.push(acquireHeavyCheckSync({ project: f.project, run }));
  const [result] = packetResults(f.project, { criteria: criteria('test/probe.test.mjs'), integrated: head });
  assert.equal(result.status, 'pass', result.output);
  assert.equal(takenSlots(f.dir), 2);
});

test('the slot is given back after a command throws', (t) => {
  const f = fixture(t);
  const results = packetResults(f.project, { criteria: criteria('test/a.test.mjs'), integrated: f.head, runner: () => { throw new Error('runner broke'); } });
  assert.match(results[0].reason, /runner broke/);
  assert.equal(takenSlots(f.dir), 0);
});

test('with the limit off the commands run as before, without the admitted flag', (t) => {
  const f = fixture(t, {}, '0');
  const seen = [];
  packetResults(f.project, { criteria: criteria('test/a.test.mjs'), integrated: f.head, runner: (call) => { seen.push(call.env.HB_HEAVY_ADMITTED); return { exitCode: 0 }; } });
  assert.deepEqual(seen, [undefined]);
});

test('an already admitted packet takes no second slot and keeps its parent admission', (t) => {
  const f = fixture(t);
  for (const run of ['one', 'two']) f.held.push(acquireHeavyCheckSync({ project: f.project, run }));
  f.held.push(acquireHeavyCheckSync({ project: f.project, run: 'three', short: true }));
  process.env.HB_HEAVY_ADMITTED = '1';
  t.mock.method(Atomics, 'wait', () => { throw new Error('the packet waited for a slot'); });
  const seen = [];
  const results = packetResults(f.project, { criteria: criteria('test/a.test.mjs'), integrated: f.head, runner: (call) => { seen.push(call.env.HB_HEAVY_ADMITTED); return { exitCode: 0 }; } });
  Atomics.wait.mock.restore();
  assert.equal(results[0].status, 'pass', JSON.stringify(results));
  assert.deepEqual(seen, ['1']);
  assert.equal(takenSlots(f.dir), 3);
});
