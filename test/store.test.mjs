// DH-1648: hb store keeps a file once under its SHA-256 in <git common dir>/hb-store, which every worktree of the clone
// shares and Git never commits; get and verify rehash the object, so a damaged one is refused before it is used.
// The repository is temporary and offline: one main worktree and one linked worktree, hb started as a child process.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { storeGet, storeRoot, storeVerify } from '../src/store.mjs';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const hb = (project, ...args) => spawnSync(process.execPath, [HB, 'store', ...args, '--project', project], { cwd: project, encoding: 'utf8', windowsHide: true });
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const DAY = 24 * 60 * 60 * 1000;

const main = path.join(TEST_TMP, 'main');
const linked = path.join(TEST_TMP, 'linked');
git(TEST_TMP, 'init', '-q', '-b', 'main', main);
git(main, 'config', 'user.email', 'test@example.com');
git(main, 'config', 'user.name', 'test');
fs.writeFileSync(path.join(main, 'README.md'), 'fixture\n');
git(main, 'add', 'README.md');
git(main, 'commit', '-q', '-m', 'start');
git(main, 'worktree', 'add', '-q', '-b', 'second', linked);
const store = path.join(git(main, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim(), 'hb-store', 'sha256');

// Puts `bytes` from the main worktree (the file sits outside both worktrees) and returns the hex hash and object path.
function put(name, bytes, mode = 0o644) {
  const file = path.join(TEST_TMP, name);
  fs.writeFileSync(file, bytes, { mode });
  const res = hb(main, 'put', file);
  assert.equal(res.status, 0, res.stderr);
  const hex = sha(bytes);
  assert.equal(res.stdout, `sha256:${hex}\n`);
  return { hex, object: path.join(store, hex.slice(0, 2), hex), file };
}

test('put prints the file\'s sha256 and keeps the object in the common dir, out of both worktrees\' status', () => {
  const { object } = put('clip-a.bin', 'clip a\n');
  assert.equal(fs.readFileSync(object, 'utf8'), 'clip a\n');
  assert.equal(git(main, 'status', '--porcelain'), '');
  assert.equal(git(linked, 'status', '--porcelain'), '');
});

test('a second put of the same content keeps one object and makes its modification time recent', () => {
  const { hex, object } = put('clip-b.bin', 'clip b\n');
  const old = new Date(Date.now() - 8 * DAY);
  fs.utimesSync(object, old, old);
  put('clip-b-again.bin', 'clip b\n');
  // One object and no temporary file left beside it; another test's object may share the folder.
  assert.deepEqual(fs.readdirSync(path.dirname(object)).filter((n) => n === hex || !/^[0-9a-f]{64}$/.test(n)), [hex]);
  assert.ok(Date.now() - fs.statSync(object).mtimeMs < DAY, 'the object\'s modification time is less than one day old');
});

test('get from a second linked worktree writes the file put from the first, in either hash form', () => {
  const { hex, file } = put('clip-c.bin', crypto.randomBytes(4096));
  const dest = path.join(linked, 'out.bin');
  const res = hb(linked, 'get', `sha256:${hex}`, dest);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(fs.readFileSync(dest).equals(fs.readFileSync(file)));
  // The bare hex in upper case names the same object (in-process, as a second process start adds nothing here).
  storeGet(linked, `SHA256:${hex.toUpperCase()}`, path.join(linked, 'out-upper.bin'));
  assert.ok(fs.readFileSync(path.join(linked, 'out-upper.bin')).equals(fs.readFileSync(file)));
});

test('verify passes intact objects and names a changed one; get refuses it, a malformed and an unknown hash', () => {
  const { hex, object } = put('clip-d.bin', 'clip d\n');
  const ok = hb(main, 'verify');
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, new RegExp(`^ok sha256:${hex}$`, 'm'));
  fs.writeFileSync(object, 'clip D\n');
  const bad = hb(linked, 'verify');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, new RegExp(`damaged sha256:${hex}`));
  assert.deepEqual(storeVerify(linked, [hex]).map((r) => [r.hash, r.ok]), [[`sha256:${hex}`, false]]);
  assert.throws(() => storeVerify(linked, ['c'.repeat(64)]), new RegExp(`unknown hash sha256:${'c'.repeat(64)}`));
  const unknown = 'b'.repeat(64);
  for (const [hash, named] of [[`sha256:${hex}`, hex], ['sha256:12zz', 'sha256:12zz'], [unknown, unknown]]) {
    const dest = path.join(linked, `refused-${named.slice(-4)}.bin`);
    const res = hb(linked, 'get', hash, dest);
    assert.notEqual(res.status, 0, `get ${hash}`);
    assert.ok(res.stderr.includes(named), `get ${hash}: ${res.stderr}`);
    assert.equal(fs.existsSync(dest), false, `get ${hash} left ${dest}`);
  }
  // The refused gets left no temporary file beside the destination.
  assert.deepEqual(fs.readdirSync(linked).filter((n) => n.startsWith('refused') || n.includes('tmp')), []);
});

// DH-3121: the stored copy inherits the read-only mark of its original, and Windows refuses a rename onto a read-only file.
test('a put of the good file replaces a damaged copy, also a read-only one', () => {
  const { object } = put('clip-e.bin', 'clip e\n', 0o444);
  fs.chmodSync(object, 0o644);
  fs.writeFileSync(object, 'clip E\n');
  fs.chmodSync(object, 0o444);
  put('clip-e-again.bin', 'clip e\n', 0o444);
  assert.equal(fs.readFileSync(object, 'utf8'), 'clip e\n', 'a put of the good file replaces the damaged copy');
});

test('a run outside a Git repository is refused with that reason', () => {
  const outside = fs.mkdtempSync(path.join(TEST_TMP, 'outside-'));
  process.env.GIT_CEILING_DIRECTORIES = TEST_TMP;
  try { assert.throws(() => storeRoot(outside), /is not in a Git repository/); }
  finally { delete process.env.GIT_CEILING_DIRECTORIES; }
});
