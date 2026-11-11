// DH-79: a backlog write builds its commit with one git fast-import, resolves its git paths once per command and moves
// backlog/ to the new tip with one or two git processes. What is stored and printed stays the same.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp, { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { RECOVERY, casWrite, clearRefs, gitPath } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, makeProject, run, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COUNTER = ['--import', pathToFileURL(path.join(HERE, 'count-git.mjs')).href];
// Stops the clock of a task process at HB_TEST_NOW, so two processes write the same receipts.
const FREEZE = ['--import', `data:text/javascript,${encodeURIComponent('const T = Date.parse(process.env.HB_TEST_NOW); const D = Date; globalThis.Date = class extends D { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };')}`];
const HB_ENV = { GIT_AUTHOR_NAME: 'hb task', GIT_AUTHOR_EMAIL: 'hb@localhost', GIT_COMMITTER_NAME: 'hb task', GIT_COMMITTER_EMAIL: 'hb@localhost' };
const BUILD = ['read-tree', 'hash-object', 'update-index', 'write-tree', 'commit-tree'];

// Today's five-process build (before DH-79), kept as the reference: the commit it gives for the same base, changes,
// message and dates.
function oldBuild(repo, base, changes, message, { author, committer }) {
  const dir = tmp();
  const env = { ...process.env, ...HB_ENV, GIT_INDEX_FILE: path.join(dir, 'index'), GIT_AUTHOR_DATE: author, GIT_COMMITTER_DATE: committer };
  const g = (args, input) => execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'i18n.commitEncoding=UTF-8', ...args], { cwd: repo, env, input, encoding: 'utf8', windowsHide: true }).trim();
  g(base ? ['read-tree', base] : ['read-tree', '--empty']);
  const stored = [...changes].filter(([, c]) => c !== null);
  const inputs = stored.map(([, c], n) => { const f = path.join(dir, String(n)); fs.writeFileSync(f, c); return f; });
  const ids = stored.length ? g(['hash-object', '-w', '--no-filters', '--stdin-paths'], `${inputs.join('\n')}\n`).split('\n') : [];
  const blobs = new Map(stored.map(([p], n) => [p, ids[n]]));
  const lines = [...changes].map(([p, c]) => (c === null ? `0 ${'0'.repeat(40)}\t${p}` : `100644 ${blobs.get(p)}\t${p}`));
  if (lines.length) g(['update-index', '--index-info'], `${lines.join('\n')}\n`);
  return g(['commit-tree', g(['write-tree']), ...(base ? ['-p', base] : []), '-F', '-'], message);
}

// Runs the task program with the git counter (test/count-git.mjs) and returns its result and the git processes.
function counted(project, args, { as, env = {}, nodeArgs = [] } = {}) {
  const log = path.join(tmp(), 'git.log');
  const res = run(project, args, { as, nodeArgs: [...COUNTER, ...nodeArgs], env: { HB_TEST_GIT_LOG: log, ...env } });
  const gits = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  return { ...res, gits, cmds: gits.map((g) => g.args[0]) };
}
const ok = (r) => { assert.equal(r.status, 0, r.stderr); return r; };
const afterPush = (r) => r.gits.slice(r.cmds.lastIndexOf('push') + 1).filter((g) => g.args[0] !== 'update-ref');
const pathLookups = (r) => r.gits.filter((g) => g.args[0] === 'rev-parse' && g.args.includes('--git-path'));
const refNames = (p) => new Set(git(p, 'for-each-ref', '--format=%(refname)').split('\n').filter(Boolean));
// Refs a write may add: the ones it pushes or fetches, and the local ledger branch init creates.
const newRefs = (before, p) => [...refNames(p)].filter((r) => !before.has(r) && !/^refs\/(remotes\/origin\/hb\/|heads\/hb\/backlog$)/.test(r));
const tipOf = (p) => git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const taskFile = (project, id) => {
  const dir = path.join(project, 'backlog/tasks');
  return path.join(dir, fs.readdirSync(dir).find((f) => f.toLowerCase().startsWith(`${id.toLowerCase()} - `)));
};
const addNote = (file, line) => fs.appendFileSync(file, `\n## Implementation Notes\n\n<!-- SECTION:NOTES:BEGIN -->\n${line}\n<!-- SECTION:NOTES:END -->\n`);
// Every file of backlog/ by path, as bytes.
const checkoutFiles = (project) => {
  const dir = path.join(project, 'backlog');
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true }).filter((p) => p !== '.git' && fs.statSync(path.join(dir, p)).isFile())
    .sort().map((p) => [p, fs.readFileSync(path.join(dir, p)).toString('latin1')]));
};

// Records the git processes this process starts in `cwd` while fn runs.
function spawnsIn(cwd, fn) {
  const calls = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && options?.cwd === cwd) calls.push(args[0]);
    return original.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  try { return { result: fn(), calls }; } finally { cp.spawnSync = original; syncBuiltinESMExports(); }
}

describe('ledger commit builder', () => {
  test('each kind of write gives the commit the five-process build gives, as hb task, at the time of the call (AC1, AC2)', () => {
    const { root, remote, project } = makeProject();
    const reference = clone(root, remote, 'reference');
    // The offset commit-tree writes here with no date variable set.
    const env = { ...process.env, ...HB_ENV };
    delete env.GIT_AUTHOR_DATE;
    delete env.GIT_COMMITTER_DATE;
    const empty = execFileSync('git', ['mktree'], { cwd: reference, input: '', encoding: 'utf8', windowsHide: true }).trim();
    const zone = execFileSync('git', ['cat-file', 'commit', execFileSync('git', ['commit-tree', empty, '-m', 'zone'], { cwd: reference, env, encoding: 'utf8', windowsHide: true }).trim()], { cwd: reference, encoding: 'utf8', windowsHide: true })
      .match(/^committer .* ([+-]\d{4})$/m)[1];
    const cases = [
      ['init', [['config.yml', 'task_prefix: DH\n'], ['tasks/.keep', '']]],
      ['changed file', [['config.yml', 'task_prefix: XY\n']]],
      ['added file with spaces and non-ASCII letters', [['tasks/Zażółć gęślą jaźń.md', '# Zażółć gęślą jaźń\n']]],
      ['deletion', [['tasks/.keep', null]]],
      ['rename', [['tasks/renamed.md', '# Zażółć gęślą jaźń\n'], ['tasks/Zażółć gęślą jaźń.md', null]]],
      ['CRLF line ends', [['notes/crlf.md', 'one\r\ntwo\r\n']]],
      ['empty file', [['notes/empty.md', '']]],
      ['no file changes', []],
    ];
    let parent = null;
    // The wall clock of this machine can step back or forward during a write, so each write runs on a fixed clock: the
    // time of the call is then one known second, which the commit must carry.
    const realNow = Date.now;
    for (const [name, changes] of cases) {
      const now = realNow();
      const start = Math.floor(now / 1000);
      let commit;
      Date.now = () => now;
      try {
        ({ commit } = casWrite(project, () => ({ message: name, changes: new Map(changes), trailers: { 'Hb-Case': name } }), { trailers: { 'Hb-Actor': 'claude:test' } }));
      } finally {
        Date.now = realNow;
      }
      const end = Math.floor(now / 1000);
      const text = git(project, 'cat-file', 'commit', commit);
      const dates = {};
      for (const who of ['author', 'committer']) {
        const [, id, seconds, offset] = text.match(new RegExp(`^${who} (.*) (\\d+) ([+-]\\d{4})$`, 'm'));
        assert.equal(id, 'hb task <hb@localhost>', name);
        assert.ok(Number(seconds) >= start && Number(seconds) <= end, `${name}: ${seconds} outside ${start}..${end}`);
        assert.equal(offset, zone, name);
        dates[who] = `${seconds} ${offset}`;
      }
      assert.equal(text.match(/^parent (\S+)$/m)?.[1] ?? null, parent, name);
      git(reference, 'fetch', '-q', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
      assert.equal(oldBuild(reference, parent, new Map(changes), `${name}\n\nHb-Actor: claude:test\nHb-Case: ${name}\n`, dates), commit, name);
      parent = commit;
    }
    assert.deepEqual(git(project, 'for-each-ref', 'refs/hb').split('\n').filter(Boolean), []);
    assert.throws(() => casWrite(project, () => ({ message: 'quoted', changes: new Map([['"quoted"', 'x\n']]) })), /cannot store ledger path "\\"quoted\\""/);
  });

  test('a push rejected because another clone wrote first builds once more, on the new tip (AC3)', () => {
    const { root, remote, project } = fixtures.tasks(1);
    const other = clone(root, remote, 'other');
    let theirs = null;
    const { result, calls } = spawnsIn(project, () => casWrite(project, (base, i) => {
      if (i === 0) theirs = casWrite(other, () => ({ message: 'other', changes: new Map([['notes/other.txt', 'theirs\n']]) })).commit;
      return { message: 'mine', changes: new Map([['notes/mine.txt', 'mine\n']]) };
    }));
    assert.equal(result.attempts, 2);
    assert.deepEqual(calls.filter((c) => c === 'fast-import' || BUILD.includes(c)), ['fast-import', 'fast-import']);
    assert.equal(git(project, 'rev-parse', `${result.commit}^`), theirs);
    assert.equal(tipOf(project), result.commit);
  });
});

describe('backlog writes', () => {
  test('init, save, record, record-batch and claim build with one fast-import, add no other ref and leave backlog/ clean at the tip (AC3, AC5)', () => {
    const fresh = makeProject().project;
    const before = refNames(fresh);
    const init = ok(counted(fresh, ['init', '--prefix', 'DH'], { as: 'claude:coord' }));
    assert.deepEqual(init.cmds.filter((c) => BUILD.includes(c)), []);
    assert.equal(init.cmds.filter((c) => c === 'fast-import').length, 1);
    assert.deepEqual(newRefs(before, fresh), []);

    const { project } = fixtures.ready();
    const t = tmp();
    const head = git(project, 'rev-parse', 'origin/main');
    const taskVersion = task(project, ['show', 'DH-1', '--json']).version;
    const grill = (node) => ({ type: 'grill', task: 'DH-1', run: 'r1', node, actor: { kind: 'workflow-node', id: `archon:r1:${node}`, host: 'claude', session: 'r1', model: 'm' }, role: 'reviewer', taskVersion, findings: [] });
    addNote(taskFile(project, 'DH-1'), 'One more line.');
    const writes = [
      ['save', 'DH-1'],
      ['record', 'DH-1', 'run', '--file', writeJsonFile(t, 'run.json', { run: 'r0', head, verdict: 'pass' })],
      ['record-batch', '--file', writeJsonFile(t, 'batch.json', { receipts: ['n1', 'n2'].map(grill) })],
      ['claim', 'DH-1'],
    ];
    for (const args of writes) {
      const refs = refNames(project);
      const res = ok(counted(project, args, { as: 'claude:coord' }));
      const name = args[0];
      assert.deepEqual(res.cmds.filter((c) => BUILD.includes(c)), [], name);
      assert.equal(res.cmds.filter((c) => c === 'fast-import').length, 1, name);
      assert.deepEqual(newRefs(refs, project), [], name);
      if (name === 'save') assert.deepEqual(res.gits.filter((g) => g.args[0] === 'show' || (g.args[0] === 'rev-parse' && g.args.includes('HEAD'))), []);
      if (name !== 'record-batch') assert.ok(afterPush(res).length <= 1, `${name}: ${JSON.stringify(afterPush(res))}`);
      assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), tipOf(project), name);
      assert.equal(git(path.join(project, 'backlog'), 'status', '--porcelain'), '', name);
    }
  });

  test('every git-path lookup of a command starts one git process at most, and names the files git names (AC4)', () => {
    const { root, remote, project } = fixtures.tasks(1);
    const lookup = (p, name) => path.resolve(p, git(p, 'rev-parse', '--git-path', name));
    const names = ['info/exclude', 'hb/ledger-rewrites', 'hb/ledger-tip'];
    // A recorded rewrite: verify reads hb/ledger-rewrites and writes hb/ledger-tip.
    fs.mkdirSync(path.dirname(lookup(project, 'hb/ledger-rewrites')), { recursive: true });
    fs.appendFileSync(lookup(project, 'hb/ledger-rewrites'), `2026-11-05T00:00:00.000Z ${'1'.repeat(40)} replaced by ${'2'.repeat(40)}\n`);
    const verify = counted(project, ['verify', '--json']);
    assert.match(verify.stdout, /ledger history was rewritten/);
    assert.equal(pathLookups(verify).length, 1);
    assert.equal(fs.readFileSync(lookup(project, 'hb/ledger-tip'), 'utf8').trim(), tipOf(project));
    // A write whose fetch finds a rewritten ledger records it.
    const other = clone(root, remote, 'other');
    const old = tipOf(other);
    git(other, 'push', '-q', '-f', 'origin', `${git(other, 'commit-tree', `${old}^{tree}`, '-p', `${old}~1`, '-m', 'rewritten')}:refs/heads/hb/backlog`);
    const write = ok(counted(project, ['new', 'After the rewrite'], { as: 'claude:coord' }));
    assert.ok(pathLookups(write).length <= 1, JSON.stringify(pathLookups(write)));
    assert.match(fs.readFileSync(lookup(project, 'hb/ledger-rewrites'), 'utf8'), new RegExp(`${old} replaced by `));
    // The same files as one lookup each, in the main checkout and in a linked worktree.
    const worktree = path.join(tmp(), 'wt');
    git(project, 'worktree', 'add', '-q', '--detach', worktree);
    for (const p of [project, worktree]) {
      clearRefs();
      assert.deepEqual(names.map((n) => gitPath(p, n)), names.map((n) => lookup(p, n)), p);
    }
    clearRefs();
    run(worktree, ['verify', '--json']);
    assert.equal(fs.readFileSync(lookup(worktree, 'hb/ledger-tip'), 'utf8').trim(), tipOf(project));
  });

  test('an unsaved edit the ledger also changed keeps backlog/ where it is, with every byte and the same note (AC6)', () => {
    const { root, remote, project } = fixtures.tasks(2);
    const other = clone(root, remote, 'other');
    task(other, ['init'], { as: 'claude:other' });
    addNote(taskFile(other, 'DH-2'), 'Theirs.');
    task(other, ['save', 'DH-2'], { as: 'claude:other' });
    addNote(taskFile(project, 'DH-2'), 'Mine, not saved.');
    const dh1 = taskFile(project, 'DH-1');
    fs.writeFileSync(dh1, `${fs.readFileSync(dh1, 'utf8')}\n## Implementation Notes\n\n<!-- SECTION:NOTES:BEGIN -->\nSaved.\n<!-- SECTION:NOTES:END -->\n`.replace(/\n/g, '\r\n'));
    const head = git(path.join(project, 'backlog'), 'rev-parse', 'HEAD');
    const bytes = checkoutFiles(project);
    const res = ok(run(project, ['save', 'DH-1'], { as: 'claude:coord' }));
    const file = path.relative(path.join(project, 'backlog'), taskFile(project, 'DH-2')).replaceAll('\\', '/');
    assert.equal(res.stderr, `note: backlog/ stays at ${head.slice(0, 12)} because unsaved edits also changed on the ledger: ${file}. To update: ${RECOVERY(file)}\n`);
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), head);
    assert.deepEqual(checkoutFiles(project), bytes);
  });

  test('an unsaved edit the ledger did not change, and a saved file git sees as unchanged, keep their bytes (AC7)', () => {
    const { project } = fixtures.tasks(2);
    const dh2 = taskFile(project, 'DH-2');
    fs.writeFileSync(dh2, fs.readFileSync(dh2, 'utf8').replace(/\n/g, '\r\n').replace('Do DH-2.', 'Do DH-2, not saved.'));
    const unsaved = fs.readFileSync(dh2);
    addNote(taskFile(project, 'DH-1'), 'Saved.');
    ok(run(project, ['save', 'DH-1'], { as: 'claude:coord' }));
    assert.equal(git(path.join(project, 'backlog'), 'rev-parse', 'HEAD'), tipOf(project));
    assert.deepEqual(fs.readFileSync(dh2), unsaved);
    // CRLF under core.autocrlf=true, saved without a change.
    git(path.join(project, 'backlog'), 'config', 'core.autocrlf', 'true');
    const dh1 = taskFile(project, 'DH-1');
    fs.writeFileSync(dh1, fs.readFileSync(dh1, 'utf8').replace(/\r?\n/g, '\r\n'));
    const crlf = fs.readFileSync(dh1);
    assert.equal(ok(run(project, ['save', 'DH-1'], { as: 'claude:coord' })).stdout, 'DH-1 unchanged\n');
    assert.deepEqual(fs.readFileSync(dh1), crlf);
  });

  test('a save without the cache leaves what the same save with the cache leaves, in two git processes after the push (AC7)', () => {
    const build = () => {
      const p = setup(2);
      task(clone(p.root, p.remote, 'other'), ['new', 'From the other clone'], { as: 'claude:other' });
      return p;
    };
    const saves = ['without', 'with'].map((cache) => {
      const { project } = snapshot('dh79 other clone wrote', build);
      if (cache === 'without') fs.rmSync(path.join(commonDir(project), 'hb/cache'), { recursive: true, force: true });
      const dh1 = taskFile(project, 'DH-1');
      fs.writeFileSync(dh1, fs.readFileSync(dh1, 'utf8').replace('Do DH-1.', 'Do DH-1, edited.'));
      const res = ok(counted(project, ['save', 'DH-1'], { as: 'claude:w', nodeArgs: FREEZE, env: { HB_TEST_NOW: '2026-11-05T12:00:00.000Z' } }));
      return { res, tree: git(project, 'rev-parse', `${tipOf(project)}^{tree}`), files: checkoutFiles(project), receipts: git(project, 'diff-tree', '--no-commit-id', '--name-only', '-r', tipOf(project)) };
    });
    const [without, withCache] = saves;
    assert.match(withCache.receipts, /-draft-/);
    assert.equal(without.tree, withCache.tree);
    assert.equal(without.res.stdout, withCache.res.stdout);
    assert.deepEqual(without.files, withCache.files);
    assert.ok(afterPush(without.res).length <= 2, JSON.stringify(afterPush(without.res)));
    assert.ok(afterPush(withCache.res).length <= 1, JSON.stringify(afterPush(withCache.res)));
  });
});

test('batch creation validates all entries and writes ordered IDs in one commit', () => {
  const { project, root } = fixtures.tasks(1);
  const file = path.join(root, 'batch.json');
  const before = tipOf(project);
  for (const value of ['{', '[]', '[{"title":"valid"},{"title":" "}]', '[{"title":"x","extra":1}]', '[{"title":"x","description":null}]']) {
    fs.writeFileSync(file, value);
    assert.notEqual(run(project, ['new', '--batch', file, '--json'], { as: 'claude:coord' }).status, 0);
    assert.equal(tipOf(project), before);
  }
  fs.writeFileSync(file, JSON.stringify([{ title: 'First', description: 'Details' }, { title: 'Second' }]));
  const r = ok(counted(project, ['new', '--batch', file, '--json'], { as: 'claude:coord' }));
  assert.deepEqual(JSON.parse(r.stdout), { ids: ['DH-2', 'DH-3'] });
  assert.equal(r.cmds.filter((c) => c === 'push').length, 1);
  assert.equal(git(project, 'rev-parse', `${tipOf(project)}^`), before);
  assert.equal(task(project, ['show', 'DH-2', '--json']).sections.description, 'Details');
  assert.equal(task(project, ['show', 'DH-3', '--json']).meta.title, 'Second');
});

test('ledger contention retries three races, stops at its limit, and reports hook rejection', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'contender');
  const plan = (n) => ({ message: `write ${n}`, changes: new Map([[`notes/${n}`, String(n)]]) });
  let races = 0;
  const result = casWrite(project, (_base, i) => {
    if (i < 3) casWrite(other, () => plan(`race-${races++}`));
    return plan('winner');
  });
  assert.equal(result.attempts, 4);
  assert.equal(git(project, 'show', `${result.commit}:notes/winner`), 'winner');
  assert.throws(() => casWrite(project, () => {
    casWrite(other, () => plan(`race-${races++}`));
    return plan('exhausted');
  }), /contention.*5 attempts/);
  const hook = path.join(remote, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  let tries = 0;
  assert.throws(() => casWrite(project, () => { tries++; return plan('refused'); }), /push failed/);
  assert.equal(tries, 1);
});
