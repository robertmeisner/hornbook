// DH-2695: a slot on Windows records no start time of its holder, so the slot of a killed check is taken back half an hour
// after it was taken; DH-3205: also when a later program has the number of the holder, its supervisor or a waiter. The
// cases play Windows in process; no check is started.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as heavy from '../components/backlog/lib/heavy-checks.mjs';
import { DEAD_PID } from './dead-pid.mjs';
import { playWindows } from './later-program.mjs';
import { TEST_TMP } from './temp-root.mjs';

const { acquireHeavyCheckSync, lockDirectory, slotName } = heavy;
const minutesAgo = (n) => new Date(Date.now() - n * 60_000);
const GONE = { pid: DEAD_PID, start: null };
// This process's number: with the default start of nextCheck a later program has it, with BEFORE the recorded one.
const LIVE = { pid: process.pid, start: null };
const BEFORE = minutesAgo(50);

// What the next check gets beside a slot file that is `age` minutes old. A wait that does not end gives up after five reports.
// `stopped`: the run whose check a pump has ended itself just before. `started`: when the program of a live number started.
function nextCheck(record, { age = 31, platform = 'win32', prepare = () => {}, stopped, started = new Date() } = {}) {
  const env = { HB_HOME: fs.mkdtempSync(path.join(TEST_TMP, 'hb-killed-')), HB_HEAVY_CHECKS: '1', HB_TEST_HEAVY_CHECK_STOP_WAIT_MS: '0' };
  const file = path.join(lockDirectory(env), slotName(1));
  const text = JSON.stringify({ version: 1, slot: 1, project: 'p', run: 'old', at: minutesAgo(40).toISOString(), ...GONE, ...record });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, minutesAgo(age), minutesAgo(age));
  const lines = [];
  const log = (line) => {
    lines.push(line);
    if (lines.filter((l) => l.startsWith('still waiting')).length === 5) throw new Error(line);
  };
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const restore = prepare(file);
  const realReader = playWindows(started, { system: () => platform });
  Object.defineProperty(process, 'platform', { ...real, value: platform });
  try {
    if (stopped) heavy.giveBackStopped?.(stopped, env);
    const { slot } = acquireHeavyCheckSync({ env, log, waitLimitMs: 100, pollMs: 20 });
    return { slot, log: lines.join('\n'), kept: fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text };
  } finally {
    Object.defineProperty(process, 'platform', real);
    realReader();
    restore?.();
  }
}

test('the slot of a killed check is taken back half an hour after it was taken', () => {
  for (const supervisor of [undefined, GONE]) {
    const next = nextCheck({ supervisor });
    assert.equal(next.slot, 1, next.log);
    assert.match(next.log, /reclaimed slot 1 from p \(run old\)/);
  }
});

// DH-3205
for (const [name, record, options] of [
  ['its holder', LIVE, {}],
  ['its supervisor', { supervisor: LIVE }, {}],
  ['the supervisor of a check that its pump stopped', { kind: 'lane', supervisor: LIVE }, { age: 1, stopped: 'old' }],
  ['the command of a killed test command', { kind: 'test-command', supervisor: LIVE }, { age: 1 }],
]) {
  test(`a slot is taken back although a later program has the number of ${name}`, () => {
    const next = nextCheck(record, options);
    assert.equal(next.slot, 1, next.log);
  });
}

// A waiter that came half an hour ago, in the line before the next check.
const waiter = (file) => {
  const at = minutesAgo(30).getTime();
  fs.writeFileSync(path.join(path.dirname(file), `wait-${at}-${process.pid}-ab.json`), JSON.stringify({ ...LIVE, project: 'p', run: 'waiting', at, limit: 1 }));
};

test('a waiter whose number a later program has leaves the line, and a live one keeps its turn', () => {
  const next = nextCheck({}, { prepare: (file) => waiter(file) });
  assert.equal(next.slot, 1, next.log);
  assert.throws(() => nextCheck({}, { prepare: (file) => waiter(file), started: BEFORE }), /still waiting .*1 waiter ahead in line/);
});

test('hb names no place a run waits for when a later program has the number of its waiter', () => {
  const env = { HB_HOME: fs.mkdtempSync(path.join(TEST_TMP, 'hb-killed-')) };
  fs.mkdirSync(lockDirectory(env), { recursive: true });
  waiter(path.join(lockDirectory(env), slotName(1)));
  const waits = (started) => { const realReader = playWindows(started); try { return heavy.waitOf('waiting', env) !== null; } finally { realReader(); } };
  assert.equal(waits(BEFORE), true);
  assert.equal(waits(new Date()), false);
});

test('a taking back that was itself killed does not block the slot', () => {
  for (const left of [GONE, LIVE]) {
    const next = nextCheck({}, { prepare: (file) => { fs.writeFileSync(`${file}.reclaim`, JSON.stringify({ ...left, at: minutesAgo(31).toISOString() })); } });
    assert.equal(next.slot, 1, next.log);
  }
});

test('a slot that another waiter takes back between two looks is looked at again', () => {
  const { statSync } = fs;
  const next = nextCheck({}, { prepare: (file) => {
    fs.statSync = (name, ...args) => {
      if (name === file) fs.rmSync(file, { force: true });
      return statSync(name, ...args);
    };
    return () => { fs.statSync = statSync; };
  } });
  assert.equal(next.slot, 1, next.log);
  assert.doesNotMatch(next.log, /reclaimed|cannot use/);
});

// DH-2867: a leftover of a killed test command is one test too many at most, so its place does not wait half an hour.
test('the place of a killed test command whose command has ended too is taken back at once', () => {
  const next = nextCheck({ kind: 'test-command', supervisor: GONE }, { age: 0 });
  assert.equal(next.slot, 1, next.log);
  assert.match(next.log, /reclaimed slot 1 from p \(run old\)/);
});

// DH-2999: the pump has ended every process of its own check, so that place waits for nobody.
test('the place of a check that its pump stopped is given back at once', () => {
  for (const supervisor of [undefined, GONE]) {
    const next = nextCheck({ kind: 'lane', supervisor }, { age: 0, stopped: 'old' });
    assert.equal(next.slot, 1, next.log);
  }
});

for (const [name, record, options] of [
  ['belongs to a check that its pump stopped and whose supervisor still runs', { kind: 'lane', supervisor: LIVE }, { age: 0, stopped: 'old', started: BEFORE }],
  ['belongs to another killed check than the one a pump stopped', { kind: 'lane', supervisor: GONE }, { age: 0, stopped: 'another' }],
  ['belongs to a killed test command that recorded no command', { kind: 'test-command' }, { age: 5 }],
  ['belongs to a killed test command whose command still runs', { kind: 'test-command', supervisor: LIVE }, { started: BEFORE }],
  ['belongs to a killed build check that ended five minutes ago', { kind: 'build', supervisor: GONE }, { age: 5 }],
  ['was taken five minutes ago', {}, { age: 5 }],
  ['has a supervisor that runs', { supervisor: LIVE }, { started: BEFORE }],
  ['is read on another system than Windows', {}, { platform: 'linux' }],
]) {
  test(`a slot that ${name} is kept`, () => {
    const next = nextCheck(record, options);
    assert.equal(next.slot, null);
    assert.match(next.log, /unverifiable: no start time to distinguish PID reuse.*running without a slot/);
    assert.ok(next.kept, 'the slot file stays as it was');
  });
}
