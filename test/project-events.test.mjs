// DH-1595: the project event feed. Each consumer reads and waits from its own bookmark; the in-process cases inject the
// clock and sleep of waitEvents, and two spawned cases run hb events in a fixture project.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { appendEvent, readEvents, waitEvents } from '../src/project-events.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
let seq = 0;
// A Git project with one commit; the feed lives in its state folder.
function project() {
  const dir = path.join(TEST_TMP, `p${seq++}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'app.txt'), 'v1\n');
  git(dir, 'add', '-A');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'app');
  return dir;
}
const feed = (dir) => path.join(dir, '.hornbook/monitor/events.jsonl');
const cursor = (dir, name) => path.join(dir, '.hornbook/monitor/cursors', `${name}.json`);
const seqs = (r) => r.events.map((e) => e.seq);
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const append = (dir, n) => { for (let i = 0; i < n; i++) appendEvent(dir, { kind: 'run-state', run: `r${i}` }); };
const hb = (dir, args) => spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args], { cwd: dir, env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });

test('pages and consumers: 50 a page with MORE, a new consumer gets the last 20, each bookmark moves alone', async () => {
  const dir = project();
  const empty = await readEvents(dir, 'chat:a');
  assert.deepEqual(empty.events, []);
  assert.equal(empty.more, 0);
  append(dir, 60);
  const first = await readEvents(dir, 'chat:a');
  assert.deepEqual(seqs(first), range(1, 50));
  assert.equal(first.more, 10);
  assert.ok(first.lines.includes('MORE: 10 unread'));
  assert.deepEqual(seqs(await readEvents(dir, 'chat:b')), range(41, 60));
  const second = await readEvents(dir, 'chat:a');
  assert.deepEqual(seqs(second), range(51, 60));
  assert.equal(second.more, 0);
  assert.deepEqual((await readEvents(dir, 'chat:b')).events, []);
});

test('catch-up: a bookmarked consumer with 2 unread events gets both on the first read and never sleeps', async () => {
  const dir = project();
  append(dir, 3);
  await readEvents(dir, 'chat:a');
  append(dir, 2);
  let sleeps = 0;
  const lines = [];
  const r = await waitEvents(dir, 'chat:a', { sleep: async () => { sleeps++; }, say: (l) => lines.push(l) });
  assert.deepEqual(seqs(r), [4, 5]);
  assert.equal(sleeps, 0);
  assert.equal(lines.length, 3);
  assert.equal(lines.at(-1), 'RESULT: 2 new');
});

test('a wait with nothing new ends at --max on the injected clock with RESULT: none', async () => {
  const dir = project();
  append(dir, 2);
  let t = 0, sleeps = 0;
  const lines = [];
  const r = await waitEvents(dir, 'chat:w', { maxMinutes: 1, everySeconds: 10, now: () => t, sleep: async (ms) => { sleeps++; t += ms; }, say: (l) => lines.push(l) });
  assert.deepEqual(r.events, []);
  assert.deepEqual(lines, ['RESULT: none']);
  assert.equal(sleeps, 6);
  assert.ok(fs.existsSync(cursor(dir, 'chat%3Aw')));
});

test('spawned wait: a new consumer skips the 3 earlier events and prints only the one appended after its bookmark', async () => {
  const dir = project();
  append(dir, 3);
  const child = hb(dir, ['events', 'wait', '--consumer', 'chat:n', '--max', '1', '--every', '1']);
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  const exited = new Promise((resolve) => child.on('close', resolve));
  const mark = cursor(dir, 'chat%3An');
  for (const deadline = Date.now() + 60000; !fs.existsSync(mark);) {
    assert.ok(Date.now() < deadline && child.exitCode === null, `no bookmark: ${out}${err}`);
    await new Promise((r) => setTimeout(r, 25));
  }
  appendEvent(dir, { kind: 'run-state', run: 'late', detail: 'after the bookmark' });
  assert.equal(await exited, 0, err);
  const lines = out.trim().split('\n');
  assert.equal(lines.length, 2, out);
  assert.match(lines[0], /^4 .*run=late/);
  assert.equal(lines[1], 'RESULT: 1 new');
});

test('isolation: an event appended in project A is read from its linked worktree and never from project B', async () => {
  const a = project(), b = project();
  const linked = path.join(TEST_TMP, `linked${seq++}`);
  git(a, 'worktree', 'add', '-q', '-b', 'side', linked);
  appendEvent(a, { kind: 'run-state', run: 'only-a' });
  assert.deepEqual((await readEvents(linked, 'chat:a')).events.map((e) => e.run), ['only-a']);
  assert.deepEqual((await readEvents(b, 'chat:a')).events, []);
  assert.equal(fs.existsSync(path.join(linked, '.hornbook/monitor')), false);
});

test('allowlist: unknown fields, objects and arrays are dropped and a long detail is cut to 200 characters', () => {
  const dir = project();
  const planted = 'PLANTED-SECRET-1595';
  appendEvent(dir, { kind: 'run-state', prompt: planted, env: { KEY: planted }, token: planted, task: { id: planted }, run: [planted], detail: 'x'.repeat(300), cycle: 2, reset: true, route: null, verdict: NaN });
  const text = fs.readFileSync(feed(dir), 'utf8');
  assert.doesNotMatch(text, new RegExp(planted));
  const line = JSON.parse(text);
  assert.deepEqual(Object.keys(line).sort(), ['at', 'cycle', 'detail', 'kind', 'reset', 'route', 'seq']);
  assert.equal(line.detail.length, 200);
});

test('offset: bytes before the bookmark are never read again', async () => {
  const dir = project();
  append(dir, 4);
  await readEvents(dir, 'chat:a');
  const { offset } = JSON.parse(fs.readFileSync(cursor(dir, 'chat%3Aa'), 'utf8'));
  const fd = fs.openSync(feed(dir), 'r+');
  fs.writeSync(fd, Buffer.alloc(offset, ' '), 0, offset, 0);
  fs.closeSync(fd);
  appendEvent(dir, { kind: 'run-state', run: 'after' });
  assert.deepEqual((await readEvents(dir, 'chat:a')).events.map((e) => e.run), ['after']);
});

test('a bookmark past the feed end counts as none: the read gets the last 20', async () => {
  const dir = project();
  append(dir, 25);
  await readEvents(dir, 'chat:a');
  fs.writeFileSync(cursor(dir, 'chat%3Aa'), JSON.stringify({ seq: 99, offset: 1e9 }));
  assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), range(6, 25));
});

test('a malformed consumer and a project outside Git are refused with nothing written', async () => {
  const dir = project();
  for (const bad of ['chat', 'a:b:c', 'chat:a b', '../x:y', ':a', 'a:']) {
    await assert.rejects(async () => readEvents(dir, bad), /consumer/);
    await assert.rejects(waitEvents(dir, bad, { sleep: async () => {}, say: () => {} }), /consumer/);
  }
  assert.equal(fs.existsSync(path.join(dir, '.hornbook')), false);
  const outside = fs.mkdtempSync(path.join(TEST_TMP, 'no-git-'));
  await assert.rejects(async () => readEvents(outside, 'chat:a'), /Git common directory/);
  assert.throws(() => appendEvent(outside, { kind: 'x' }), /Git common directory/);
  assert.deepEqual(fs.readdirSync(outside), []);
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'events', 'read', '--consumer', 'chat'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });
  assert.equal(res.status, 1, res.stderr);
  assert.match(res.stderr, /consumer/);
  assert.equal(fs.existsSync(path.join(dir, '.hornbook')), false);
});

test('ignored: after a new consumer waits, git status lists nothing under monitor/', async () => {
  const dir = project();
  await waitEvents(dir, 'chat:i', { maxMinutes: 0.01, everySeconds: 1, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 1000); })(), say: () => {} });
  assert.ok(fs.existsSync(cursor(dir, 'chat%3Ai')));
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=all'), '');
});

// Repairs of review 3f441861: EA1 (delivery before the bookmark), EA2 (separate Git directories), EA3 (the deadline).
test('delivery: a page whose output fails stays unread for the same consumer, in read and in wait', async () => {
  const dir = project();
  await readEvents(dir, 'chat:a');
  append(dir, 3);
  const broken = () => { throw new Error('EPIPE: the chat closed'); };
  await assert.rejects(async () => readEvents(dir, 'chat:a', { emit: broken }), /EPIPE/);
  await assert.rejects(async () => waitEvents(dir, 'chat:a', { sleep: async () => {}, say: broken }), /EPIPE/);
  assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), [1, 2, 3]);
});

// A checkout whose Git data lives in a sibling folder, as git init --separate-git-dir makes it.
function separate(root, name) {
  const dir = path.join(root, name);
  fs.mkdirSync(path.join(root, 'gitdata'), { recursive: true });
  git(root, 'init', '-q', '-b', 'main', '--separate-git-dir', path.join(root, 'gitdata', `${name}.git`), dir);
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'app');
  return dir;
}

test('separate Git directories: sibling projects keep their own feeds, and a linked checkout uses its verified primary', async () => {
  const root = path.join(TEST_TMP, `sep${seq++}`);
  const a = separate(root, 'A'), b = separate(root, 'B');
  appendEvent(a, { kind: 'run-state', run: 'only-a' });
  assert.deepEqual((await readEvents(b, 'chat:a')).events, []);
  assert.ok(fs.existsSync(feed(a)));
  assert.equal(fs.existsSync(path.join(root, 'gitdata/.hornbook')), false);
  const linked = path.join(root, 'LA');
  git(a, 'worktree', 'add', '-q', '-b', 'side', linked);
  await assert.rejects(async () => readEvents(linked, 'chat:l'), /primary checkout/);
  git(a, 'config', 'core.worktree', a);
  assert.deepEqual((await readEvents(linked, 'chat:l')).events.map((e) => e.run), ['only-a']);
});

test('deadline: a sleep never runs past the time left', async () => {
  const dir = project();
  let t = 0;
  const sleeps = [];
  await waitEvents(dir, 'chat:d', { maxMinutes: 1, everySeconds: 120, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, say: () => {} });
  assert.deepEqual(sleeps, [60000]);
  sleeps.length = 0;
  t = 0;
  await waitEvents(dir, 'chat:d', { maxMinutes: 1, everySeconds: 25, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, say: () => {} });
  assert.deepEqual(sleeps, [25000, 25000, 10000]);
});

test('deadline: an event appended once the deadline is reached stays unread for the next read', async () => {
  const dir = project();
  await readEvents(dir, 'chat:a');
  let t = 0;
  const lines = [];
  const sleep = async (ms) => { t += ms; if (t >= 60000) appendEvent(dir, { kind: 'run-state', run: 'late' }); };
  const r = await waitEvents(dir, 'chat:a', { maxMinutes: 1, everySeconds: 10, now: () => t, sleep, say: (l) => lines.push(l) });
  assert.deepEqual(r.events, []);
  assert.deepEqual(lines, ['RESULT: none']);
  assert.deepEqual((await readEvents(dir, 'chat:a')).events.map((e) => e.run), ['late']);
});

test('a long unread range is walked in chunks: 50 a page, the rest counted, nothing lost at a chunk edge', async () => {
  const dir = project();
  await readEvents(dir, 'chat:a');
  for (let i = 0; i < 600; i++) appendEvent(dir, { kind: 'run-state', run: `r${i}`, detail: 'x'.repeat(200) });
  assert.ok(fs.statSync(feed(dir)).size > 2 * 64 * 1024);
  const seen = [];
  for (let r; (r = await readEvents(dir, 'chat:a')).events.length;) {
    assert.equal(r.more, 600 - seen.length - r.events.length);
    seen.push(...seqs(r));
  }
  assert.deepEqual(seen, range(1, 600));
});

for (const mode of ['read', 'wait']) {
  test(`a slow ${mode} cannot undo two delivered pages or move another consumer`, async () => {
    const dir = project();
    await readEvents(dir, 'chat:a');
    await readEvents(dir, 'chat:b');
    append(dir, 100);
    const catchUp = async () => {
      assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), range(1, 50));
      assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), range(51, 100));
    };
    const slow = mode === 'read'
      ? await readEvents(dir, 'chat:a', { emit: catchUp })
      : await waitEvents(dir, 'chat:a', { say: (line) => line.startsWith('RESULT:') ? catchUp() : undefined });
    assert.deepEqual(seqs(slow), range(1, 50));
    append(dir, 1);
    assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), [101]);
    assert.deepEqual(seqs(await readEvents(dir, 'chat:b')), range(1, 50));
    fs.writeFileSync(feed(dir), '{"seq":1}\n');
    assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), [1]);
    assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), []);
  });
}

test('catching up from a legacy bookmark reads at most three feed lengths with exact counts', async () => {
  const dir = project();
  await readEvents(dir, 'chat:a');
  fs.writeFileSync(cursor(dir, 'chat%3Aa'), '{"seq":0,"offset":0}');
  const lines = range(1, 8000).map((seq) => JSON.stringify({ seq, kind: 'run-state' }));
  lines.splice(4001, 0, 'broken');
  const data = lines.join('\n') + '\n{"seq":8001}';
  const split = data.indexOf('{"seq":7901') + 7;
  fs.writeFileSync(feed(dir), data.slice(0, split));
  const size = Buffer.byteLength(data);
  let bytes = 0;
  const read = fs.readSync;
  fs.readSync = (...args) => {
    const n = read(...args);
    bytes += n;
    return n;
  };
  try {
    for (let i = 0; i < 8000; i += 50) {
      if (i === 50) fs.appendFileSync(feed(dir), data.slice(split));
      const page = await readEvents(dir, 'chat:a');
      assert.deepEqual(seqs(page), range(i + 1, i + 50));
      assert.equal(page.more, (i === 0 ? 7900 : 8000) - i - 50);
    }
  } finally { fs.readSync = read; }
  assert.ok(bytes <= 3 * size, `read ${bytes} bytes for a ${size} byte feed`);
  fs.appendFileSync(feed(dir), '\n');
  assert.deepEqual(seqs(await readEvents(dir, 'chat:a')), [8001]);
});
