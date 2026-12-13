// DH-712: a failed validation says why, and a failed upgrade changes no tracked project file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { PROVIDER_CLI } from '../src/provider-cli.mjs';
import { formatUpgrade, upgrade } from '../src/upgrade.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const OLD_IGNORE = 'build/\nreleases/\n';

// A committed project whose tracked .harness/.gitignore lacks `replaced/`, which buildRelease adds.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'project-'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  writeJson(path.join(dir, 'harness.json'), {
    name: 'plug', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
    components: { policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } } },
  });
  writeFile(path.join(dir, '.harness/.gitignore'), OLD_IGNORE);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'fixture');
  return dir;
}

test('a failed upgrade leaves .harness/.gitignore and every tracked file as it was', async () => {
  const dir = project();
  const failed = await upgrade(dir, { validate: () => ({ ok: false, results: [{ name: 'x', ok: false, detail: 'y' }] }) });
  assert.equal(failed.activated, false);
  assert.equal(fs.readFileSync(path.join(dir, '.harness/.gitignore'), 'utf8'), OLD_IGNORE);
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
});

// DH-1531: validateRelease is asynchronous, so upgrade reads the result its validate step promises.
test('a validation that promises a failing result refuses the upgrade and names the cause', async () => {
  const dir = project();
  const step = { name: 'claude plugin validate hb-x', ok: false, detail: 'claude is missing', cause: 'claude is missing' };
  const failed = await upgrade(dir, { validate: async () => ({ ok: false, results: [step] }) });
  assert.equal(failed.activated, false);
  assert.deepEqual(failed.failed, [step]);
  assert.match(formatUpgrade(failed), /claude is missing/);
});

test('a thrown upgrade restores .harness/.gitignore too', async () => {
  const dir = project();
  await assert.rejects(upgrade(dir, { validate: () => { throw new Error('boom'); } }), /boom/);
  assert.equal(fs.readFileSync(path.join(dir, '.harness/.gitignore'), 'utf8'), OLD_IGNORE);
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
});

test('a successful upgrade ends with replaced/ in .harness/.gitignore', async () => {
  const dir = project();
  const done = await upgrade(dir, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(done.activated, true);
  assert.match(fs.readFileSync(path.join(dir, '.harness/.gitignore'), 'utf8'), /^replaced\/$/m);
});

test('formatUpgrade prints a shared cause once with its steps, and other failures as before', () => {
  const failed = [
    { name: 'claude plugin validate a', ok: false, detail: 'C', cause: 'C' },
    { name: 'install and verify', ok: false, detail: 'drift' },
    { name: 'claude session loads plugins and hooks', ok: false, detail: 'C', cause: 'C' },
    { name: 'lonely', ok: false, detail: 'L', cause: 'L' },
  ];
  const text = formatUpgrade({ failed });
  assert.doesNotMatch(text, /lonely/);
  assert.deepEqual(text.split('\n').slice(0, 4), [
    '  FAIL C',
    '    steps: claude plugin validate a, claude session loads plugins and hooks',
    '  FAIL install and verify: drift',
    '  1 more failed',
  ]);
});

test('hb doctor and validation read the missing-program words from one file', () => {
  const src = (f) => fs.readFileSync(path.join(root, 'src', f), 'utf8');
  for (const f of ['doctor.mjs', 'validate.mjs']) assert.match(src(f), /from '\.\/provider-cli\.mjs'/);
  for (const { title, install } of Object.values(PROVIDER_CLI)) for (const f of ['doctor.mjs', 'validate.mjs']) {
    assert.ok(!src(f).includes(`'${title}'`) && !src(f).includes(`'${install}'`), `${f} repeats the shared words`);
  }
});
