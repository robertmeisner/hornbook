// DH-849: hb validate and hb install name their one folder argument when it is missing, before any project or release is
// read, and write nothing into the folder they ran in.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');

test('hb validate and hb install without a release folder print their usage line and exit 2', () => {
  const cases = [
    ['validate', [], 'hb validate <release-dir>'],
    ['validate', ['--domain'], 'hb validate --domain <folder>'],
    ['install', [], 'hb install <release-dir> [--no-activate]'],
    ['install', ['--no-activate'], 'hb install <release-dir> [--no-activate]'],
  ];
  for (const [command, extra, usage] of cases) {
    const folder = fs.mkdtempSync(path.join(TEST_TMP, `dh-849-${command}-`));
    const result = spawnSync(process.execPath, [CLI, command, ...extra], { cwd: folder, encoding: 'utf8', env: { ...process.env }, windowsHide: true });
    assert.equal(result.status, 2, `${command} ${extra.join(' ')}: ${result.stderr}`);
    assert.equal(result.stdout, '', `${command} ${extra.join(' ')}`);
    assert.equal(result.stderr, `hb: usage: ${usage}\n`, `${command} ${extra.join(' ')}`);
    assert.deepEqual(fs.readdirSync(folder), [], `${command} ${extra.join(' ')} wrote into the folder`);
  }
});
