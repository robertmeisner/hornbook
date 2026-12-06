// DH-1597: a chat's two bookmarks, as docs/guide/monitor.md "Waiting from a chat" tells it. The wake name only signals;
// the read name delivers. A wake wait that ends while nobody reads its output (the chat closed) loses nothing.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { appendEvent, readEvents } from '../src/project-events.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const ENV = { ...process.env, HB_ACTOR: '' };

test('lost wake: a wake wait ends with RESULT: 1 new, its output is dropped, and the read name still prints the event', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-chat-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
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
