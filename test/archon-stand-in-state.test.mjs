import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { TEST_TMP } from './temp-root.mjs';
import { clearStandInFlags, publishStandInState, resetStandInDirectory } from './archon-stand-in.mjs';

test('a reader sees the previous complete snapshot during publication and the new snapshot afterward', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  const file = path.join(dir, 'state.json');
  const old = { runs: [{ id: 'old', status: 'running' }] };
  const next = { runs: [{ id: 'new', status: 'completed' }] };
  fs.writeFileSync(file, JSON.stringify(old));
  let observed;
  const controlledFs = { ...fs, writeFileSync(target, data) {
    const fd = typeof target === 'number' ? target : fs.openSync(target, 'w');
    try {
      const middle = Math.floor(data.length / 2);
      fs.writeSync(fd, data.slice(0, middle));
      observed = fs.readFileSync(file, 'utf8');
      fs.writeSync(fd, data.slice(middle));
    } finally { if (typeof target !== 'number') fs.closeSync(fd); }
  } };
  publishStandInState(controlledFs, dir, next);
  assert.deepEqual(JSON.parse(observed), old);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), next);
});

test('creation, failed publication and flag cleanup preserve complete files and other writers', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  const file = path.join(dir, 'state.json');
  const original = { runs: [] };
  publishStandInState(fs, dir, original);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  fs.writeFileSync(path.join(dir, 'a.flag'), '');
  fs.writeFileSync(path.join(dir, 'argv.jsonl'), 'keep');
  let temp;
  const failingFs = { ...fs, renameSync(from, to) {
    temp = from;
    assert.equal(path.dirname(from), dir);
    assert.equal(to, file);
    assert.ok(fs.existsSync(from));
    clearStandInFlags(fs, dir);
    assert.ok(fs.existsSync(from), 'flag cleanup does not remove an active writer');
    throw new Error('injected before publication');
  } };
  assert.throws(() => publishStandInState(failingFs, dir, { runs: [1] }), /injected before publication/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), original);
  assert.equal(fs.existsSync(temp), false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['argv.jsonl', 'state.json']);
});

test('overlapping writers own distinct temporary files and one failure cannot remove the other', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  const old = { runs: ['old'] };
  const other = { runs: ['other'] };
  publishStandInState(fs, dir, old);
  let outerTemp;
  let innerTemp;
  const outerFs = { ...fs, renameSync(from) {
    outerTemp = from;
    const innerFs = { ...fs, renameSync(inner, to) {
      innerTemp = inner;
      assert.notEqual(inner, outerTemp);
      assert.ok(fs.existsSync(outerTemp));
      fs.renameSync(inner, to);
    } };
    publishStandInState(innerFs, dir, other);
    assert.ok(fs.existsSync(outerTemp));
    throw new Error('outer publication failed');
  } };
  assert.throws(() => publishStandInState(outerFs, dir, { runs: ['outer'] }), /outer publication failed/);
  assert.equal(fs.existsSync(outerTemp), false);
  assert.equal(fs.existsSync(innerTemp), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), other);
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('reset leaves an in-progress writer owned temporary file alone', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ runs: [] }));
  fs.writeFileSync(path.join(dir, 'a.flag'), '');
  let temp;
  const resetFs = { ...fs, renameSync(from, to) {
    temp = from;
    resetStandInDirectory(fs, dir);
    assert.ok(fs.existsSync(from));
    assert.equal(fs.existsSync(path.join(dir, 'a.flag')), false);
    fs.renameSync(from, to);
  } };
  publishStandInState(resetFs, dir, { runs: ['new'] });
  assert.equal(fs.existsSync(temp), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), { runs: ['new'] });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

// A file system whose rename is refused with this code the first `times` times, as Windows does while a file is open.
function refusing(code, times) {
  const refused = { ...fs, renames: 0, renameSync(from, to) {
    refused.renames += 1;
    if (refused.renames > times) return fs.renameSync(from, to);
    throw Object.assign(new Error(`${code}: operation not permitted, rename`), { code });
  } };
  return refused;
}

test('a state file in use for a moment is replaced on a later try', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
    publishStandInState(fs, dir, { runs: ['old'] });
    const busy = refusing(code, 3);
    publishStandInState(busy, dir, { runs: ['new'] });
    assert.equal(busy.renames, 4);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), { runs: ['new'] });
    assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  }
});

test('a rename refused for another reason fails at the first try', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  publishStandInState(fs, dir, { runs: ['old'] });
  const full = refusing('ENOSPC', Infinity);
  assert.throws(() => publishStandInState(full, dir, { runs: ['new'] }), { code: 'ENOSPC' });
  assert.equal(full.renames, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), { runs: ['old'] });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});

test('a state file that stays in use fails with the refusal within 10 seconds', (t) => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'state-'));
  publishStandInState(fs, dir, { runs: ['old'] });
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  t.mock.method(Atomics, 'wait', (_cell, _index, _value, ms) => { clock += ms; return 'timed-out'; });
  assert.throws(() => publishStandInState(refusing('EPERM', Infinity), dir, { runs: ['new'] }), { code: 'EPERM' });
  assert.ok(clock > 5_000 && clock <= 10_000, `gave up after ${clock} ms`);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')), { runs: ['old'] });
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
});
