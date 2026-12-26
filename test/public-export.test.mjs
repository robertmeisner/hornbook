import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { exportCandidate, verifyCandidate } from '../scripts/export-public-candidate.mjs';

const git = (repo, ...args) => execFileSync('git', [
  '-c', 'user.name=Export fixture', '-c', 'user.email=export@example.invalid', ...args,
], { cwd: repo, encoding: 'utf8', windowsHide: true });
const put = (repo, name, value) => {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), value);
};
const files = {
  'visible.txt': 'committed fixture\n',
  '.gitattributes': 'visible.txt export-ignore\n',
  '.harness/ledger.json': '{"fixture":true}\n',
  'tasks/fixture.md': 'tracked fixture\n',
  'docs/costs.md': 'protected fixture\n',
  'nested/costs.md': 'included fixture\n',
  'run.sh': '#!/bin/sh\nexit 0\n',
  'space ü\tline\n.txt': 'unusual name\n',
  'binary.bin': Buffer.from([0, 255, 1, 128, 10]),
};
let root, base, commit;
test.beforeEach(() => {
  if (root) return;
  root = fs.mkdtempSync(path.join(TEST_TMP, 'public-export-'));
  base = path.join(root, 'base');
  fs.mkdirSync(base);
  git(base, 'init', '-q', '-b', 'main');
  for (const [name, body] of Object.entries(files)) put(base, name, body);
  git(base, 'add', '-A');
  git(base, 'update-index', '--chmod=+x', '--', 'run.sh');
  git(base, 'commit', '-qm', 'Fixture source');
  commit = git(base, 'rev-parse', 'HEAD').trim();
});
test.after(() => {
  if (root) removeFolder(root);
  if (process.platform === 'win32') assert.equal(root, undefined, 'Skipped export tests must not create a fixture');
});

let sequence = 0;
const freshRepo = () => {
  const repo = path.join(root, 'repo-' + ++sequence);
  fs.cpSync(base, repo, { recursive: true });
  return repo;
};
const destination = () => path.join(root, 'candidate-' + ++sequence);
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const script = fileURLToPath(new URL('../scripts/export-public-candidate.mjs', import.meta.url));
const linuxModes = { skip: process.platform === 'win32' && 'The task acceptance environment uses Linux Git executable modes and symlinks.' };
function addEntry(repo, mode, name, body) {
  const oid = mode === '160000' ? commit : execFileSync('git', ['hash-object', '-w', '--stdin'], {
    cwd: repo, input: body, encoding: 'utf8', windowsHide: true,
  }).trim();
  git(repo, 'update-index', '--add', '--cacheinfo', mode + ',' + oid + ',' + name);
}
const save = (repo) => {
  git(repo, 'commit', '-qm', 'Fixture entry');
  return git(repo, 'rev-parse', 'HEAD').trim();
};

test('exports the committed tree with only the exact protected path excluded, repeatably', linuxModes, () => {
  const repo = freshRepo();
  put(repo, 'visible.txt', 'dirty fixture\n');
  put(repo, 'docs/costs.md', 'dirty protected fixture\n');
  put(repo, 'untracked.txt', 'outside the committed tree\n');
  const before = fs.readFileSync(path.join(repo, 'docs/costs.md'));
  const first = destination();
  const second = destination();
  const a = exportCandidate(repo, commit, first);
  const b = exportCandidate(repo, commit, second);
  assert.equal(a.manifestSha256, b.manifestSha256);
  assert.deepEqual(fs.readFileSync(path.join(first, 'manifest.json')), fs.readFileSync(path.join(second, 'manifest.json')));
  const manifest = JSON.parse(fs.readFileSync(path.join(first, 'manifest.json')));
  assert.equal(manifest.sourceCommit, commit);
  assert.deepEqual(manifest.exclusions, [{ path: 'docs/costs.md', reason: 'protected development cost report', present: true }]);
  assert.deepEqual(manifest.entries.map((e) => e.path).sort(), Object.keys(files).filter((p) => p !== 'docs/costs.md').sort());
  for (const entry of manifest.entries) {
    assert.equal(entry.sha256, sha(files[entry.path]));
    assert.deepEqual(fs.readFileSync(path.join(first, 'tree', entry.path)), Buffer.from(files[entry.path]));
    assert.deepEqual(fs.readFileSync(path.join(second, 'tree', entry.path)), Buffer.from(files[entry.path]));
  }
  assert.equal(manifest.entries.find((e) => e.path === 'run.sh').mode, '100755');
  assert.equal(fs.existsSync(path.join(first, 'tree', '.git')), false);
  assert.equal(fs.existsSync(path.join(first, 'tree', 'untracked.txt')), false);
  assert.equal(fs.existsSync(path.join(first, 'tree', 'docs/costs.md')), false);
  assert.deepEqual(fs.readFileSync(path.join(repo, 'docs/costs.md')), before);
  assert.equal(git(repo, 'rev-parse', 'HEAD:docs/costs.md').trim(), git(base, 'rev-parse', 'HEAD:docs/costs.md').trim());
  assert.equal(verifyCandidate(first, a.manifestSha256).verified, true);
});

test('verification detects changed bytes, omissions, additions, empty directories, mode and manifest changes', linuxModes, () => {
  const original = destination();
  const exported = exportCandidate(base, commit, original);
  const mutations = [
    (dir) => put(dir, 'tree/visible.txt', 'changed fixture'),
    (dir) => fs.unlinkSync(path.join(dir, 'tree/visible.txt')),
    (dir) => put(dir, 'tree/extra.txt', 'extra fixture'),
    (dir) => fs.mkdirSync(path.join(dir, 'tree/empty')),
    (dir) => fs.appendFileSync(path.join(dir, 'manifest.json'), ' '),
  ];
  if (process.platform !== 'win32') mutations.push((dir) => fs.chmodSync(path.join(dir, 'tree/visible.txt'), 0o755));
  for (const mutate of mutations) {
    const copy = destination();
    fs.cpSync(original, copy, { recursive: true });
    mutate(copy);
    assert.throws(() => verifyCandidate(copy, exported.manifestSha256));
  }
  assert.throws(() => verifyCandidate(original), /manifest digest/);
});

test('safe committed links remain links and resolve only inside the exported tree', {
  skip: process.platform === 'win32' && 'Creating symlinks needs Windows privileges; the task acceptance environment is Linux.',
}, () => {
  const repo = freshRepo();
  addEntry(repo, '120000', 'file-link', 'visible.txt');
  addEntry(repo, '120000', 'chain-link', 'file-link');
  addEntry(repo, '120000', 'directory-link', 'nested');
  const source = save(repo);
  const dir = destination();
  const result = exportCandidate(repo, source, dir);
  assert.equal(fs.readlinkSync(path.join(dir, 'tree/file-link')), 'visible.txt');
  assert.equal(fs.readlinkSync(path.join(dir, 'tree/chain-link')), 'file-link');
  assert.equal(fs.readFileSync(path.join(dir, 'tree/directory-link/costs.md'), 'utf8'), files['nested/costs.md']);
  assert.equal(verifyCandidate(dir, result.manifestSha256).verified, true);
  fs.unlinkSync(path.join(dir, 'tree/file-link'));
  fs.symlinkSync('../outside', path.join(dir, 'tree/file-link'));
  assert.throws(() => verifyCandidate(dir, result.manifestSha256), /changed/);
});

test('unsafe links and unsupported entries are rejected before creating a candidate', linuxModes, () => {
  const variants = [
    [['120000', 'link', '/outside']],
    [['120000', 'link', '../outside']],
    [['120000', 'link', 'C:/outside']],
    [['120000', 'link', 'missing']],
    [['120000', 'link', 'missing/../visible.txt']],
    [['120000', 'link', 'docs/costs.md']],
    [['120000', 'link', 'other'], ['120000', 'other', 'link']],
    [['120000', 'directory-link', 'nested'], ['120000', 'link', 'directory-link/../../outside']],
    [['160000', 'submodule', '']],
  ];
  for (const entries of variants) {
    const repo = freshRepo();
    for (const entry of entries) addEntry(repo, ...entry);
    const source = save(repo);
    const dir = destination();
    assert.throws(() => exportCandidate(repo, source, dir), /unsafe|unsupported/);
    assert.equal(fs.existsSync(dir), false);
  }
});

test('verification never follows a changed candidate link outside the tree', {
  skip: process.platform === 'win32' && 'Creating symlinks needs Windows privileges; the task acceptance environment is Linux.',
}, () => {
  const dir = destination();
  const result = exportCandidate(base, commit, dir);
  const outside = path.join(root, 'outside');
  fs.writeFileSync(outside, 'outside fixture');
  fs.unlinkSync(path.join(dir, 'tree/visible.txt'));
  fs.symlinkSync(outside, path.join(dir, 'tree/visible.txt'));
  assert.throws(() => verifyCandidate(dir, result.manifestSha256), /changed/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside fixture');
  fs.unlinkSync(path.join(dir, 'manifest.json'));
  fs.symlinkSync(outside, path.join(dir, 'manifest.json'));
  assert.throws(() => verifyCandidate(dir, result.manifestSha256), /regular file/);
});

test('requires an explicit commit and a new destination, and the CLI exports and verifies', linuxModes, () => {
  const dir = destination();
  fs.mkdirSync(dir);
  put(dir, 'keep', 'owned elsewhere');
  assert.throws(() => exportCandidate(base, commit, dir), /exist/);
  assert.equal(fs.readFileSync(path.join(dir, 'keep'), 'utf8'), 'owned elsewhere');
  assert.throws(() => exportCandidate(base, '', destination()), /explicit/);
  assert.throws(() => exportCandidate(base, 'not-a-commit', destination()), /commit/);
  const candidate = destination();
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: base, encoding: 'utf8', windowsHide: true,
  });
  const exported = run('export', commit, candidate);
  assert.equal(exported.status, 0, exported.stderr);
  const result = JSON.parse(exported.stdout);
  const verified = run('verify', candidate, result.manifestSha256);
  assert.equal(verified.status, 0, verified.stderr);
  assert.equal(JSON.parse(verified.stdout).verified, true);
  assert.equal(run('verify', candidate).status, 1);
});
test('reads the named original commit even when a local replacement is configured', linuxModes, () => {
  const repo = freshRepo();
  put(repo, 'visible.txt', 'replacement fixture\n');
  git(repo, 'add', 'visible.txt');
  const replacement = save(repo);
  git(repo, 'replace', commit, replacement);
  const dir = destination();
  exportCandidate(repo, commit, dir);
  assert.equal(fs.readFileSync(path.join(dir, 'tree/visible.txt'), 'utf8'), files['visible.txt']);
});

test('records the same exclusion policy when the protected path is absent from the commit', linuxModes, () => {
  const repo = freshRepo();
  git(repo, 'update-index', '--force-remove', 'docs/costs.md');
  const source = save(repo);
  const dir = destination();
  const result = exportCandidate(repo, source, dir);
  assert.deepEqual(result.exclusions, [{ path: 'docs/costs.md', reason: 'protected development cost report', present: false }]);
  assert.equal(verifyCandidate(dir, result.manifestSha256).verified, true);
});

test('refuses a committed empty subtree before creating the candidate', linuxModes, () => {
  const repo = freshRepo();
  const input = (args, body) => execFileSync('git', args, {
    cwd: repo, input: body, encoding: 'utf8', windowsHide: true,
  }).trim();
  const empty = input(['mktree'], '');
  const tree = input(['mktree'], git(repo, 'ls-tree', commit) + '040000 tree ' + empty + '\tempty\n');
  const source = input([
    '-c', 'user.name=Export fixture', '-c', 'user.email=export@example.invalid',
    'commit-tree', tree, '-p', commit, '-m', 'Fixture empty subtree',
  ], '');
  const dir = destination();
  assert.throws(() => exportCandidate(repo, source, dir), /unsupported.*empty/);
  assert.equal(fs.existsSync(dir), false);
});