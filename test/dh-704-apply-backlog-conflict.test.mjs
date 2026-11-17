// DH-704: hb apply looks at backlog/ before it writes anything. A non-empty folder that is not the ledger checkout is
// refused with one hb: line and no release, no ledger on origin; every other backlog/ state applies as before.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { exists, readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';

const root = path.resolve(import.meta.dirname, '..');
const HB = path.join(root, 'bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });

const template = path.join(TEST_TMP, 'template');
fs.mkdirSync(template);
git(template, 'init', '-q', '-b', 'main');
git(template, 'config', 'user.name', 'Test');
git(template, 'config', 'user.email', 'test@example.com');
writeJson(path.join(template, 'harness.json'), {
  name: 'shop-api', version: '1.0.0', agents: ['claude'], checks: { test: 'true' },
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    backlog: { kind: 'backlog', source: { type: 'local', path: path.join(root, 'components/backlog') } },
  },
});
git(template, 'add', 'harness.json');
git(template, 'commit', '-qm', 'initial');

// Each test copies the project and gets a bare origin of its own, so what origin holds is that test's doing.
const fixture = (name, change) => {
  const dir = path.join(TEST_TMP, name);
  const origin = path.join(TEST_TMP, `${name}.git`);
  fs.cpSync(template, dir, { recursive: true });
  git(TEST_TMP, 'init', '--bare', '-q', origin);
  git(dir, 'remote', 'add', 'origin', origin);
  if (change) {
    const manifest = readJson(path.join(dir, 'harness.json'));
    change(manifest);
    writeJson(path.join(dir, 'harness.json'), manifest);
  }
  return { dir, origin };
};
const board = (dir) => writeFile(path.join(dir, 'backlog/board.md'), '## APP-1: old task\n');
const apply = (dir) => applyProject(dir, { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'human:test' });
const cli = (dir) => spawnSync(process.execPath, [HB, 'apply', '--project', dir], { encoding: 'utf8', windowsHide: true });
const everything = (dir) => treeHash(dir, walk(dir).filter((f) => !f.startsWith('.git/')));
const ledgerOnOrigin = (origin) => git(TEST_TMP, 'ls-remote', origin, 'refs/heads/hb/backlog').trim();

test('a non-empty backlog/ folder is refused before anything is written, then applies once moved aside', async () => {
  const { dir, origin } = fixture('refused');
  board(dir);
  const before = everything(dir);
  await assert.rejects(apply(dir), (err) => {
    assert.ok(err.message.includes(path.join(dir, 'backlog')), err.message);
    assert.doesNotMatch(err.message, /\n/);
    assert.match(err.message, /move it aside.*hb apply.*hb task migrate/);
    return true;
  });
  assert.equal(exists(statePath(dir, 'active.json')), false);
  assert.equal(exists(statePath(dir, 'releases')), false);
  assert.equal(ledgerOnOrigin(origin), '');
  assert.equal(everything(dir), before);

  fs.renameSync(path.join(dir, 'backlog'), path.join(TEST_TMP, 'aside'));
  await apply(dir);
  assert.ok(readJson(statePath(dir, 'active.json')).release);
  assert.ok(exists(path.join(dir, 'backlog/.git')));
  assert.match(ledgerOnOrigin(origin), /refs\/heads\/hb\/backlog/);
});

test('without a manifest the folder is refused before hb init writes one', async () => {
  const { dir, origin } = fixture('no-manifest');
  fs.rmSync(path.join(dir, 'harness.json'));
  board(dir);
  const before = everything(dir);
  await assert.rejects(apply(dir), /exists and is not the ledger checkout; move it aside/);
  assert.equal(exists(path.join(dir, 'harness.json')), false);
  assert.equal(exists(path.join(dir, 'hornbook.json')), false);
  assert.equal(everything(dir), before);
  assert.equal(ledgerOnOrigin(origin), '');
});

test('the command line prints one hb: line and exits 1', () => {
  const { dir } = fixture('cli');
  board(dir);
  const res = cli(dir);
  assert.equal(res.status, 1);
  // The fixture holds the old file names, so hb also prints its one notice line (DH-803).
  const lines = res.stderr.trim().split('\n').filter((l) => !l.startsWith('hb: this project still uses '));
  assert.equal(lines.length, 1, res.stderr);
  assert.match(lines[0], /^hb: .*backlog.*move it aside.*hb task migrate/);
  assert.equal(exists(statePath(dir, 'active.json')), false);
});

for (const [name, change, prepare] of [
  ['an empty backlog/ folder', null, (dir) => fs.mkdirSync(path.join(dir, 'backlog'))],
  ['an existing ledger checkout', null, async (dir) => { await apply(dir); assert.ok(exists(path.join(dir, 'backlog/.git'))); }],
  ['no backlog component', (m) => { delete m.components.backlog; }, board],
  ['a disabled backlog component', (m) => { m.components.backlog.enabled = false; }, board],
]) {
  test(`${name} applies without the refusal`, async () => {
    const slug = name.replace(/\W+/g, '-');
    const { dir } = fixture(slug, change);
    await prepare(dir);
    await apply(dir);
    assert.ok(readJson(statePath(dir, 'active.json')).release);
  });
}
