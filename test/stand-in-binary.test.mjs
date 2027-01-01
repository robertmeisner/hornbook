// DH-1238: placeStandIn links the stand-in and copies only where a link fails; the small source and the injected link keep
// every case off the 126 MB Node executable. `bun: null` takes the Node placement under either runtime.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { bunLauncher, placeStandIn, requireShim } from './stand-in-binary.mjs';
import { aiPrograms } from './ai-programs.mjs';
import { standInKey } from './test-root.mjs';
import { TEST_TMP } from './temp-root.mjs';

const source = path.join(TEST_TMP, 'source-bin');
fs.writeFileSync(source, 'stand-in', { mode: 0o755 });

test('a link gives the destination the source device and inode, and makes the parent folder', () => {
  const dest = path.join(TEST_TMP, 'linked/deeper/bin');
  placeStandIn(dest, { source, bun: null });
  const a = fs.statSync(source);
  const b = fs.statSync(dest);
  assert.equal(b.dev, a.dev);
  assert.equal(b.ino, a.ino);
});

test('a failing link copies the source and keeps its executable mode', { skip: process.platform === 'win32' }, () => {
  const dest = path.join(TEST_TMP, 'copied/bin');
  placeStandIn(dest, { source, bun: null, link: () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }); }, root: null });
  assert.notEqual(fs.statSync(dest).ino, fs.statSync(source).ino);
  assert.equal(fs.readFileSync(dest, 'utf8'), 'stand-in');
  assert.equal(fs.statSync(dest).mode & 0o777, 0o755);
});

test('an existing destination is replaced, not written through', () => {
  const dest = path.join(TEST_TMP, 'replaced/bin');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, 'old');
  placeStandIn(dest, { source, bun: null });
  assert.equal(fs.readFileSync(dest, 'utf8'), 'stand-in');
  assert.equal(fs.readFileSync(source, 'utf8'), 'stand-in');
  placeStandIn(dest, { source, bun: null });
  assert.equal(fs.statSync(dest).ino, fs.statSync(source).ino);
});

test('DH-1726: where links from the source fail, stand-ins link to one keyed copy per source under the root', { skip: process.platform === 'win32' }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'keyed-'));
  const other = path.join(TEST_TMP, 'other-bin');
  fs.writeFileSync(other, 'other', { mode: 0o755 });
  const exdev = (from, to) => {
    if (from === source || from === other) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
    fs.linkSync(from, to);
  };
  const [a, b, c] = ['a/bin', 'b/bin', 'c/bin'].map((p) => path.join(root, 'dest', p));
  placeStandIn(a, { source, bun: null, link: exdev, root });
  placeStandIn(b, { source, bun: null, link: exdev, root });
  placeStandIn(c, { source: other, bun: null, link: exdev, root });
  const copies = fs.readdirSync(path.join(root, 'stand-ins'));
  assert.equal(copies.length, 2, 'one copy per source, and no temporary file left');
  const ino = (p) => fs.statSync(p).ino;
  assert.equal(ino(a), ino(b));
  assert.equal(ino(a), ino(path.join(root, 'stand-ins', standInKey(source))));
  assert.notEqual(ino(a), ino(source));
  assert.equal(ino(c), ino(path.join(root, 'stand-ins', standInKey(other))));
  assert.notEqual(ino(c), ino(a));
  assert.equal(fs.readFileSync(c, 'utf8'), 'other');
  assert.equal(fs.statSync(a).mode & 0o777, 0o755);
});

// DH-3183: on Windows a program that ended a moment ago can still be held, so a second start in one folder must not replace it.
test('aiPrograms called twice for one folder leaves the programs of the first call as they are', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'ai-twice-'));
  const program = aiPrograms(dir).CLAUDE_BIN_PATH;
  // Removing or adding a file changes the time of its folder.
  const long = new Date(2020, 0, 1);
  fs.utimesSync(path.dirname(program), long, long);
  assert.equal(aiPrograms(dir, { login: 'claude=in' }).CLAUDE_BIN_PATH, program);
  assert.equal(fs.statSync(path.dirname(program)).mtimeMs, long.getTime(), 'the programs were replaced');
  assert.equal(fs.readdirSync(path.dirname(program)).length, 2);
});

// DH-1911: under Bun the stand-in is a launcher. `bun` here names this runtime, so the cases run under Node and Bun alike.
test('DH-1911: a launcher stand-in is a new file, never a link to or a write into the runtime', { skip: process.platform === 'win32' }, () => {
  const dest = path.join(TEST_TMP, 'launcher/linked/bin');
  placeStandIn(dest, { source });
  placeStandIn(dest, { source, bun: source });
  assert.equal(fs.readFileSync(source, 'utf8'), 'stand-in');
  assert.notEqual(fs.statSync(dest).ino, fs.statSync(source).ino);
  assert.equal(fs.readFileSync(dest, 'utf8'), bunLauncher(source));
  assert.equal(fs.statSync(dest).mode & 0o777, 0o755);
});

test('DH-1911: a launcher stand-in runs the NODE_OPTIONS shim as the stand-in, and an option or no shim runs the plain runtime', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'launcher-run-'));
  const dest = path.join(dir, 'tools/archon/test/bin');
  placeStandIn(dest, { bun: process.execPath });
  const shim = path.join(dir, 'shim.cjs');
  fs.writeFileSync(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  process.stdout.write(JSON.stringify({ execPath: process.execPath, args: process.argv.slice(2), base: require('path').basename(process.argv[1]), dot: process.env['HB_DOT_0.1'] }));
  process.exit(0);
}\n`);
  // A variable name with a dot reaches the shim too (a shell such as dash would drop it).
  const env = { ...process.env, NODE_OPTIONS: `--require="${shim}"`, 'HB_DOT_0.1': 'kept' };
  const call = spawnSync(dest, ['workflow', 'get', 'x', '--json'], { env, encoding: 'utf8', windowsHide: true });
  assert.equal(call.status, 0, call.stderr);
  assert.deepEqual(JSON.parse(call.stdout), { execPath: dest, args: ['get', 'x', '--json'], base: 'workflow', dot: 'kept' });
  const plain = spawnSync(dest, ['-e', 'process.stdout.write("plain")'], { env: { ...env, NODE_OPTIONS: '' }, encoding: 'utf8', windowsHide: true });
  assert.equal(plain.stdout, 'plain', plain.stderr);
  const script = path.join(dir, 'script.cjs');
  fs.writeFileSync(script, 'process.stdout.write(process.argv.slice(2).join(" "))');
  for (const NODE_OPTIONS of ['', '--no-warnings']) {
    const run = spawnSync(dest, [script, 'a', 'b'], { env: { ...env, NODE_OPTIONS }, encoding: 'utf8', windowsHide: true });
    assert.equal(run.stdout, 'a b', `NODE_OPTIONS=${NODE_OPTIONS}: ${run.stderr}`);
  }
});

test('NODE_OPTIONS preserves shim paths with spaces on Windows and POSIX', () => {
  assert.equal(requireShim(String.raw`C:\local tools\engine-shim.cjs`), String.raw`--require="C:\\local tools\\engine-shim.cjs"`);
  assert.equal(requireShim('/local tools/shim.cjs'), '--require="/local tools/shim.cjs"');
});
