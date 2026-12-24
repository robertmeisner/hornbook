// DH-1125: hb init --local-remote says on stderr, before its push, that the Git LFS pre-push hook copies every LFS
// object into the new origin and that GIT_LFS_SKIP_PUSH=1 skips it; a repository without filter=lfs files gets no line.
// The LFS file is made by a .gitattributes rule alone, so no git-lfs is needed.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const HB = path.resolve(import.meta.dirname, '..', 'bin/hb.mjs');
const home = path.join(TEST_TMP, 'home');
const sh = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();

const repo = (name, files) => {
  const dir = path.join(TEST_TMP, name, 'proj');
  fs.mkdirSync(dir, { recursive: true });
  sh(dir, 'init', '-q', '-b', 'main');
  sh(dir, 'config', 'user.name', 'Test');
  sh(dir, 'config', 'user.email', 'test@example.com');
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  sh(dir, 'add', '-A');
  sh(dir, 'commit', '-q', '-m', 'first');
  return dir;
};
const init = (dir, stderr) => spawnSync(process.execPath, [HB, 'init', '--local-remote', '--as', 'claude:setup', '--project', dir], {
  encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', stderr ?? 'pipe'],
  env: { ...process.env, HB_HOME: home, GIT_ALLOW_PROTOCOL: 'file' },
});

test('AC 1: an LFS commit gets the lfs: line on stderr before the push, naming the count, the origin, GIT_LFS_SKIP_PUSH=1 and the guide section', () => {
  const dir = repo('lfs', { '.gitattributes': '*.bin filter=lfs diff=lfs merge=lfs -text\n', 'data.bin': 'payload\n', 'README.md': '# p\n' });
  const head = sh(dir, 'rev-parse', 'HEAD');
  const log = path.join(TEST_TMP, 'lfs', 'stderr.txt');
  const hooks = path.join(TEST_TMP, 'lfs', 'hooks');
  fs.mkdirSync(hooks);
  // The push succeeds only when the line is already in hb's stderr file.
  fs.writeFileSync(path.join(hooks, 'pre-push'), `#!/bin/sh\ngrep -q '^lfs: ' '${log.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
  sh(dir, 'config', 'core.hooksPath', hooks.replaceAll('\\', '/'));
  const fd = fs.openSync(log, 'w');
  let r;
  try { r = init(dir, fd); } finally { fs.closeSync(fd); }
  const stderr = fs.readFileSync(log, 'utf8');
  assert.equal(r.status, 0, stderr);
  const origin = sh(dir, 'remote', 'get-url', 'origin');
  assert.equal(sh(dir, 'ls-remote', 'origin', 'refs/heads/main').split('\t')[0], head);
  const line = stderr.split(/\r?\n/).find((l) => l.startsWith('lfs: '));
  assert.ok(line, stderr);
  assert.match(line, /^lfs: 1 file\(s\) /);
  assert.ok(line.includes(origin), line);
  assert.ok(line.includes('GIT_LFS_SKIP_PUSH=1'), line);
  assert.ok(line.includes('Projects that use Git LFS'), line);
  assert.match(line, /same disk.*hard links.*share the files.*another disk.*second full copy/, 'DH-2910: when the push takes more disk, and when not');
});

test('AC 2: a repository without filter=lfs files gets no lfs: line', () => {
  const dir = repo('plain', { 'README.md': '# p\n' });
  const r = init(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stderr, /^lfs:/m);
});
