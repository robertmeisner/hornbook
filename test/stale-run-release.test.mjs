// DH-1972: hb pump releases a stale run (Archon shows it running, its owner process on this machine is gone) only after
// abandonAdvice saved its work. An unsafe run gets no `workflow abandon` and no journal line; a safe one gets one abandon
// and one interrupted line once Archon reports it settled. The fixture is test/cut-off-project.mjs.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { publishStandInState } from './archon-stand-in.mjs';
import { ROOT, STATE, UUID, interruptedLines, p, publish, reset, status, subs, taskRun, worktree } from './cut-off-project.mjs';
import { releaseStaleRun } from '../src/run-cancel.mjs';

beforeEach(reset);

test('an unsafe stale run gets no abandon call', async () => {
  const { wt } = worktree({ 'notes.txt': 'outside the claim\n' });
  publish(taskRun(wt));
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, false);
  assert.match(out.text, /notes\.txt/);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
  assert.deepEqual(interruptedLines(), []);
  assert.equal(status(), 'running');
  assert.ok(fs.existsSync(path.join(wt, 'notes.txt')));
});

// DH-2995: the pump leaves a run with files only its folder holds, whatever its workflow and whether Git ignores them.
for (const [what, workflow_name, files, named] of [
  ['a groom with an uncommitted file', 'hornbook-groom', { 'notes.txt': 'only here\n' }, 'notes.txt'],
  ['a groom with an ignored file', 'hornbook-groom', { 'renders/clip.mp4': 3e6 }, 'renders/ (1 file, 3.0 MB)'],
  ['a build with an ignored file', 'hornbook-task', { 'renders/clip.mp4': 3e6 }, 'renders/ (1 file, 3.0 MB)'],
]) {
  test(`${what} is left for a person, with its folder and the file named`, async () => {
    const { wt } = worktree(files);
    publish(taskRun(wt, { workflow_name }));
    const out = await releaseStaleRun(p, UUID, 'claude:pump');
    assert.ok(!subs().includes('abandon'), subs().join(', '));
    assert.equal(out.released, false);
    assert.ok(out.text.includes(wt) && out.text.includes(named), out.text);
    assert.ok(!out.text.includes('\n'), 'one line');
    assert.deepEqual(interruptedLines(), []);
    assert.equal(status(), 'running');
  });
}

test('a safe stale run is abandoned once and recorded interrupted once', async () => {
  publish(taskRun(null));
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, true, out.text);
  assert.deepEqual(subs().filter((s) => s === 'abandon'), ['abandon']);
  assert.equal(status(), 'cancelled');
  const lines = interruptedLines();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].by, 'claude:pump');
  assert.equal(lines[0].workflow, 'hornbook-task');
});

// DH-2439: a run Archon already shows settled, or one that settles while the release waits for its record lock, ended on its
// own: nothing is abandoned, checkpointed or recorded as interrupted over it.
const setStatus = (to) => {
  const f = path.join(STATE, 'state.json');
  const s = JSON.parse(fs.readFileSync(f, 'utf8'));
  s.runs.find((r) => r.id === UUID).status = to;
  publishStandInState(fs, STATE, s);
};

test('a run Archon already shows completed is left alone, not abandoned or recorded interrupted', async () => {
  publish(taskRun(null, { status: 'completed' }));
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, false);
  assert.equal(out.ended, true, out.text);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
  assert.deepEqual(interruptedLines(), []);
});

test('a run that completes while the release waits for its record lock is not recorded interrupted', async () => {
  publish(taskRun(null));
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import { withRecordLock } from './src/verdict-recording.mjs';
    await withRecordLock(process.argv[1], process.argv[2], async () => {
      process.stdout.write('locked');
      for await (const chunk of process.stdin) {}
    });
  `, p, UUID], { cwd: ROOT, env: { ...process.env, NODE_OPTIONS: '' }, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(holder, 'close');
  const error = console.error;
  let out;
  try {
    await once(holder.stdout, 'readable');
    assert.equal(holder.stdout.read()?.toString(), 'locked');
    console.error = (message) => {
      if (!message.includes('waiting for the record lock')) return error(message);
      setStatus('completed');
      holder.stdin.end();
    };
    out = await releaseStaleRun(p, UUID, 'claude:pump');
  } finally {
    console.error = error;
    holder.stdin.end();
    assert.deepEqual(await closed, [0, null]);
  }
  assert.equal(status(), 'completed');
  assert.deepEqual(interruptedLines(), []);
  assert.equal(out.released, false, out.text);
  assert.equal(out.ended, true, out.text);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
});

test('a paused run with a gone owner is neither abandoned nor reported as finished', async () => {
  publish(taskRun(null, { status: 'paused' }));
  const out = await releaseStaleRun(p, UUID, 'claude:pump');
  assert.equal(out.released, false, out.text);
  assert.ok(!out.ended);
  assert.ok(!subs().includes('abandon'), subs().join(', '));
  assert.deepEqual(interruptedLines(), []);
});
