// DH-2793: Windows refuses to replace a file that another program has open. A record is then replaced again for up to ten
// seconds, and a lasting refusal names the file. The refusals are injected, so the cases run on every platform.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { bindLaunch } from '../src/integrate.mjs';
import { statePath } from '../src/names.mjs';
import { writeJsonAtomic } from '../src/util.mjs';

const TEXT = { EPERM: 'operation not permitted', EACCES: 'permission denied', EBUSY: 'resource busy or locked', ENOSPC: 'no space left on device' };
// Refuses the first renames with the given codes, or every rename with one code, and returns the mock that counts them.
function refuse(t, codes) {
  const rename = fs.renameSync;
  let n = 0;
  return t.mock.method(fs, 'renameSync', (from, to) => {
    const code = typeof codes === 'string' ? codes : codes[n++];
    if (code) throw Object.assign(new Error(`${code}: ${TEXT[code]}, rename '${from}' -> '${to}'`), { code });
    return rename(from, to);
  }).mock;
}
// A clock that moves only when the code waits.
const clock = () => { let at = 0; return { now: () => at, sleep: (ms) => { at += ms; } }; };
const folder = () => fs.mkdtempSync(path.join(TEST_TMP, 'record-'));

test('a landing binds its journal although the first two renames are refused', (t) => {
  const project = folder();
  const dir = statePath(project, 'integration');
  fs.mkdirSync(dir, { recursive: true });
  const j = { v: 1, launch: 'launch-1', task: 'DH-1', phase: 'launching' };
  fs.writeFileSync(path.join(dir, 'launch-1.json'), JSON.stringify(j));
  refuse(t, ['EPERM', 'EPERM']);
  const file = bindLaunch(project, j, 'run-1');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { ...j, run: 'run-1', phase: 'running' });
  assert.deepEqual(fs.readdirSync(dir), ['run-1.json']);
});

test('a record is replaced after three refusals', (t) => {
  const dir = folder();
  const file = path.join(dir, 'record.json');
  fs.writeFileSync(file, '{"old":true}\n');
  const renames = refuse(t, ['EPERM', 'EACCES', 'EBUSY']);
  writeJsonAtomic(file, { new: true }, clock());
  assert.equal(renames.callCount(), 4);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { new: true });
  assert.deepEqual(fs.readdirSync(dir), ['record.json']);
});

test('a lasting refusal ends after ten seconds, names the file and keeps the old record', (t) => {
  const dir = folder();
  const file = path.join(dir, 'record.json');
  fs.writeFileSync(file, '{"old":true}\n');
  refuse(t, 'EPERM');
  const time = clock();
  assert.throws(() => writeJsonAtomic(file, { new: true }, time), (e) => {
    assert.ok(e.message.startsWith(`hb: cannot replace ${file} (EPERM)`), e.message);
    assert.match(e.message, /close the program that has it open/);
    return true;
  });
  assert.equal(time.now(), 10000);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}\n');
  assert.deepEqual(fs.readdirSync(dir), ['record.json']);
});

test('another error ends after one rename and leaves no temporary file', (t) => {
  const dir = folder();
  const file = path.join(dir, 'record.json');
  fs.writeFileSync(file, '{"old":true}\n');
  const renames = refuse(t, 'ENOSPC');
  assert.throws(() => writeJsonAtomic(file, { new: true }, clock()), { code: 'ENOSPC' });
  assert.equal(renames.callCount(), 1);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"old":true}\n');
  assert.deepEqual(fs.readdirSync(dir), ['record.json']);
});
