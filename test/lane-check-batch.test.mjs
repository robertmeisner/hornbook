import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { ledgerTip, startedOnly, task, writeJsonFile } from './backlog-helpers.mjs';
import { COORD, fixture } from './lane-fixture.mjs';
import { pathToFileURL } from 'node:url';
import { fixture as installed, hb, useArchon } from './integrate-helpers.mjs';
import { laneCheck, laneCheckRequest, lanePrep } from '../src/lane.mjs';

process.env.HB_HEAVY_CHECKS = '0';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const batch = ranges => ['integration-check', '--batch', JSON.stringify(ranges), '--json'];
const single = ({ id, base, head }) => ['integration-check', id, '--base', base, '--head', head, '--json'];

function prepare(count, p = fixture(), tasks = ['DH-1', 'DH-2']) {
  const ids = task(p.project, ['new', '--batch', writeJsonFile(p.root, 'tasks.json',
    Array.from({ length: count }, (_, i) => ({ title: 'Contained example ' + i }))), '--json'], { as: COORD }).ids;
  const prep = lanePrep(p.project, tasks);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const state = path.join(p.project, '.harness/integration/lane/current.json');
  const lane = read(state);
  // Synthetic contained ranges without VERIFY must warn and still let the suite run.
  lane.contained = ids.map(task => ({ task, base: lane.base, merge: lane.base }));
  fs.writeFileSync(state, JSON.stringify(lane));
  const ranges = [...lane.steps, ...lane.contained].map(({ task: id, base, merge: head }) => ({ id, base, head }));
  return { ...p, state, ranges, script: path.join(p.project, '.harness/bin/task.mjs') };
}

test('17 tasks start one detached range reader with one fresh ledger load', async t => {
  const p = prepare(16, installed({ hostCheck: 'node -e "process.exit(0)"' }), ['DH-1']);
  useArchon(p);
  const log = path.join(p.root, 'git.log'), loads = path.join(p.root, 'loads');
  const trace = path.join(p.root, 'trace.mjs');
  fs.writeFileSync(trace, `
    import { registerHooks } from 'node:module';
    registerHooks({
      load(url, context, next) {
        const module = next(url, context);
        if (url.endsWith('/task.mjs')) module.source = String(module.source).replace('export function load(opts) {',
          '$& if (call.cmd === "integration-check") fs.appendFileSync(process.env.LOADS, process.pid + "," );');
        return module;
      }
    });
  `);
  const start = performance.now();
  const r = hb(p, ['lane', 'check', '--detach', '--json'], {
    NODE_OPTIONS: process.env.NODE_OPTIONS + ' --import ' + new URL('./count-git.mjs', import.meta.url).href + ' --import ' + pathToFileURL(trace).href, HB_TEST_GIT_LOG: log, LOADS: loads,
  });
  const startup = Math.round(performance.now() - start);
  assert.equal(r.status, 0, JSON.stringify(r));
  const ack = JSON.parse(r.stdout);
  const lock = path.join(p.project, '.harness/integration/locks/lane.lock');
  await new Promise((resolve, reject) => {
    const watcher = fs.watch(path.dirname(lock), check);
    const recheck = setInterval(check, 250); // Watches can miss a change.
    const timer = setTimeout(() => { watcher.close(); clearInterval(recheck); reject(new Error('worker still holds lane lock')); }, 60000);
    function check() {
      if (!fs.existsSync(lock)) { watcher.close(); clearInterval(recheck); clearTimeout(timer); resolve(); }
    }
    check();
  });
  const { result } = read(p.state);
  const readers = fs.readFileSync(loads, 'utf8').split(',').filter(Boolean).map(Number);
  const fetches = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
    .filter(({ pid, args }) => readers.includes(pid) && args[0] === 'fetch' && args.some(a => a.includes('refs/heads/hb/')));
  const counts = { processes: new Set(readers).size, loads: readers.length, fetches: fetches.length };
  t.diagnostic(JSON.stringify({ ack, startup, counts, timing: result?.timing }));
  assert.equal(ack.started, true);
  assert.equal(ack.head, p.ranges[0].head);
  assert.equal(result.head, ack.head);
  assert.ok(result.records.every(c => c.exitCode === 0));
  assert.equal(result.lines.filter(l => l.includes('cannot land yet')).length, 16);
  assert.deepEqual(counts, { processes: 1, loads: 1, fetches: 1 });
});

test('one and mixed ranges match singles and malformed requests fail as a whole', () => {
  const { project, ranges } = prepare(1);
  const singles = ranges.map(range => ({ ...range, ...task(project, single(range)) }));
  assert.deepEqual(singles.map(r => r.ok), [true, true, false]);
  for (const n of [1, ranges.length]) {
    assert.deepEqual(task(project, batch(ranges.slice(0, n))), { ledger: singles[0].ledger, results: singles.slice(0, n) });
  }
  for (const bad of [[], null, [null], Array(129).fill(ranges[0]), [{ ...ranges[0], id: 'x'.repeat(20480) }], ...[{ id: '' }, { head: 'short' }, { base: [ranges[0].base] },
    { id: 'DH-9999' }].map(change => [ranges[0], { ...ranges[1], ...change }])]) {
    assert.match(task(project, batch(bad), { fail: true }), /batch|no task DH-9999/);
  }
});

test('legacy scripts receive ordered singles, invalid batch replies refuse even reuse without fallback', () => {
  const { project, remote, script, ranges } = prepare(1);
  startedOnly(project); // the replies of the program are replaced where it is started
  const source = fs.readFileSync(script, 'utf8');
  const results = ranges.map(range => ({ ...range, ...task(project, single(range)) }));
  const proof = { ledger: results[0].ledger, results };
  const original = cp.spawnSync;
  const calls = [];
  let reply, observed;
  cp.spawnSync = function spawnSync(cmd, args, opts) {
    if (cmd !== process.execPath || args[0] !== script) return original.call(this, cmd, args, opts);
    calls.push(args.slice(1));
    if (reply) return reply;
    const result = original.call(this, cmd, args, opts);
    if (args.includes('--batch') && result.status === 0) observed = JSON.parse(result.stdout).ledger;
    return result;
  };
  syncBuiltinESMExports();
  try {
    fs.writeFileSync(script, source.replaceAll('integration-check --batch', 'legacy'));
    const checked = laneCheck(project);
    assert.ok(checked.ok, checked.lines.join('\n'));
    assert.ok(checked.lines.includes('DH-3 cannot land yet: DH-3 has not passed VERIFY'));
    assert.deepEqual(calls.splice(0), ranges.map(single));
    fs.writeFileSync(script, source);
    for (const bad of [null, {}, { ...proof, ledger: null }, { ...proof, results: results.slice(1) }, { ...proof, results: results.toReversed() },
      ...[{ ledger: 'f'.repeat(40) }, { id: 'DH-4' }, { base: ranges[1].base }, { head: ranges[1].head },
        { problems: null }, { ok: false }, { ok: 1 }].map(change => ({ ...proof, results: [{ ...results[0], ...change }, ...results.slice(1)] }))]) {
      reply = bad ? { status: 0, stdout: JSON.stringify(bad) } : { status: 1, stderr: 'reader failed' };
      assert.throws(() => laneCheck(project, { ...laneCheckRequest(project), started: () => assert.fail('acknowledged') }),
        bad ? /invalid integration-check batch/ : /reader failed/);
      assert.deepEqual(calls.splice(0), [batch(ranges)]);
    }
    reply = undefined;
    task(project, ['lesson', 'another ledger revision'], { as: COORD });
    assert.equal(laneCheck(project).reused, true);
    assert.deepEqual(calls, [batch(ranges)]);
    assert.notEqual(observed, proof.ledger);
    assert.equal(observed, ledgerTip(remote));
  } finally {
    cp.spawnSync = original;
    syncBuiltinESMExports();
  }
});
