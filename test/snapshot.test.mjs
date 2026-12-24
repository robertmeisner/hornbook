// DH-68: fixture snapshots give each test an independent copy, and every test folder lives under one root.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { clone, git, ledgerTip, makeProject, setup, snapshot, snapshotCopyError, task } from './backlog-helpers.mjs';
import { TEST_TMP, testRoot } from './temp-root.mjs';
import { gitSnapshotWarnings } from '../src/doctor.mjs';
import { gitVersion } from '../src/git-version.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const inside = (p, root) => path.relative(root, p).split(path.sep)[0] !== '..' && !path.isAbsolute(path.relative(root, p));
const rows = (p) => task(p, ['list', '--json']).tasks.map((r) => [r.id, r.stage]);

describe('fixture snapshots', () => {
  let built;
  const copy = () => snapshot('two tasks', () => (built = setup(2)));

  test('two copies of one snapshot are independent of each other and of the snapshot', () => {
    const a = copy();
    const b = copy();
    assert.notEqual(a.root, b.root);
    const before = { ledger: ledgerTip(built.remote), main: git(built.remote, 'rev-parse', 'main') };
    fs.writeFileSync(path.join(a.project, 'more.txt'), 'more\n');
    git(a.project, 'add', 'more.txt');
    git(a.project, 'commit', '-qm', 'more');
    git(a.project, 'push', '-q', 'origin', 'main');
    task(a.project, ['new', 'Task 3'], { as: 'claude:coord' });
    assert.notEqual(git(a.remote, 'rev-parse', 'main'), before.main);
    assert.notEqual(ledgerTip(a.remote), before.ledger);
    for (const other of [b, built]) {
      assert.equal(git(other.remote, 'rev-parse', 'main'), before.main);
      assert.equal(ledgerTip(other.remote), before.ledger);
      assert.deepEqual(rows(other.project).map(([id]) => id), ['DH-1', 'DH-2']);
    }
  });

  test('each copy uses its own remote and backlog worktree, and derives the same tasks and stages', () => {
    const a = copy();
    const b = copy();
    for (const c of [a, b]) {
      assert.ok(inside(git(c.project, 'remote', 'get-url', 'origin'), c.root));
      assert.ok(inside(git(path.join(c.project, 'backlog'), 'rev-parse', '--absolute-git-dir'), c.root));
      assert.deepEqual(rows(c.project), rows(built.project));
    }
    assert.ok(inside(git(path.join(built.project, 'backlog'), 'rev-parse', '--absolute-git-dir'), built.root));
  });

  test('a hidden worktree pointer is shortened without creating or truncating on open', (t) => {
    const source = copy();
    const pointer = (repo) => path.join(repo.project, 'backlog', '.git');
    const fd = fs.openSync(pointer(source), fs.constants.O_WRONLY | fs.constants.O_APPEND);
    try {
      fs.writeFileSync(fd, ' '.repeat(64));
    } finally {
      fs.closeSync(fd);
    }
    const before = fs.readFileSync(pointer(source), 'utf8');
    // Windows refuses both create and truncate opens on hidden pointers.
    const opens = t.mock.method(fs, 'openSync');
    const writes = t.mock.method(fs, 'writeFileSync');
    const target = snapshot('hidden pointer', () => source);
    const onPointer = (call) => call.arguments[0] === pointer(target);
    const flags = [
      ...opens.mock.calls.filter(onPointer).map((call) => call.arguments[1]),
      ...writes.mock.calls.filter(onPointer).map((call) => call.arguments[2]?.flag ?? 'w'),
    ];
    assert.ok(flags.length);
    for (const flag of flags) {
      const unsafe = fs.constants.O_CREAT | fs.constants.O_TRUNC;
      assert.ok(typeof flag === 'number' ? !(flag & unsafe) : ['r', 'r+'].includes(flag), `unsafe pointer open: ${flag}`);
    }
    const expected = `gitdir: ${path.join(target.project, '.git/worktrees/backlog').replaceAll('\\', '/')}\n`;
    assert.ok(expected.length < before.length);
    assert.equal(fs.readFileSync(pointer(target), 'utf8'), expected);
    assert.equal(fs.readFileSync(pointer(source), 'utf8'), before);
  });

  test('a copy leaves the original snapshot usable', () => {
    const original = setup(1);
    const copied = snapshot('original usable', () => original);
    const ledger = ledgerTip(original.remote);
    fs.writeFileSync(path.join(original.project, 'after.txt'), 'after\n');
    git(original.project, 'add', 'after.txt');
    git(original.project, 'commit', '-qm', 'after the copy');
    git(original.project, 'push', '-q', 'origin', 'main');
    assert.notEqual(git(original.remote, 'rev-parse', 'main'), git(copied.remote, 'rev-parse', 'main'));
    assert.equal(ledgerTip(original.remote), ledger);
    assert.deepEqual(rows(original.project).map(([id]) => id), ['DH-1']);
    assert.ok(inside(git(path.join(original.project, 'backlog'), 'rev-parse', '--absolute-git-dir'), original.root));
    assert.ok(inside(git(path.join(copied.project, 'backlog'), 'rev-parse', '--absolute-git-dir'), copied.root));
  });
});

describe('snapshot copy failures', () => {
  // An admin entry whose worktree folder was inside the source but is absent from the copy makes `git worktree repair` fail.
  const unrepairable = () => {
    const p = makeProject();
    const admin = path.join(p.project, '.git/worktrees/ghost');
    fs.mkdirSync(admin, { recursive: true });
    fs.writeFileSync(path.join(admin, 'gitdir'), `${path.join(p.root, 'missing', 'wt')}\n`);
    return p;
  };
  const escapes = () => {
    const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-escape-'));
    const outside = fs.mkdtempSync(path.join(TEST_TMP, 'hb-outside-'));
    const remote = path.join(outside, 'remote.git');
    git(outside, 'init', '-q', '--bare', '-b', 'main', remote);
    return { root, project: clone(root, remote, 'p') };
  };

  test('a copy Git cannot repair fails with the Git version and the snapshot folders', () => {
    assert.throws(() => snapshot('unrepairable', unrepairable), (e) => {
      assert.match(e.message, /snapshot "unrepairable" is not a self-contained copy/);
      assert.match(e.message, new RegExp(`Git ${gitVersion().replaceAll('.', '\\.')}: Git 2\\.43 was observed`));
      assert.match(e.message, /source .+, copy .+/);
      return true;
    });
  });

  test('a snapshot whose remote lies outside its root is refused', () => {
    assert.throws(() => snapshot('escapes', escapes), /lies outside the snapshot root/);
  });

  test('a copy failure names the Git version, or says it is unreadable', () => {
    const cause = new Error('worktree /copy/w still uses /source/w, outside the copy /copy');
    const known = snapshotCopyError({ name: 'x', from: '/source', to: '/copy', cause, version: '2.43.0' }).message;
    assert.match(known, /Git 2\.43\.0: Git 2\.43 was observed/);
    const unreadable = snapshotCopyError({ name: 'x', from: '/source', to: '/copy', cause, version: null }).message;
    assert.match(unreadable, /Git version unreadable/);
  });
});

describe('Git version and doctor guidance', () => {
  test('gitVersion reads the installed Git and reports an unreadable one as null', () => {
    assert.match(gitVersion(), /^\d+\.\d+/);
    const empty = fs.mkdtempSync(path.join(TEST_TMP, 'no-git-'));
    const saved = process.env.PATH;
    process.env.PATH = empty;
    try { assert.equal(gitVersion(), null); } finally { process.env.PATH = saved; }
  });

  test('doctor names the observed Git 2.43 limitation and claims no minimum', () => {
    const warning = gitSnapshotWarnings('2.43.0', ROOT).join('\n');
    assert.match(warning, /Git 2\.43 was observed/);
    assert.match(warning, /Git 2\.56 was observed to pass/);
    assert.match(warning, /No other release was measured/);
    assert.doesNotMatch(warning, /2\.35\.2/);
    assert.deepEqual(gitSnapshotWarnings('2.56.0', ROOT), []);
    assert.match(gitSnapshotWarnings(null, ROOT).join('\n'), /could not be read/);
  });

  test('doctor says nothing about the fixture tests in a project', () => {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'plain-project-'));
    for (const version of ['2.43.0', null]) assert.deepEqual(gitSnapshotWarnings(version, project), [], String(version));
  });
});

describe('test temporary root', () => {
  test('HB_TEST_TMP sets the root; unset or empty, it is ~/.dev-harness/test-tmp', () => {
    const home = path.join('h', 'home');
    assert.equal(testRoot({ HB_TEST_TMP: 'x' }, home), path.resolve('x'));
    assert.equal(testRoot({ HB_TEST_TMP: 'rel' }, home), path.resolve('rel'));
    const abs = path.resolve('abs');
    assert.equal(testRoot({ HB_TEST_TMP: abs }, home), abs);
    // A machine with no RAM-backed temporary folder (DH-1726), so these keep checking the disk root.
    assert.equal(testRoot({}, home, { platform: 'darwin' }), path.join(home, '.dev-harness', 'test-tmp'));
    assert.equal(testRoot({ HB_TEST_TMP: '' }, home, { platform: 'darwin' }), path.join(home, '.dev-harness', 'test-tmp'));
  });

  test('a relative HB_TEST_TMP is resolved and written back, so a later working folder sees the same root', () => {
    const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'rel-'));
    const env = { ...process.env, HB_TEST_TMP: 'rel' };
    delete env.NODE_TEST_CONTEXT;
    const script = `const m = await import(${JSON.stringify(new URL('./temp-root.mjs', import.meta.url).href)});
process.chdir(${JSON.stringify(os.tmpdir())});
console.log('ROOT ' + JSON.stringify({ env: process.env.HB_TEST_TMP, tmp: m.TEST_TMP }));`;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd, env, encoding: 'utf8', windowsHide: true });
    const got = JSON.parse(out.match(/^ROOT (.*)$/m)[1]);
    assert.equal(got.env, path.join(cwd, 'rel'));
    assert.equal(path.dirname(got.tmp), got.env);
  });

  test("each test file's folder lies directly under the root", () => {
    assert.equal(path.resolve(path.dirname(TEST_TMP)), path.resolve(testRoot(process.env, os.homedir())));
  });
});
