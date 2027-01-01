// DH-2150: an unnamed launch log counts only while the process named in it started no later than the log was last
// written. A process that started after the log is an unrelated program that got the old process number.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { playWindows } from './later-program.mjs';
import { launchesInProgress } from '../src/activation.mjs';
import { statePath } from '../src/names.mjs';

const project = () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'pid-reuse-'));
  fs.mkdirSync(statePath(dir), { recursive: true });
  fs.writeFileSync(path.join(statePath(dir), 'runs.jsonl'), '');
  return dir;
};
const child = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', windowsHide: true });

test('an old log whose process number now names a newer program holds no place', async () => {
  const dir = project();
  const proc = child();
  const exited = once(proc, 'exit');
  try {
    const log = path.join(statePath(dir), 'last-run-1700000000000-1-ab12cd34.log');
    fs.writeFileSync(log, `supervisor-pid ${proc.pid}\n`);
    const hourAgo = new Date(Date.now() - 3600000);
    fs.utimesSync(log, hourAgo, hourAgo);
    assert.deepEqual(launchesInProgress(dir), []);
  } finally { proc.kill(); await exited; removeFolder(dir); }
});

test('a log written after its live process started still counts', async () => {
  const dir = project();
  const proc = child();
  const exited = once(proc, 'exit');
  try {
    const name = `last-run-${proc.pid}.log`;
    fs.writeFileSync(path.join(statePath(dir), name), 'starting\n');
    assert.deepEqual(launchesInProgress(dir), [{ name, pid: proc.pid }]);
  } finally { proc.kill(); await exited; removeFolder(dir); }
});

// DH-3205: Windows gives a number away again within seconds, so there the margin is two seconds and not a minute.
test('on Windows a log holds no place once its number names a program that started over ten seconds after its last write', (t) => {
  const dir = project();
  t.after(() => removeFolder(dir));
  const name = `last-run-${process.pid}.log`, log = path.join(statePath(dir), name);
  fs.writeFileSync(log, 'starting\n');
  const written = fs.statSync(log).mtimeMs;
  const held = (after) => { const realReader = playWindows(new Date(written + after)); try { return launchesInProgress(dir); } finally { realReader(); } };
  assert.deepEqual(held(1000), [{ name, pid: process.pid }]);
  assert.deepEqual(held(11_000), []);
});
