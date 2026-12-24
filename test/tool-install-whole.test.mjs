// DH-2907: a program hb downloads appears in its place only when it is whole. Archives are made here and served by a
// stand-in for fetch; each case has an hb home of its own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { engineReport } from '../src/clean-engines.mjs';
import { installTool, toolInstalled, toolPath } from '../src/tools.mjs';
import { sha256, storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { tarGz } from './tool-archive.mjs';

const plat = `${process.platform}-${process.arch}`;
const PROGRAM = { name: 'tool', body: 'whole program' };
const WHOLE = tarGz([PROGRAM, { name: 'readme', body: 'text' }]);

const newHome = () => {
  process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'hb-home-'));
  return path.join(storeDir(), 'tools');
};
const pinned = (bytes, asset = 'tool.tar.gz') => ({
  version: '1.0.0', repo: 'fixture/tool', tag: 'v1.0.0', assets: { [plat]: { name: asset, sha256: sha256(bytes) } }, bin: { [plat]: 'tool' },
});
const answer = (bytes) => ({ ok: true, status: 200, arrayBuffer: async () => Uint8Array.from(bytes).buffer });
const serve = (bytes) => { globalThis.fetch = async () => answer(bytes); };
const put = (file, body = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body); };
// A folder without an active release: engineReport then lists every engine program as in use.
const newProject = () => fs.mkdtempSync(path.join(TEST_TMP, 'project-'));

// The first archive stops in the middle; the second lists well and breaks off only while it is unpacked, at a name no
// file system takes, when the program is out already.
const BROKEN = {
  'cut off behind the program': WHOLE.subarray(0, WHOLE.length - 20),
  'unpacking stops behind the program': tarGz([PROGRAM, { name: '././@LongLink', type: 'L', body: `${'x'.repeat(300)}\0` }, { name: 'x'.repeat(99), body: 'text' }]),
};
for (const [what, bytes] of Object.entries(BROKEN)) {
  test(`AC 1: an installation that breaks off counts as not installed, and the next one succeeds: ${what}`, async () => {
    const tools = newHome();
    serve(bytes);
    await assert.rejects(installTool('demo', pinned(bytes)), /tar/);
    assert.equal(toolInstalled('demo', pinned(bytes)), false, 'the broken installation does not count as installed');
    assert.deepEqual(fs.readdirSync(tools), [], 'neither a version folder nor a working folder is left');

    serve(WHOLE);
    const bin = await installTool('demo', pinned(WHOLE));
    assert.equal(fs.readFileSync(bin, 'utf8'), PROGRAM.body);
    assert.deepEqual(fs.readdirSync(path.dirname(bin)).sort(), ['readme', 'tool'], 'the archive itself is gone');
    assert.deepEqual(fs.readdirSync(tools), ['demo']);
  });
}

test('AC 2: of two installations at the same moment the second uses the program the first has put there', async () => {
  const tools = newHome();
  const bytes = Buffer.from('#!/bin/sh\n');
  const tool = pinned(bytes, 'tool');
  // Both have asked for the program and hold their download before either goes on; then one finishes after the other.
  const waiting = [];
  let bothArrived;
  const arrived = new Promise((resolve) => { bothArrived = resolve; });
  globalThis.fetch = async () => ({ ...answer(bytes), arrayBuffer: () => new Promise((resolve) => {
    if (waiting.push(() => resolve(Uint8Array.from(bytes).buffer)) === 2) bothArrived();
  }) });
  const installs = [installTool('demo', tool), installTool('demo', tool)];
  await arrived;
  waiting[0]();
  const bin = await installs[0];
  fs.utimesSync(bin, 1000, 1000);
  const first = fs.statSync(bin);

  waiting[1]();
  assert.equal(await installs[1], bin);
  const after = fs.statSync(bin);
  assert.equal(after.mtimeMs, first.mtimeMs, 'the program was not written again');
  if (process.platform !== 'win32') assert.equal(after.ino, first.ino, 'it is the same file');
  assert.deepEqual(fs.readFileSync(bin), bytes);
  assert.deepEqual(fs.readdirSync(tools), ['demo'], 'no working folder is left');
});

for (const [what, foreign] of [['is empty', []], ['holds only a foreign file', ['foreign']]]) {
  test(`AC 3: a version folder without the program is replaced when it ${what}`, async () => {
    const tools = newHome();
    const tool = pinned(WHOLE);
    const dir = path.dirname(toolPath('demo', tool));
    fs.mkdirSync(dir, { recursive: true });
    for (const name of foreign) put(path.join(dir, name));
    serve(WHOLE);
    assert.equal(await installTool('demo', tool), path.join(dir, 'tool'));
    assert.deepEqual(fs.readdirSync(dir).sort(), ['readme', 'tool']);
    assert.deepEqual(fs.readdirSync(tools), ['demo'], 'no working folder is left');
  });
}

test('AC 3: a program another hb puts there just before the old folder is moved away stays', async (t) => {
  const tools = newHome();
  const tool = pinned(WHOLE);
  const bin = toolPath('demo', tool);
  const dir = path.dirname(bin);
  put(path.join(dir, 'foreign'));
  serve(WHOLE);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === dir) put(bin, 'the program of the other hb');
    return rename(from, to);
  });
  assert.equal(await installTool('demo', tool), bin);
  assert.equal(fs.readFileSync(bin, 'utf8'), 'the program of the other hb');
  assert.deepEqual(fs.readdirSync(tools), ['demo']);
});

test('AC 4: a working folder a killed process left goes away after a day and is never an engine version', async () => {
  const tools = newHome();
  const [old, fresh] = ['.installing-old', '.installing-fresh'].map((name) => path.join(tools, name));
  for (const dir of [old, fresh]) put(path.join(dir, 'new', 'tool'), 'half a prog');
  const twoDaysAgo = Date.now() / 1000 - 2 * 24 * 3600;
  fs.utimesSync(old, twoDaysAgo, twoDaysAgo);
  serve(WHOLE);
  const reported = () => engineReport(newProject(), { listings: [], verdicts: new Map(), foreign: () => false }, { homes: [] }).programs.map((p) => p.version);
  assert.deepEqual(reported(), []);
  await installTool('archon', pinned(WHOLE));
  assert.equal(fs.existsSync(old), false, 'the one two days old is removed');
  assert.equal(fs.existsSync(path.join(fresh, 'new', 'tool')), true, 'the one of this minute stays');
  assert.deepEqual(reported(), ['1.0.0'], 'only the installed engine is a version');
});
