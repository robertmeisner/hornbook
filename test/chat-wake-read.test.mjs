// DH-1597: a chat's two bookmarks, as docs/guide/monitor.md "Waiting from a chat" tells it. The wake name only signals;
// the read name delivers. A wake wait that ends while nobody reads its output (the chat closed) loses nothing.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendEvent, readEvents, waitEvents } from '../src/project-events.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const ENV = { ...process.env, HB_ACTOR: '' };

// A fresh one-commit repository: its own feed and bookmarks.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-chat-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return dir;
}
// A clock that only moves when the wait sleeps, so a wait with nothing new ends at once with RESULT: none.
function clock() {
  let t = 0;
  return { now: () => t, sleep: async (ms) => { t += ms; } };
}
const quiet = { say: () => {} };

test('lost wake: a wake wait ends with RESULT: 1 new, its output is dropped, and the read name still prints the event', async () => {
  const dir = project();
  // Chat start: the wake bookmark first, then the read name's first read sets its bookmark.
  await readEvents(dir, 'chat:a-wake');
  await readEvents(dir, 'chat:a');
  const wait = spawn(process.execPath, [HB, 'events', 'wait', '--consumer', 'chat:a-wake', '--max', '1', '--every', '1'], { cwd: dir, env: ENV, windowsHide: true });
  let out = '', err = '';
  wait.stdout.on('data', (d) => { out += d; });
  wait.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((resolve) => wait.on('close', resolve));
  appendEvent(dir, { kind: 'run-state', run: 'r1', detail: 'new output' });
  assert.equal(await exited, 0, err);
  assert.equal(out.trim().split('\n').pop(), 'RESULT: 1 new', out);
  // The chat closed before it saw the wait end: that output is never read. On reopening it reads with its read name.
  const read = spawnSync(process.execPath, [HB, 'events', 'read', '--consumer', 'chat:a'], { cwd: dir, env: ENV, encoding: 'utf8', windowsHide: true });
  assert.equal(read.status, 0, read.stderr);
  assert.match(read.stdout, /^1 \S+ run-state run=r1 detail="new output"$/m);
});

test('chat start: with the wake bookmark set first, an event between the first read and the first wait still ends the wait', async () => {
  const dir = project();
  await readEvents(dir, 'chat:b-wake');
  await readEvents(dir, 'chat:b');
  appendEvent(dir, { kind: 'run-state', run: 'r2' });
  // The wait starts after the append: its bookmark was set before the read, so it ends at once.
  const woke = await waitEvents(dir, 'chat:b-wake', { maxMinutes: 1, ...clock(), ...quiet });
  assert.deepEqual(woke.events.map((e) => e.run), ['r2']);
  assert.deepEqual((await readEvents(dir, 'chat:b')).events.map((e) => e.run), ['r2']);
});

test('catch up: with the wake name ahead and more than 50 unread, reading page by page until no MORE line delivers every event', async () => {
  const dir = project();
  await readEvents(dir, 'chat:c-wake');
  await readEvents(dir, 'chat:c');
  for (let i = 1; i <= 50; i++) appendEvent(dir, { kind: 'run-state', run: `r${i}` });
  // A wake whose end nobody saw (the chat closed) took events 1 to 50; event 51 arrives before the chat reopens.
  assert.equal((await waitEvents(dir, 'chat:c-wake', { maxMinutes: 1, ...clock(), ...quiet })).events.length, 50);
  appendEvent(dir, { kind: 'run-state', run: 'r51' });
  // Reopening: the wake read takes event 51, so the wake name is ahead of the read name.
  assert.deepEqual((await readEvents(dir, 'chat:c-wake')).events.map((e) => e.run), ['r51']);
  const seen = [], last = [];
  for (let page; !page || page.more;) {
    page = await readEvents(dir, 'chat:c');
    last.push(page.lines.at(-1));
    seen.push(...page.events.map((e) => e.run));
  }
  assert.equal(last.length, 2);
  assert.equal(last[0], 'MORE: 1 unread');
  assert.doesNotMatch(last[1], /^MORE:/);
  assert.deepEqual(seen, Array.from({ length: 51 }, (_, i) => `r${i + 1}`));
  // Nothing new since: the next wait ends with RESULT: none, and the read name has nothing left.
  assert.equal((await waitEvents(dir, 'chat:c-wake', { maxMinutes: 1, ...clock(), ...quiet })).lines.at(-1), 'RESULT: none');
  assert.deepEqual((await readEvents(dir, 'chat:c')).events, []);
});
