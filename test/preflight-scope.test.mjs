// --preflight asks for a report and no run, so every command other than hb run refuses it before its handler starts (DH-1608).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { TEST_TMP } from './temp-root.mjs';

const CLI = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const project = fs.mkdtempSync(path.join(TEST_TMP, 'preflight-scope-'));
const home = path.join(TEST_TMP, 'home');
const git = (...args) => {
  const r = spawnSync('git', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
git('init', '-q', '-b', 'main');
fs.writeFileSync(path.join(project, 'README.md'), 'x\n');
git('add', 'README.md');
git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'start');
git('update-ref', 'refs/heads/hb/backlog', 'HEAD');

// Every file outside .git (run journals, state folders, ledger copies) and every git ref, hashed.
const snapshot = () => {
  const files = fs.readdirSync(project, { recursive: true }).filter((f) => !f.split(path.sep).includes('.git')).sort()
    .map((f) => { const p = path.join(project, f); return fs.statSync(p).isFile() ? `${f} ${createHash('sha256').update(fs.readFileSync(p)).digest('hex')}` : f; });
  return { files, refs: git('for-each-ref', '--format=%(refname) %(objectname)'), head: git('rev-parse', 'HEAD') };
};

for (const args of [['deliver', 'DH-1'], ['lane', 'prep', 'DH-1']]) {
  test(`hb ${args.join(' ')} --preflight is refused and starts, merges and records nothing`, () => {
    const before = snapshot();
    const r = spawnSync(process.execPath, [CLI, ...args, '--preflight', '--as', 'codex:worker', '--project', project],
      { encoding: 'utf8', env: { ...process.env, HB_HOME: home }, windowsHide: true });
    assert.notEqual(r.status, 0, r.stdout);
    assert.match(r.stderr, /--preflight applies only to hb run <workflow>/);
    assert.deepEqual(snapshot(), before);
  });
}
