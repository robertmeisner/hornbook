import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ownershipOverlap } from '../components/backlog/task.mjs';
import test from 'node:test';
import { advance, fixtures, git, ledgerTip, makeReady, refine, run, setup, snapshot, task } from './backlog-helpers.mjs';

test('ownership comparison folds Windows aliases but keeps Linux case-sensitive', () => {
  assert.equal(ownershipOverlap(['PACKAGE.JSON'], ['package.json'], ['package.json'], 'win32').blocking.length, 1);
  // DH-1356: the same source file blocks and the same documentation file is shared, in either spelling on Windows.
  assert.equal(ownershipOverlap(['SRC/FOO.MJS'], ['src/foo.mjs'], [], 'win32').blocking.length, 1);
  assert.equal(ownershipOverlap(['DOCS/FOO.MD'], ['docs/foo.md'], [], 'win32').shared.length, 1);
  assert.deepEqual(ownershipOverlap(['SRC/FOO.MJS'], ['src/foo.mjs'], [], 'linux'), { blocking: [], shared: [] });
});

test('current ownership reports clear, shared and blocked paths without changing claims or ledger', () => {
  const { project, remote } = setup(2);
  refine(project, 'DH-1', 'claude:coord', { path: "'src/own.mjs'\n  - 'package.json'" });
  refine(project, 'DH-2', 'claude:coord', { path: "'src/shared.mjs'\n  - 'docs/shared.md'\n  - 'src/held/'\n  - 'harness.json'\n  - 'art/a.csv'\n  - 'docs/a.md'\n  - 'book/'" });
  for (const id of ['DH-1', 'DH-2']) makeReady(project, id);
  task(project, ['claim', 'DH-2'], { as: 'codex:b' });
  task(project, ['start-hold', 'DH-1', '--reason', 'planning'], { as: 'claude:coord' });
  const state = () => {
    const { stage, startHold, groomHold, claim } = task(project, ['status', 'DH-1', '--json']);
    return { ledger: ledgerTip(remote), stage, startHold, groomHold, claim, claims: task(project, ['who', '--json']).claims };
  };
  const ready = state();
  assert.equal(ready.stage, 'READY');
  assert.equal(ready.startHold.reason, 'planning');
  const plan = ['path-ownership', 'DH-1', 'art/a.csv', 'docs/a.md', 'book/p.txt', 'free.txt'];
  const preview = task(project, [...plan, '--prospective', '--json'], { cli: true });
  assert.deepEqual([preview.advisory, preview.prospective, preview.ledger, preview.task, preview.stage], [true, true, ready.ledger, 'DH-1', 'READY']);
  assert.deepEqual(preview.paths.map(({ path, status, holders }) => [path, status, holders]), [
    ['art/a.csv', 'blocked', [{ task: 'DH-2', path: 'art/a.csv', status: 'blocked' }]],
    ['docs/a.md', 'shared', [{ task: 'DH-2', path: 'docs/a.md', status: 'shared' }]],
    ['book/p.txt', 'blocked', [{ task: 'DH-2', path: 'book/', status: 'blocked' }]],
    ['free.txt', 'clear', []],
  ]);
  assert.equal(task(project, [...plan, '--prospective'], { cli: true }),
    `Advisory preview for DH-1 (READY) at ${ready.ledger}\nart/a.csv: blocked DH-2:blocked art/a.csv\ndocs/a.md: shared DH-2:shared docs/a.md\nbook/p.txt: blocked DH-2:blocked book/\nfree.txt: clear\n`);
  assert.deepEqual(state(), ready);
  assert.match(task(project, plan, { fail: true }), /cannot find an active path claim for DH-1.*--prospective/);
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.symlinkSync(project, path.join(project, 'src', 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  const linked = run(project, [...plan, 'src/alias/package.json', '--prospective', '--json']);
  assert.equal(linked.status, 1);
  assert.match(linked.stderr, /symlink or junction: src\/alias\/package.json/);
  assert.equal(linked.stdout, '');
  task(project, ['start-hold', 'DH-1', '--clear', '--reason', 'planned'], { as: 'claude:coord' });
  task(project, ['claim', 'DH-1'], { as: 'codex:a' });
  assert.match(task(project, [...plan, '--prospective'], { fail: true }), /unclaimed/);
  const before = git(project, 'rev-parse', 'origin/hb/backlog');
  const claims = task(project, ['who', '--json']).claims;
  const res = task(project, ['path-ownership', 'DH-1', 'src/free.mjs', 'docs/shared.md', 'src/held/inner.mjs', 'package-lock.json', 'package.json', 'harness.json', 'src/shared.mjs', '--json']);
  assert.equal(res.ledger, before);
  assert.equal(res.advisory, true);
  assert.deepEqual(res.paths.map(({ path, status }) => [path, status]), [
    ['src/free.mjs', 'clear'], ['docs/shared.md', 'shared'], ['src/held/inner.mjs', 'blocked'], ['package-lock.json', 'clear'], ['package.json', 'clear'], ['harness.json', 'blocked'],
    // DH-1356: a source file another claim holds exactly is blocked.
    ['src/shared.mjs', 'blocked'],
  ]);
  assert.deepEqual(res.paths[1].holders, [{ task: 'DH-2', status: 'shared' }]);
  assert.deepEqual(res.paths[2].holders, [{ task: 'DH-2', status: 'blocked' }]);
  assert.deepEqual(res.paths[6].holders, [{ task: 'DH-2', status: 'blocked' }]);
  assert.equal(res.paths[3].reason, null);
  assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), before);
  assert.deepEqual(task(project, ['who', '--json']).claims, claims);
  // AC 2: a folder path is accepted in every spelling and shown normalised; '.' names the repository root.
  for (const spelling of ['src/held', 'src/held/', './src/held', './src/held/']) {
    const folder = task(project, ['path-ownership', 'DH-1', spelling, '--json']);
    assert.deepEqual(folder.paths.map(({ path, status }) => [path, status]), [['src/held', 'blocked']], spelling);
    assert.equal(task(project, ['path-ownership', 'DH-1', spelling]), `src/held: blocked DH-2:blocked\n`, spelling);
  }
  for (const spelling of ['.', './']) {
    const root = task(project, ['path-ownership', 'DH-1', spelling, '--json']);
    assert.deepEqual(root.paths.map(({ path, status }) => [path, status]), [['.', 'blocked']], spelling);
    assert.equal(task(project, ['path-ownership', 'DH-1', spelling]), `.: blocked DH-2:blocked\n`, spelling);
  }
  const message = "path-ownership needs repository-relative paths: a file or folder path, or '.' for the repository root; no absolute path, drive letter, '.' or '..' segment, backslash, wildcard or empty segment";
  for (const bad of [[''], ['/absolute'], ['C:/x'], ['src\\a.mjs'], ['src/*.mjs'], ['../outside'], ['src/./a.mjs'], ['src//a.mjs']]) {
    const refused = run(project, ['path-ownership', 'DH-1', ...bad, '--json']);
    assert.equal(refused.status, 1, JSON.stringify(bad));
    assert.equal(refused.stderr, `task: ${message}\n`, JSON.stringify(bad));
  }
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--no-fetch']).status, 0);
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--ref', before]).status, 0);
  const alias = run(project, ['path-ownership', 'DH-1', 'src/alias/package.json', '--json']);
  assert.notEqual(alias.status, 0);
  assert.match(alias.stderr, /symlink|junction/i);
  fs.unlinkSync(path.join(project, 'src', 'alias'));
  fs.symlinkSync(path.dirname(project), path.join(project, 'src', 'outside'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/outside/file.mjs', '--json']).status, 0);
  fs.unlinkSync(path.join(project, 'src', 'outside'));
  fs.symlinkSync(project, path.join(project, 'src', 'held'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--json']).status, 0, 'a holder alias makes ownership unknown');
  fs.unlinkSync(path.join(project, 'src', 'held'));
  if (process.platform === 'win32') {
    const folded = task(project, ['path-ownership', 'DH-1', 'PACKAGE-LOCK.JSON', 'SRC/SHARED.MJS', 'DOCS/SHARED.MD', '--json']);
    assert.deepEqual(folded.paths.map((p) => p.status), ['clear', 'blocked', 'shared']);
    assert.notEqual(run(project, ['path-ownership', 'DH-1', 'package.json:stream', '--json']).status, 0);
  }
  advance(project, 'DH-1', 'VERIFY');
  const verifyTip = git(project, 'rev-parse', 'origin/hb/backlog');
  const verify = task(project, ['path-ownership', 'DH-1', 'src/free.mjs', 'docs/shared.md', 'src/held/inner.mjs', 'src/shared.mjs', '--json'], { cli: true });
  assert.deepEqual(verify.paths.map((p) => p.status), ['clear', 'shared', 'blocked', 'blocked']);
  assert.equal(task(project, ['path-ownership', 'DH-1', 'src/free.mjs', 'docs/shared.md', 'src/held/inner.mjs', 'src/shared.mjs'], { cli: true }),
    'src/free.mjs: clear\ndocs/shared.md: shared DH-2:shared\nsrc/held/inner.mjs: blocked DH-2:blocked\nsrc/shared.mjs: blocked DH-2:blocked\n');
  assert.equal(git(project, 'rev-parse', 'origin/hb/backlog'), verifyTip);
  advance(project, 'DH-2', 'VERIFY');
  assert.equal(task(project, ['path-ownership', 'DH-1', 'src/held/inner.mjs', '--json']).paths[0].status, 'clear');
  git(project, 'remote', 'set-url', 'origin', '/nonexistent/hb-path-ownership');
  assert.notEqual(run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--json'], { env: { HB_FETCH_WINDOW: '9999' } }).status, 0);
});

test('ownership refuses a released VERIFY claim and retained ACCEPTANCE or DONE claims', () => {
  for (const stage of ['VERIFY', 'ACCEPTANCE', 'DONE']) {
    const { project } = fixtures.at(stage);
    if (stage === 'VERIFY') task(project, ['release', 'DH-1', '--reason', 'finished'], { as: 'codex:w1' });
    const result = run(project, ['path-ownership', 'DH-1', 'src/x.txt', '--json'], { cli: true });
    assert.equal(result.status, 1, stage);
    assert.match(result.stderr, /cannot find an active path claim for DH-1/, stage);
  }
});

test('the repository root is clear when only the requested task holds paths', () => {
  const { project } = setup(1);
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:a' });
  const res = task(project, ['path-ownership', 'DH-1', '.', './', '--json']);
  assert.deepEqual(res.paths.map(({ path, status }) => [path, status]), [['.', 'clear'], ['.', 'clear']]);
  assert.equal(task(project, ['path-ownership', 'DH-1', '.']), '.: clear\n');
});

// DH-1121: DH-1 holds src/own.mjs; each case claims DH-2 on src/held/ and one more path, given the project folder.
const siblingCase = (extra) => {
  const { project } = snapshot('DH-1121 DH-1 claimed', () => {
    const p = setup(2);
    refine(p.project, 'DH-1', 'claude:coord', { path: "'src/own.mjs'" });
    makeReady(p.project, 'DH-1');
    task(p.project, ['claim', 'DH-1'], { as: 'codex:a' });
    return p;
  });
  refine(project, 'DH-2', 'claude:coord', { path: `'src/held/'\n  - '${extra(fs.realpathSync(project))}'` });
  makeReady(project, 'DH-2');
  task(project, ['claim', 'DH-2'], { as: 'codex:b' });
  return project;
};

test('a claimed path outside the repository is not compared and is listed only for its own task', () => {
  const project = siblingCase(() => '../sibling/manifest.json');
  const res = task(project, ['path-ownership', 'DH-1', 'src/free.mjs', 'src/held/inner.mjs', '--json']);
  assert.deepEqual(res.paths.map(({ path, status, holders }) => [path, status, holders]), [
    ['src/free.mjs', 'clear', []], ['src/held/inner.mjs', 'blocked', [{ task: 'DH-2', status: 'blocked' }]],
  ]);
  assert.deepEqual(res.outside, []);
  assert.equal(task(project, ['path-ownership', 'DH-1', 'src/free.mjs', 'src/held/inner.mjs']), 'src/free.mjs: clear\nsrc/held/inner.mjs: blocked DH-2:blocked\n');
  const own = task(project, ['path-ownership', 'DH-2', 'src/free.mjs', '--json']);
  assert.deepEqual(own.paths.map(({ path, status }) => [path, status]), [['src/free.mjs', 'clear']]);
  assert.deepEqual(own.outside, ['../sibling/manifest.json']);
  assert.equal(task(project, ['path-ownership', 'DH-2', 'src/free.mjs']), 'src/free.mjs: clear\nnote: ../sibling/manifest.json is outside the repository and is not compared\n');
  // A wildcard entry is classified by the folder before its first wildcard segment.
  const wild = siblingCase(() => '../sibling/*.json');
  assert.deepEqual(task(wild, ['path-ownership', 'DH-1', 'src/held/inner.mjs', '--json']).paths.map((p) => p.status), ['blocked']);
  assert.deepEqual(task(wild, ['path-ownership', 'DH-2', 'src/free.mjs', '--json']).outside, ['../sibling/*.json']);
});

test('a claimed path that leads back into the repository still makes ownership unknown', () => {
  const unknown = (project, label) => {
    const res = run(project, ['path-ownership', 'DH-1', 'src/free.mjs', '--json']);
    assert.equal(res.status, 1, label);
    assert.match(res.stderr, /cannot resolve path/, label);
  };
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  unknown(siblingCase((root) => `../${path.basename(root)}/src/held/`), 'through .. and the project folder');
  unknown(siblingCase(() => '../*/package.json'), 'through .. and a wildcard that can match the project folder');
  const viaLink = siblingCase(() => '../hb-dh1121-alias/src/held/');
  const alias = path.join(path.dirname(fs.realpathSync(viaLink)), 'hb-dh1121-alias');
  fs.symlinkSync(fs.realpathSync(viaLink), alias, kind);
  try { unknown(viaLink, 'through a link beside the project folder'); } finally { fs.unlinkSync(alias); }
  // A link inside the repository is followed before the '..' after it, also while the named file does not exist.
  const back = siblingCase(() => 'ln/../../x');
  fs.mkdirSync(path.join(back, 'deep', 'dir'), { recursive: true });
  fs.symlinkSync(path.join(fs.realpathSync(back), 'deep', 'dir'), path.join(back, 'ln'), kind);
  try { unknown(back, 'through a link and ..'); } finally { fs.unlinkSync(path.join(back, 'ln')); }
});
