// A heavy check stopped by a signal names the signal and its command in its log, and a lane check sweeps the
// hb-lane-check-* folders whose owner is gone (DH-1533).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import * as clean from '../src/clean.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('the supervisor names the signal and the check command on its stderr when it is stopped', { skip: process.platform === 'win32' }, async () => {
  const command = `"${process.execPath}" -e "console.log('ready'); setInterval(() => {}, 1e6)"`;
  const runner = path.join(root, 'components/backlog/lib/heavy-check-run.mjs');
  // Detached as the host starts it: the supervisor leads the check's group and ends that group when it stops.
  const child = spawn(process.execPath, [runner, '', '', path.join(TEST_TMP, 'handoff.json'), command], { detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const closed = new Promise((resolve) => child.on('close', (code) => resolve(code)));
  try {
    await new Promise((resolve) => child.stdout.on('data', (d) => { stdout += d; if (stdout.includes('ready')) resolve(); }));
    child.kill('SIGTERM');
    assert.equal(await closed, 143);
    assert.deepEqual(stderr.split('\n').filter(Boolean), [`heavy checks: received SIGTERM; stopping the check: ${command}`]);
  } finally {
    try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  }
});

test('sweepLaneCheckTemps removes only a lane-check folder whose owner is gone', () => {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'sweep-'));
  // Linux and macOS pid limits are far below this pid, so no process has it.
  const gone = { pid: 2 ** 31 - 1, host: os.hostname() };
  const folder = (name, owner, extra) => {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, 'wt'), { recursive: true });
    if (owner) fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify(owner));
    if (extra) fs.writeFileSync(path.join(dir, extra), '{}');
    return dir;
  };
  const stale = folder('hb-lane-check-gone', gone);
  folder('hb-lane-check-live', { pid: process.pid, host: os.hostname() });
  folder('hb-lane-check-setup', gone, 'setup-x.json');
  folder('hb-lane-check-none');
  assert.equal(typeof clean.sweepLaneCheckTemps, 'function');
  assert.deepEqual(clean.sweepLaneCheckTemps(tmp), [stale]);
  assert.deepEqual(fs.readdirSync(tmp).sort(), ['hb-lane-check-live', 'hb-lane-check-none', 'hb-lane-check-setup']);
});
