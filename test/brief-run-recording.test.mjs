// DH-2257: a running run whose owner process is gone while a live process holds its record lock (refs/hb/record/<run>)
// is being recorded, so hb brief names the recorder and offers no command. A free lock, a gone holder on this host, and
// no lock keep today's stale line with hb run --wait. An unreadable holder counts as held, as for the pump (DH-2232).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import './temp-root.mjs';
import { DEAD_PID, installDeadPid } from './dead-pid.mjs';
import { setup, snapshot } from './backlog-helpers.mjs';
import { brief, briefText } from '../src/brief.mjs';

after(installDeadPid());

// The live holder is this process, so its lock must not predate the process on Windows.
const NOW = new Date().toISOString();
const UUID = 'abcdef01-2345-4789-abcd-ef0123456789';
const row = {
  id: UUID, workflow_name: 'hornbook-task', status: 'running', user_message: 'Backlog task DH-7 (version 1): x', current_step_name: 'review-r1',
  started_at: new Date(Date.parse(NOW) - 40 * 60_000).toISOString(), metadata: { execution_owner: { host: os.hostname(), pid: DEAD_PID } },
};
const client = { runs: () => ({ runs: [row] }), get: () => ({}) };

const project = () => snapshot('record-lock brief', () => setup(0)).project;
function lock(dir, content) {
  const blob = spawnSync('git', ['hash-object', '-w', '--stdin'], { cwd: dir, input: content, encoding: 'utf8', windowsHide: true });
  assert.equal(blob.status, 0, blob.stderr);
  const ref = spawnSync('git', ['update-ref', `refs/hb/record/${UUID}`, blob.stdout.trim()], { cwd: dir, encoding: 'utf8', windowsHide: true });
  assert.equal(ref.status, 0, ref.stderr);
}
const holder = (pid) => JSON.stringify({ host: os.hostname(), pid, token: 't', at: NOW });
function read(dir) {
  const result = brief(dir, { fetch: false, now: NOW, archon: client });
  const line = briefText(result, NOW).split('\n').find((l) => l.startsWith('  abcdef01 '));
  assert.ok(line, 'the run has a line under runs in progress');
  return { row: result.runs.active.find((r) => r.id === 'abcdef01'), line };
}
const noStaleKeys = (r) => { for (const k of ['stale', 'why', 'next']) assert.ok(!(k in r), `no ${k} key`); };

test('a live record-lock holder: the line says the run is being recorded, with no command', () => {
  const dir = project();
  lock(dir, holder(process.pid));
  const { row: r, line } = read(dir);
  assert.ok(line.includes(`being recorded by process ${process.pid} on ${os.hostname()}`), line);
  assert.doesNotMatch(line, /stale/);
  assert.doesNotMatch(line, /next:/);
  assert.deepEqual(r.recording, { host: os.hostname(), pid: process.pid });
  noStaleKeys(r);
});

test('no lock or a gone holder: the line stays stale with hb run --wait', () => {
  for (const content of [null, holder(DEAD_PID)]) {
    const dir = project();
    if (content) lock(dir, content);
    const { row: r, line } = read(dir);
    assert.match(line, /stale: its process is gone/);
    assert.match(line, new RegExp(`hb run --wait ${UUID} --as `));
    assert.ok(!('recording' in r));
  }
});

test('an unreadable holder: the lock counts as held by another process', () => {
  const dir = project();
  lock(dir, 'not json\n');
  const { row: r, line } = read(dir);
  assert.ok(line.includes('being recorded by another process'), line);
  assert.doesNotMatch(line, /next:/);
  assert.deepEqual(r.recording, { host: null, pid: null });
  noStaleKeys(r);
});
