// DH-2254: an economy pump re-executes when the agent pool caps in hornbook.json change while it runs, keeps its caps
// with one line per problem while the setting cannot be used, and never re-executes for anything else. Each pump runs
// on a temporary project's real hornbook.json with fake io, lock, sleep, reexec and hand-over hooks.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pump } from '../src/pump.mjs';
import { economyOptions } from '../src/pump-economy.mjs';
import { observePump } from '../src/pump-status.mjs';
import { git } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ACTOR = 'claude:coordinator';
const START = { total: 4, roles: { build: 2, refine: 1 } };
const RAISED = { total: 4, roles: { build: 2, refine: 2 } };
const CHANGED = /the agent pool setting changed from/;
const UNUSABLE = /cannot be used/;

// A git project (observePump writes its status under the primary checkout) with hornbook.json holding `pool`.
let n = 0;
function project(pool = START) {
  const dir = path.join(TEST_TMP, `pool-drift-${++n}`);
  assert.ok(git(TEST_TMP, 'init', '-q', dir).ok);
  write(dir, { agentPool: pool });
  return dir;
}
const write = (dir, value, indent = 2) => fs.writeFileSync(path.join(dir, 'hornbook.json'), typeof value === 'string' ? value : JSON.stringify(value, null, indent));
const economyOf = (dir) => economyOptions({ economy: true }, JSON.parse(fs.readFileSync(path.join(dir, 'hornbook.json'), 'utf8')).agentPool);

// A project whose cycles find nothing to start; runs() counts the cycles.
function fakeIo(log) {
  return {
    max: () => 2,
    runs: () => { log.cycles++; return []; },
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    roles: () => ({ coordinator: ACTOR, po: ACTOR, version: 'a'.repeat(64), material: 0 }),
    verifying: () => [],
    claim() { throw new Error('nothing is claimed here'); },
    start: () => ({ noWork: 'nothing' }),
    holds: () => [],
    poolWaiting: () => [],
  };
}

// The options of a finite pump with the default drift reader; edits[i] runs in the sleep after cycle i + 1.
function finite(dir, edits, over = {}) {
  const log = { cycles: 0, lines: [], reexecs: [] };
  let slept = 0;
  const options = {
    io: fakeIo(log), env: {}, cycles: edits.length + 1, lock: async () => async () => {},
    say: (line) => log.lines.push(line),
    sleep: async () => { edits[slept++]?.(dir); },
    reexec: async (args) => { log.reexecs.push(args); },
    ...over,
  };
  return { log, options };
}

test('a raised pool cap re-executes an economy pump', async () => {
  for (const run of [pump, observePump]) {
    const dir = project();
    const { log, options } = finite(dir, [(d) => write(d, { agentPool: RAISED }), () => {}, () => {}], { economy: economyOf(dir) });
    assert.equal(await run(dir, ACTOR, options), undefined);
    assert.equal(log.cycles, 1, run.name);
    assert.equal(log.reexecs.length, 1, run.name);
    assert.deepEqual(log.reexecs[0].economy, START);
    const said = log.lines.filter((l) => CHANGED.test(l));
    assert.deepEqual(said, ['the agent pool setting changed from total 4, build 2, refine 1 to total 4, build 2, refine 2; the pump re-executes on the current hb for the 3 cycles left'], run.name);
  }
});

test('a pool cap changed between the start read and the first drift read is still a change', async () => {
  const dir = project();
  const economy = economyOf(dir);
  write(dir, { agentPool: RAISED });
  const { log, options } = finite(dir, [() => {}, () => {}], { economy });
  await pump(dir, ACTOR, options);
  assert.equal(log.cycles, 1);
  assert.equal(log.reexecs.length, 1);
});

test('a continuous economy pump hands over on a pool change', async () => {
  const { continuousPump } = await import('../src/pump-continuous.mjs');
  const dir = project();
  const economy = economyOf(dir);
  const log = { cycles: 0 };
  let reads = 0;
  // Release and hb stay the same; only the pool caps change, from the second read on.
  const drift = () => ({ release: 'hornbook-0.0.1', fingerprint: 'x', pool: reads++ < 2 ? economy : economyOptions({ economy: true }, RAISED) });
  const lines = [], started = [];
  const start = (cmd, argv) => {
    started.push(argv);
    const child = new EventEmitter();
    Object.assign(child, { pid: 4200, exitCode: null, unref: () => {} });
    setImmediate(() => child.emit('spawn'));
    return child;
  };
  const handoff = {
    readActive: () => ({ release: 'hornbook-0.0.1' }), pending: () => null, own: () => false, me: () => ({ fingerprint: 'x' }),
    probe: async () => ({ pid: 4200 }), readStatus: () => ({ pid: 4200, release: 'hornbook-0.0.1' }),
  };
  // A pump that does not hand over would run forever: its sleep ends it after five cycles.
  const sleep = async () => { if (log.cycles >= 5) throw new Error(`no hand-over after ${log.cycles} cycles`); };
  await continuousPump(dir, ACTOR, { io: fakeIo(log), env: {}, economy, drift, start, handoff, lock: async () => async () => {}, sleep, say: (l) => lines.push(l) });
  assert.equal(started.length, 1, lines.join('\n'));
  assert.deepEqual(started[0].slice(1, 6), ['pump', '--as', ACTOR, '--economy', '--continuous']);
  assert.ok(lines.some((l) => l.startsWith('the agent pool setting changed from total 4, build 2, refine 1 to total 4, build 2, refine 2; the pump re-executes')), lines.join('\n'));
});

test('an unusable pool setting keeps the running caps', async () => {
  const dir = project();
  const edits = [
    (d) => write(d, { agentPool: { total: 0, roles: { build: 2, refine: 1 } } }),
    () => {},
    (d) => write(d, '{ "agentPool": '),
    (d) => write(d, { agentPool: START }),
  ];
  const { log, options } = finite(dir, edits, { economy: economyOf(dir) });
  await pump(dir, ACTOR, options);
  assert.deepEqual(log.reexecs, []);
  assert.equal(log.cycles, 5);
  const said = log.lines.filter((l) => UNUSABLE.test(l));
  assert.equal(said.length, 2, log.lines.join('\n'));
  assert.match(said[0], /^the agent pool setting in hornbook\.json cannot be used \(.*agentPool\.total must be a whole number.*\); the pump keeps total 4, build 2, refine 1$/);
  assert.match(said[1], /^the agent pool setting in hornbook\.json cannot be used \(hornbook\.json is not valid JSON: .*\); the pump keeps total 4, build 2, refine 1$/);
  assert.ok(!log.lines.some((l) => CHANGED.test(l) || /stopped/.test(l)), log.lines.join('\n'));
});

test('no re-execution without a cap change', async () => {
  // (a) The same caps in another key order and indentation.
  const dir = project();
  const reordered = (d) => write(d, '{"agentPool":{"roles":{"refine":1,"build":2},"total":4}}');
  const same = finite(dir, [reordered, (d) => write(d, { agentPool: { roles: { refine: 1, build: 2 }, total: 4 } }, 4)], { economy: economyOf(dir) });
  await pump(dir, ACTOR, same.options);
  assert.deepEqual(same.log.reexecs, []);
  assert.equal(same.log.cycles, 3);

  // (b) A pump without economy whose agentPool caps change.
  const plain = project();
  const other = finite(plain, [(d) => write(d, { agentPool: RAISED }), () => {}], { builds: 1, grooms: 0 });
  await pump(plain, ACTOR, other.options);
  assert.deepEqual(other.log.reexecs, []);
  assert.equal(other.log.cycles, 3);
  assert.ok(!other.log.lines.some((l) => CHANGED.test(l) || UNUSABLE.test(l)));
});
