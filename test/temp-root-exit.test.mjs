// DH-2918: what a temporary folder that cannot be removed does to a test file that has ended (test/temp-root.mjs).
// Each case starts a small test file that names its system and makes the removal fail without the waits, so no folder is really held;
// with the code 'free' the removal is the real one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const FILE = path.join(TEST_TMP, 'held.mjs');
fs.writeFileSync(FILE, `import fs from 'node:fs';
import test from 'node:test';
import { TEST_TMP } from ${JSON.stringify(new URL('./temp-root.mjs', import.meta.url).href)};
const [platform, code, result] = process.argv.slice(2);
Object.defineProperty(process, 'platform', { value: platform });
if (code !== 'free') fs.rmSync = (folder) => { throw Object.assign(new Error(code + ', cannot remove ' + folder), { code }); };
Atomics.wait = () => 'timed-out';
test('a case', () => { console.log('folder ' + TEST_TMP); if (result === 'fails') throw new Error('the case failed'); });
`);

// Runs the small file and returns { status, stderr, folder }. Its folder lies in this file's own, which is removed.
function ended(platform, code, result = 'passes') {
  const env = { ...process.env, HB_TEST_TMP: TEST_TMP };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [FILE, platform, code, result], { env, encoding: 'utf8', windowsHide: true });
  const folder = /folder (.+)/.exec(r.stdout)?.[1].trim();
  assert.ok(folder, `the small test file did not run:\n${r.stdout}\n${r.stderr}`);
  return { status: r.status, stderr: r.stderr, folder };
}

test('a test file works in a folder with a space in its name, which is gone when the file has ended by itself', () => {
  const r = ended(process.platform, 'free');
  assert.equal(r.status, 0, r.stderr);
  assert.match(path.basename(r.folder), /^held /);
  assert.ok(!fs.existsSync(r.folder), r.folder);
});

test('Windows: a passed test file stays passed when its folder is still held, and one line names the folder', () => {
  for (const code of ['EPERM', 'EBUSY', 'ENOTEMPTY']) {
    const r = ended('win32', code);
    assert.equal(r.status, 0, `${code}: ${r.stderr}`);
    assert.equal(r.stderr, `cannot remove the temporary folder ${r.folder}: ${code}\n`);
  }
});

test('Windows: a failed test file still fails when its folder is still held', () => {
  const r = ended('win32', 'EPERM', 'fails');
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr, `cannot remove the temporary folder ${r.folder}: EPERM\n`);
});

test('any other error on Windows, and a held folder on Linux and macOS, fails a passed test file', () => {
  for (const [platform, code] of [['win32', 'EIO'], ['linux', 'EPERM'], ['darwin', 'EPERM']]) {
    const r = ended(platform, code);
    assert.notEqual(r.status, 0, `${platform} ${code}`);
    assert.match(r.stderr, new RegExp(`Error: ${code}, cannot remove `), `${platform} ${code}`);
  }
});
