// DH-2150: an unnamed launch log counts only while the process named in it started no later than the log was last
// written. A process that started after the log is an unrelated program that got the old process number.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { launchesInProgress } from '../src/activation.mjs';
import { statePath } from '../src/names.mjs';

const project = () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'pid-reuse-'));
  fs.mkdirSync(statePath(dir), { recursive: true });
  fs.writeFileSync(path.join(statePath(dir), 'runs.jsonl'), '');
  return dir;
};
const child = () => spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e9)'], { stdio: 'ignore', windowsHide: true });

// Windows has no ps, so the start time cannot be read there and the log counts while the process is alive, as before.
test('an old log whose process number now names a newer program holds no place', { skip: process.platform === 'win32' && 'no start time on Windows' }, async () => {
  const dir = project();
  const proc = child();
  const exited = once(proc, 'exit');
  try {
    const log = path.join(statePath(dir), 'last-run-1700000000000-1-ab12cd34.log');
    fs.writeFileSync(log, `supervisor-pid ${proc.pid}\n`);
    const hourAgo = new Date(Date.now() - 3600000);
    fs.utimesSync(log, hourAgo, hourAgo);
    assert.deepEqual(launchesInProgress(dir), []);
  } finally { proc.kill(); await exited; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a log written after its live process started still counts', async () => {
  const dir = project();
  const proc = child();
  const exited = once(proc, 'exit');
  try {
    const name = `last-run-${proc.pid}.log`;
    fs.writeFileSync(path.join(statePath(dir), name), 'starting\n');
    assert.deepEqual(launchesInProgress(dir), [{ name, pid: proc.pid }]);
  } finally { proc.kill(); await exited; fs.rmSync(dir, { recursive: true, force: true }); }
});
