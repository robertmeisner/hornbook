// A script a person or an agent starts by hand gives its real answer when its path goes through a link (DH-2726).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const dir = fs.mkdtempSync(path.join(TEST_TMP, 'scripts-through-link-'));
const link = path.join(dir, 'linked');
fs.symlinkSync(root, link, 'junction');
test.after(() => { fs.unlinkSync(link); fs.rmdirSync(dir); });

const start = (...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8', windowsHide: true });
  return { status, stdout, stderr };
};
const scripts = [
  'scripts/scan-private-material.mjs',
  'scripts/verify-release.mjs',
  'components/hb-read-guard/skills/hb-delegate/delegate.mjs',
];

for (const script of scripts) {
  test(`${path.basename(script)} started through a link answers as it does when started directly`, () => {
    const direct = start(path.join(root, script));
    assert.notEqual(direct.status, 0);
    assert.notEqual(direct.stderr, '');
    assert.deepEqual(start(path.join(link, script)), direct);
  });
}

test('importing the scripts starts nothing, even when the started path does not exist', () => {
  const load = scripts.map(script => `await import(${JSON.stringify(pathToFileURL(path.join(root, script)).href)});`).join('\n');
  assert.deepEqual(start('--input-type=module', '-e', load, 'missing.mjs'), { status: 0, stdout: '', stderr: '' });
});
