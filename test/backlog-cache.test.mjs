// DH-77: ledger snapshots and answers about fixed commits are cached on disk, and a read gives what a git read gives.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp, { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { deserialize, serialize } from 'node:v8';
import { preloadArgs, syncBuiltins } from './runtime-fakes.cjs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as cacheModule from '../components/backlog/lib/cache.mjs';
import { commonDir, openCache } from '../components/backlog/lib/cache.mjs';
import { addedOrder, casWrite, fetchLedger, readLedger, readTree, refs, setGitSpawn, staleRefs } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, makeProject, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { runSync } from '../components/backlog/task.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COUNTER = preloadArgs(path.join(HERE, 'count-git.mjs'));
const NOW = ['--now', '2026-11-04T12:00:00.000Z'];
// A read after a change made in another clone fetches whatever the age of the fixture's last fetch (backlog-helpers.mjs, run).
const FETCH = { HB_FETCH_WINDOW: '0' };
const READS = ['ls-tree', 'cat-file', 'log'];
const GATES = ['merge-base', 'rev-list', 'diff', 'patch-id'];

// Runs the task script with the git counter. A plain run calls it in this process, counting the git processes with the
// same spawnSync patch; `script` runs another script version as a process.
function counted(project, args, { as, env = {}, script } = {}) {
  const gits = [];
  if (script) {
    const log = path.join(tmp(), 'git.log');
    const res = spawnSync(process.execPath, [...COUNTER, path.join(script, 'task.mjs'), ...args], { cwd: project, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '', HB_FETCH_WINDOW: '0', HB_PROJECT: project, HB_TEST_GIT_LOG: log, ...env }, windowsHide: true });
    assert.equal(res.status, 0, res.stderr);
    gits.push(...(fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []));
    return { out: res.stdout, gits, cmds: gits.map((g) => g.args[0]) };
  }
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, a, options) {
    const result = original.call(this, command, a, options);
    if (command === 'git') gits.push({ args: a, status: result.status });
    return result;
  };
  syncBuiltins();
  let res;
  try { res = run(project, args, { as, env }); } finally { cp.spawnSync = original; syncBuiltins(); }
  assert.equal(res.status, 0, res.stderr);
  return { out: res.stdout, gits, cmds: gits.map((g) => g.args[0]) };
}
const none = (cmds, banned) => assert.deepEqual(cmds.filter((c) => banned.includes(c)), []);
const cacheRoot = (p) => path.join(commonDir(p), 'hb/cache');
const versionDirs = (p) => (fs.existsSync(cacheRoot(p)) ? fs.readdirSync(cacheRoot(p)).sort() : []);
const cacheDir = (p) => path.join(cacheRoot(p), versionDirs(p)[0]);
const tipOf = (p) => git(p, 'rev-parse', 'origin/hb/backlog');
// The file list a version stores for one commit (DH-2307), and the snapshot it gives with the texts of the blob store.
const listFile = (p, commit) => path.join(cacheDir(p), `files-${commit}.bin`);
const storedList = (p, commit) => deserialize(fs.readFileSync(listFile(p, commit)));
const storedSnapshot = (p, commit) => openCache(commonDir(p), path.basename(cacheDir(p)), undefined, { readOnly: true }).snapshot(commit);
// Drops a version folder's answers and printed results, so the next read asks again and writes them anew.
const forget = (dir) => { for (const f of fs.readdirSync(dir).filter((f) => f === 'answers.json' || f.startsWith('result-'))) fs.rmSync(path.join(dir, f)); };

// The git processes (their arguments) this process starts in `cwd` while fn runs.
function gitCalls(cwd, fn) {
  const calls = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    if (command === 'git' && options?.cwd === cwd) calls.push(args);
    return original.call(this, command, args, options);
  };
  syncBuiltins();
  try { return { result: fn(), calls }; } finally { cp.spawnSync = original; syncBuiltins(); }
}

describe('ledger cache', () => {
  test('a cold and a warm read print the same, and a warm read starts no ls-tree, cat-file or log', () => {
    const { project } = fixtures.claimed();
    task(project, ['new', 'DH-2'], { as: 'claude:coord' });
    fs.rmSync(cacheRoot(project), { recursive: true, force: true });
    const cold = ['list', 'status DH-1'].map((c) => counted(project, [...c.split(' '), '--json', ...NOW]));
    const warm = ['list', 'status DH-1'].map((c) => counted(project, [...c.split(' '), '--json', ...NOW]));
    assert.deepEqual(warm.map((r) => r.out), cold.map((r) => r.out));
    assert.ok(cold[0].cmds.includes('ls-tree'));
    for (const r of warm) none(r.cmds, READS);
  });

  test('a write stores the snapshot of the commit it pushed, equal to a git read of that commit', () => {
    const { project } = fixtures.tasks(1);
    const check = (files) => {
      const tip = tipOf(project);
      const changed = git(project, 'diff-tree', '--no-commit-id', '--name-only', '-r', tip).split('\n');
      for (const f of files) assert.ok(changed.some((c) => f.test(c)), changed.join('\n'));
      none(counted(project, ['list', '--json']).cmds, READS);
      const list = storedList(project, tip);
      assert.deepEqual(list.files.map(([p, b]) => `${b}\t${p}`), git(project, 'ls-tree', '-r', '--format=%(objectname)%x09%(path)', tip).split('\n'));
      assert.deepEqual(list.order, [...addedOrder(project, tip)].map(([p, o]) => [p, o.index, o.commit]));
      // Only hb.json keeps its text in the list; the others come from the blob store.
      assert.deepEqual(list.files.filter((f) => f.length === 3).map(([p]) => p), ['hb.json']);
      assert.deepEqual(storedSnapshot(project, tip).files.map(([p, , c]) => [p, c]), [...readTree(project, tip)]);
      return tip;
    };
    // Several receipts in one commit.
    const taskVersion = task(project, ['show', 'DH-1', '--json']).version;
    const grill = (node) => ({ type: 'grill', task: 'DH-1', run: 'r1', node, actor: { kind: 'workflow-node', id: `archon:r1:${node}`, host: 'claude', session: 'r1', model: 'm' }, role: 'reviewer', taskVersion, findings: [] });
    counted(project, ['record-batch', '--file', writeJsonFile(tmp(), 'b.json', { receipts: ['n1', 'n2', 'n3'].map(grill) })], { as: 'claude:coord' });
    check([/^receipts\/DH-1\/.*-grill-/]);
    assert.equal(git(project, 'diff-tree', '--no-commit-id', '--name-only', '-r', tipOf(project)).split('\n').length, 3);
    // ready adds a decision and a status change; the status it prints is read from the stored snapshot.
    task(project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
    const ready = JSON.parse(counted(project, ['ready', 'DH-1', '--channel', 'chat: "Publish READY"', '--json'], { as: 'human:robert' }).out);
    const tip = check([/^receipts\/DH-1\/.*-po-decision-/, /^tasks\//]);
    assert.equal(ready.stage, 'READY');
    assert.equal(ready.ledger, tip);
  });

  test('a corrupt or wrongly shaped file list or answers file is ignored and replaced; a full answers file is emptied', () => {
    const { project } = fixtures.at('REVIEW');
    const args = ['status', 'DH-1', '--json', ...NOW];
    const tip = tipOf(project);
    const snapFile = listFile(project, tip);
    const answersFile = path.join(cacheDir(project), 'answers.json');
    fs.rmSync(answersFile, { force: true });
    const want = counted(project, args).out;
    // Exactly the answers this status needs.
    const answers = JSON.parse(fs.readFileSync(answersFile, 'utf8'));
    const keys = Object.keys(answers);
    assert.ok(keys.length > 0);
    const wrong = Object.fromEntries(keys.map((k) => [k, 'false']));
    for (const [snap, ans] of [['{', '{'], [serialize({ format: 1, commit: tip, files: null, order: [] }), JSON.stringify(wrong)]]) {
      fs.writeFileSync(snapFile, snap);
      fs.writeFileSync(answersFile, ans);
      assert.equal(counted(project, args).out, want);
      assert.ok(Array.isArray(storedList(project, tip).files));
      assert.deepEqual(JSON.parse(fs.readFileSync(answersFile, 'utf8')), answers);
    }
    const full = {};
    for (let i = 0; i < 250001; i++) full[`a:${i}`] = true;
    fs.writeFileSync(answersFile, JSON.stringify(full));
    assert.equal(counted(project, args).out, want);
    assert.deepEqual(JSON.parse(fs.readFileSync(answersFile, 'utf8')), answers);
  });

  test('status reuses 60,000 answers and saves only the missing ancestry answer alongside them', () => {
    const { project } = fixtures.at('DONE');
    const args = ['status', 'DH-1', '--json', ...NOW];
    const dir = cacheDir(project);
    const file = path.join(dir, 'answers.json');
    forget(dir);
    const want = counted(project, args).out;
    const answers = JSON.parse(fs.readFileSync(file, 'utf8'));
    const keys = Object.keys(answers).filter((k) => k !== 'format');
    const missing = keys.find((k) => k.startsWith('a:'));
    assert.ok(missing && keys.length > 1);
    const expected = { ...answers };
    delete answers[missing];
    for (let i = keys.length - 1; i < 60000; i++) expected[`a:${i}`] = answers[`a:${i}`] = true;
    fs.writeFileSync(file, JSON.stringify(answers));
    const { out, gits } = counted(project, args);
    assert.equal(out, want);
    assert.deepEqual(gits.filter(({ args }) => GATES.includes(args[0])).map((g) => g.args),
      [['merge-base', '--is-ancestor', ...missing.split(':').slice(1)]]);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(Object.keys(saved).length, 60002);
    assert.deepEqual(saved, expected);
  });

  test('after a force-push that rewrites the ledger, a read gives the rewritten commit', () => {
    const { root, remote, project } = fixtures.tasks(2);
    const other = clone(root, remote, 'q');
    // The commit that created DH-1, rewritten with another message: DH-2 is gone.
    const old = git(other, 'log', '--format=%H', '--diff-filter=A', 'origin/hb/backlog', '--', 'receipts/DH-1').split('\n').pop();
    const rewritten = git(other, 'commit-tree', `${old}^{tree}`, '-p', `${old}~1`, '-m', 'rewritten');
    git(other, 'push', '-q', '-f', 'origin', `${rewritten}:refs/heads/hb/backlog`);
    // The push came from another clone, so the read fetches at once rather than within the 30 s window of the fixture's build.
    const list = JSON.parse(counted(project, ['list', '--json'], { env: FETCH }).out);
    assert.equal(list.ledger, rewritten);
    assert.deepEqual(list.tasks.map((t) => t.id), ['DH-1']);
    const history = JSON.parse(counted(project, ['history', '--json']).out).history;
    fs.rmSync(cacheRoot(project), { recursive: true, force: true });
    assert.deepEqual(JSON.parse(counted(project, ['history', '--json']).out).history, history);
  });

  test('a tip whose ancestor snapshot is stored is built from it, equal to the full read, with no ls-tree and no log from the root (DH-994)', () => {
    const { project } = fixtures.tasks(2);
    const cache = openCache(commonDir(project), 'delta');
    let prev = tipOf(project);
    const dh1 = readLedger(project, prev, cache).files.find(([p]) => p.startsWith('tasks/dh-1 '));
    const receipt = 'receipts/DH-1/20261120T000001000Z-note-00000001.json';
    // [name, changes, whole]: `whole` for a commit that changes hb.json, which takes the full read.
    const steps = [
      ['files and receipts added', [['notes/a.txt', 'a\n'], ['notes/dir/b.txt', 'b\n'], ['notes/Zażółć gęślą.txt', 'z\n'], ['notes/\uFF5E.txt', 'fullwidth\n'], ['notes/\u{1F600}.txt', 'emoji\n'],
        [receipt, '{}\n'], ['receipts/DH-2/20261120T000002000Z-note-00000002.json', '{}\n']]],
      ['a task and a note changed', [[dh1[0], `${dh1[2]}More.\n`], ['notes/a.txt', 'a2\n']]],
      ['a note and a receipt deleted', [['notes/dir/b.txt', null], [receipt, null]]],
      ['a deleted receipt added again, and a copy of a note', [[receipt, '{"again":true}\n'], ['notes/c.txt', 'c\n'], ['notes/copy.txt', 'a2\n']]],
      ['hb.json changed', [['hb.json', '{"changed":true}\n']], true],
      ['a file added after hb.json changed', [['notes/after.txt', 'x\n']]],
    ];
    const ran = new Map();
    for (const [name, changes, whole] of steps) {
      const commit = casWrite(project, () => ({ message: name, changes: new Map(changes) })).commit;
      const { result, calls } = gitCalls(project, () => readLedger(project, commit, cache));
      assert.deepEqual(result, readLedger(project, commit, null), name);
      const cmds = calls.map((c) => c[0]);
      ran.set(name, cmds);
      if (whole) assert.ok(cmds.includes('ls-tree'), name);
      else {
        assert.deepEqual(cmds.filter((c) => c === 'ls-tree'), [], name);
        assert.ok(cmds.includes('diff-tree'), name);
        assert.deepEqual(calls.filter((c) => c[0] === 'log').map((c) => c.filter((a) => a.includes('..'))), [[`${prev}..${commit}`]], name);
      }
      prev = commit;
    }
    // Only changed blobs are read: a commit that deletes files reads none.
    assert.deepEqual(ran.get('a note and a receipt deleted').filter((c) => c === 'cat-file'), []);
  });

  test('with no stored snapshot of an ancestor, a first read and a read after a rewrite give the full read (DH-994)', () => {
    const { root, remote, project } = fixtures.tasks(2);
    const cache = openCache(commonDir(project), 'whole');
    const check = (commit) => {
      const { result, calls } = gitCalls(project, () => readLedger(project, commit, cache));
      assert.deepEqual(result, readLedger(project, commit, null));
      assert.ok(calls.some((c) => c[0] === 'ls-tree'), JSON.stringify(calls));
      return result;
    };
    check(tipOf(project));
    // The commit that created DH-1, rewritten with another message: DH-2 is gone, and the stored tip is no ancestor of it.
    const other = clone(root, remote, 'q');
    const old = git(other, 'log', '--format=%H', '--diff-filter=A', 'origin/hb/backlog', '--', 'receipts/DH-1').split('\n').pop();
    const rewritten = git(other, 'commit-tree', `${old}^{tree}`, '-p', `${old}~1`, '-m', 'rewritten');
    git(other, 'push', '-q', '-f', 'origin', `${rewritten}:refs/heads/hb/backlog`);
    assert.equal(fetchLedger(project), rewritten);
    assert.ok(!check(rewritten).files.some(([p]) => p.startsWith('tasks/dh-2 ')));
  });

  test('an ancestor off the first-parent chain gives the full read, one on it across a merge commit gives the delta (DH-994)', () => {
    const { root, remote, project } = fixtures.tasks(1);
    const other = clone(root, remote, 'q');
    const base = tipOf(project);
    const commit = (file, text) => {
      fs.mkdirSync(path.dirname(path.join(other, file)), { recursive: true });
      fs.writeFileSync(path.join(other, file), text);
      git(other, 'add', file);
      git(other, 'commit', '-qm', file);
      return git(other, 'rev-parse', 'HEAD');
    };
    git(other, 'checkout', '-q', '--detach', base);
    const side = commit('notes/side.txt', 'side\n');
    git(other, 'checkout', '-q', '--detach', base);
    const main = commit('notes/main.txt', 'main\n');
    git(other, 'merge', '-q', '--no-ff', '-m', 'merge', side);
    const merged = git(other, 'rev-parse', 'HEAD');
    git(other, 'push', '-q', 'origin', `${side}:refs/heads/hb/side`, `${main}:refs/heads/hb/main`, `${merged}:refs/heads/hb/backlog`);
    assert.equal(fetchLedger(project), merged);
    const cmdsFrom = (name, stored) => {
      const cache = openCache(commonDir(project), name);
      readLedger(project, stored, cache);
      const { result, calls } = gitCalls(project, () => readLedger(project, merged, cache));
      assert.deepEqual(result, readLedger(project, merged, null), name);
      return calls.map((c) => c[0]);
    };
    assert.ok(cmdsFrom('from-side', side).includes('ls-tree'));
    assert.ok(!cmdsFrom('from-main', main).includes('ls-tree'));
  });

  test('a whole read of more than 500 blobs reads them in chunks of at most 500 and gets every file right (DH-2139)', () => {
    const { root, remote, project } = fixtures.tasks(1);
    const other = clone(root, remote, 'big');
    git(other, 'checkout', '-q', '--detach', 'origin/hb/backlog');
    const notes = Array.from({ length: 1203 }, (_, i) => [`notes/n${String(i).padStart(4, '0')}.txt`, `note ${i}\n`]);
    fs.mkdirSync(path.join(other, 'notes'));
    for (const [p, text] of notes) fs.writeFileSync(path.join(other, p), text);
    git(other, 'add', 'notes');
    git(other, 'commit', '-qm', 'many notes');
    git(other, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
    const tip = fetchLedger(project);
    const batches = [];
    setGitSpawn({ spawn: (command, args, options) => {
      if (args[0] === 'cat-file' && args[1] === '--batch' && options.cwd === project) batches.push(options.input.split('\n').filter(Boolean).length);
      return spawnSync(command, args, { ...options, windowsHide: true });
    } });
    let snap;
    try { snap = readLedger(project, tip, null); } finally { setGitSpawn(); }
    const blobs = new Set(git(project, 'ls-tree', '-r', tip).split('\n').map((l) => l.split(/\s/)[2]));
    assert.ok(batches.length > 1 && batches.every((n) => n <= 500), `cat-file --batch names per process: ${batches}`);
    assert.equal(batches.reduce((a, n) => a + n, 0), blobs.size);
    assert.deepEqual(snap.files.map(([p]) => p).filter((p) => p.startsWith('notes/')), notes.map(([p]) => p));
    // The clone's checkout is the tip, so each file's text, hb.json's settings among them, is what the read must give.
    for (const [p, , text] of snap.files) assert.equal(text, fs.readFileSync(path.join(other, p), 'utf8'), p);
    assert.ok(snap.files.some(([p]) => p === 'hb.json'));
  });

  test('the ref listing read from loose and packed ref files, or from git for reftable, equals for-each-ref', () => {
    const { root, remote, project } = fixtures.tasks(1);
    const listed = (p) => new Map(git(p, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/remotes/origin').split('\n').map((l) => l.split(' ')));
    git(project, 'pack-refs', '--all');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'loose after packed');
    const reftable = path.join(root, 'rt');
    git(root, 'clone', '-q', '--ref-format=reftable', remote, reftable);
    for (const p of [project, reftable]) {
      const log = path.join(tmp(), 'refs.log');
      const script = `import { refs } from ${JSON.stringify(pathToFileURL(path.join(HERE, '../components/backlog/lib/ledger.mjs')).href)}; console.log(JSON.stringify([...refs(process.argv[1])]));`;
      const res = spawnSync(process.execPath, [...COUNTER, '--input-type=module', '-e', script, p], { encoding: 'utf8', env: { ...process.env, HB_TEST_GIT_LOG: log }, windowsHide: true });
      assert.equal(res.status, 0, res.stderr);
      assert.deepEqual(new Map(JSON.parse(res.stdout)), listed(p));
      assert.equal(fs.existsSync(log), p === reftable);
    }
  });

  test('a pack-refs between the loose and the packed ref reads still lists the ledger ref (N1)', () => {
    const { project } = fixtures.tasks(1);
    const ref = 'refs/remotes/origin/hb/backlog';
    git(project, 'update-ref', ref, git(project, 'rev-parse', ref)); // a loose ref file
    const refsDir = path.join(commonDir(project), 'refs');
    const readdir = fs.readdirSync;
    let packed = false;
    // The first read of a ref folder first packs every ref, as a concurrent gc --auto may.
    fs.readdirSync = function (dir, ...rest) {
      if (!packed && path.resolve(String(dir)).startsWith(refsDir)) { packed = true; git(project, 'pack-refs', '--all'); }
      return readdir.call(this, dir, ...rest);
    };
    let listed;
    try { staleRefs(project); listed = refs(project); } finally { fs.readdirSync = readdir; staleRefs(project); }
    assert.ok(packed);
    assert.equal(listed.get(ref), git(project, 'for-each-ref', '--format=%(objectname)', ref));
  });

  test('a task file with non-ASCII title letters is read and cached under its raw path (N2)', () => {
    const { project } = fixtures.tasks(1);
    git(project, 'config', 'core.quotepath', 'true'); // git's default, whatever the user's global config says
    const title = 'Zażółć gęślą jaźń';
    task(project, ['new', title], { as: 'claude:coord' });
    task(project, ['record', 'DH-2', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [] })], { as: 'claude:reviewer' });
    const tip = tipOf(project);
    const raw = 'tasks/dh-2 - Zażółć-gęślą-jaźń.md';
    assert.ok(storedList(project, tip).files.some(([p]) => p === raw));
    const stored = storedSnapshot(project, tip);
    fs.rmSync(cacheRoot(project), { recursive: true, force: true });
    const fresh = readLedger(project, tip);
    assert.ok(fresh.files.some(([p]) => p === raw), fresh.files.map(([p]) => p).join(', '));
    assert.deepEqual(stored, fresh);
    assert.ok(task(project, ['list', '--json', '--no-fetch']).tasks.some((t) => t.id === 'DH-2' && t.title === title));
    const shown = task(project, ['show', 'DH-2', '--json', '--no-fetch']);
    assert.equal(shown.file, raw);
    assert.equal(shown.meta.title, title);
  });

  test('a second status of a task at DONE starts no merge-base, rev-list, diff or patch-id', () => {
    const { project } = fixtures.at('DONE');
    const first = counted(project, ['status', 'DH-1', '--json', ...NOW]);
    const second = counted(project, ['status', 'DH-1', '--json', ...NOW]);
    assert.equal(JSON.parse(second.out).stage, 'DONE');
    assert.equal(second.out, first.out);
    none(second.cmds, GATES);
  });

  test('a report after a writing read answers its gate questions from the cache and changes no cache file (DH-1340)', () => {
    const { project } = fixtures.at('DONE');
    counted(project, ['status', 'DH-1', '--json', ...NOW]);
    const files = () => Object.fromEntries(fs.readdirSync(cacheDir(project)).sort().map((f) => [f, fs.readFileSync(path.join(cacheDir(project), f), 'utf8')]));
    const before = files();
    const warm = counted(project, ['report', '--json', '--no-fetch', ...NOW]);
    assert.deepEqual(warm.cmds.filter((c) => ['merge-base', 'patch-id'].includes(c)), []);
    assert.deepEqual(files(), before);
    // Without a cache the report asks git, prints the same and creates no cache folder.
    fs.rmSync(cacheRoot(project), { recursive: true, force: true });
    const cold = counted(project, ['report', '--json', '--no-fetch', ...NOW]);
    assert.ok(cold.cmds.includes('merge-base'), cold.cmds.join(' '));
    assert.equal(warm.out, cold.out);
    assert.equal(fs.existsSync(cacheRoot(project)), false);
  });

  test('an ancestry question that failed on a missing object is asked again once the object is present', () => {
    const { root, remote, project } = fixtures.at('VERIFY');
    // Another clone integrates and records verify; this clone fetched the backlog alone, so it lacks the integrated commit.
    const other = clone(root, remote, 'q');
    const reviewedHead = git(other, 'rev-parse', 'origin/hb/task/DH-1');
    const before = git(other, 'rev-parse', 'origin/main');
    git(other, 'checkout', '-q', 'main');
    git(other, 'merge', '-q', '--squash', 'origin/hb/task/DH-1');
    git(other, 'commit', '-qm', 'integrate DH-1');
    git(other, 'push', '-q', 'origin', 'main');
    const integrated = git(other, 'rev-parse', 'HEAD');
    task(other, ['record', 'DH-1', 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: 'claude:coord' });
    git(project, 'fetch', '-q', '--refmap=', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*');
    const missing = counted(project, ['status', 'DH-1', '--json', '--no-fetch']);
    assert.equal(JSON.parse(missing.out).stage, 'VERIFY');
    assert.ok(missing.gits.some((g) => g.args[0] === 'merge-base' && g.status === 128));
    git(project, 'fetch', '-q', 'origin', 'main');
    assert.equal(JSON.parse(counted(project, ['status', 'DH-1', '--json', '--no-fetch']).out).stage, 'ACCEPTANCE');
  });

  test('two script versions taking turns both stay warm; only the 4 most recently used folders remain', () => {
    const { project } = fixtures.tasks(1);
    const copy = (n) => {
      const dir = path.join(tmp(), 'backlog');
      fs.cpSync(path.join(HERE, '../components/backlog'), dir, { recursive: true });
      fs.appendFileSync(path.join(dir, 'task.mjs'), `// copy ${n}\n`);
      return dir;
    };
    const bin = path.join(project, '.harness/bin');
    const a = copy(1);
    const read = (script) => counted(project, ['list', '--json', '--no-fetch'], { script });
    read(bin);
    read(a);
    assert.equal(versionDirs(project).length, 2);
    for (const script of [bin, a, bin, a]) none(read(script).cmds, READS);
    assert.equal(versionDirs(project).length, 2);
    const created = [];
    for (let n = 2; n <= 4; n++) {
      const seen = versionDirs(project);
      read(copy(n));
      created.push(...versionDirs(project).filter((d) => !seen.includes(d)));
    }
    // bin was used before a and the three new copies, so its folder is the one removed.
    const left = versionDirs(project);
    assert.equal(left.length, 4);
    assert.equal(left.filter((d) => created.includes(d)).length, 3);
    none(read(a).cmds, READS);
  });

  // DH-2000: a new script version starts from the newest other version's answers about fixed commits.
  test('the first status in a new script version asks git nothing an earlier version answered, and keeps those answers', () => {
    for (const stage of ['REVIEW', 'DONE']) {
      const { project } = fixtures.at(stage);
      const args = ['status', 'DH-1', '--json', ...NOW];
      const own = cacheDir(project);
      // Answers written by this code, so the file carries the format mark.
      forget(own);
      const want = counted(project, args).out;
      const taken = JSON.parse(fs.readFileSync(path.join(own, 'answers.json'), 'utf8'));
      const other = path.join(cacheRoot(project), '0'.repeat(64));
      fs.renameSync(own, other);
      const first = counted(project, args);
      assert.equal(first.out, want, stage);
      none(first.cmds, ['merge-base', 'rev-list', 'patch-id']);
      const kept = JSON.parse(fs.readFileSync(path.join(own, 'answers.json'), 'utf8'));
      for (const [k, v] of Object.entries(taken)) if (/^[amcfpq]:/.test(k)) assert.deepEqual(kept[k], v, `${stage} ${k}`);
      fs.rmSync(other, { recursive: true, force: true });
      for (const f of fs.readdirSync(own).filter((f) => f.startsWith('result-'))) fs.rmSync(path.join(own, f));
      const second = counted(project, args);
      assert.equal(second.out, want, stage);
      none(second.cmds, ['merge-base', 'rev-list', 'patch-id']);
    }
  });

  test('a new script version takes no owner or version answers, and nothing from a file of another format or none', () => {
    // At DONE the status depends on merge bases and patch ids as well as on ancestry and counts.
    const stage = 'DONE';
    const { project } = fixtures.at(stage);
    const args = ['status', 'DH-1', '--json', ...NOW];
    const own = cacheDir(project);
    fs.rmSync(cacheRoot(project), { recursive: true, force: true });
    const want = counted(project, args).out;
    const right = JSON.parse(fs.readFileSync(path.join(own, 'answers.json'), 'utf8'));
    const id = (c) => c.repeat(40);
    // Every fixed-commit answer turned into another valid one, so a taken wrong answer shows in the status.
    const flip = (k, v) => (k.startsWith('a:') ? !v : k.startsWith('c:') ? v + 1 : k.startsWith('m:') ? (v ? null : id('1')) : /^[pq]:/.test(k) ? (v === 'empty' ? id('2') : 'empty') : v);
    const flipped = Object.fromEntries(Object.entries(right).filter(([k]) => /^[amcfpq]:/.test(k)).map(([k, v]) => [k, flip(k, v)]));
    const ownerVersion = { [`o:${id('3')}:${'4'.repeat(64)}`]: 'claude:nobody', [`v:${id('3')}:${'4'.repeat(64)}`]: null };
    const fromOther = (answers) => {
      fs.rmSync(cacheRoot(project), { recursive: true, force: true });
      const other = path.join(cacheRoot(project), '0'.repeat(64));
      fs.mkdirSync(other, { recursive: true });
      fs.writeFileSync(path.join(other, 'used'), '');
      fs.writeFileSync(path.join(other, 'answers.json'), JSON.stringify(answers));
      return counted(project, args).out;
    };
    // The control: wrong answers of the current format are taken and change the status.
    assert.notEqual(fromOther({ ...flipped, format: 2 }), want, stage);
    for (const [name, answers] of [['owner and version', { ...right, ...ownerVersion }], ['another format', { ...flipped, format: 1 }], ['no format', flipped]]) {
      assert.equal(fromOther(answers), want, `${stage} ${name}`);
      const kept = JSON.parse(fs.readFileSync(path.join(own, 'answers.json'), 'utf8'));
      assert.deepEqual(Object.keys(ownerVersion).filter((k) => k in kept), [], `${stage} ${name}`);
      for (const [k, v] of Object.entries(right)) assert.deepEqual(kept[k], v, `${stage} ${name} ${k}`);
    }
  });

  test('a write stores the given bytes whatever the line-end settings, and its snapshot names that blob', () => {
    const { project } = makeProject();
    fs.writeFileSync(path.join(project, '.gitattributes'), '* text=auto eol=crlf\n');
    git(project, 'add', '.gitattributes');
    git(project, 'commit', '-qm', 'attributes');
    git(project, 'config', 'core.autocrlf', 'true');
    const content = 'a\r\nb\nc\r\n';
    const cache = openCache(commonDir(project), 'test');
    const { commit } = casWrite(project, () => ({ message: 'mixed line ends', changes: new Map([['notes/x.txt', content]]) }), { cache });
    const blob = git(project, 'rev-parse', `${commit}:notes/x.txt`);
    const bytes = spawnSync('git', ['cat-file', 'blob', blob], { cwd: project, windowsHide: true }).stdout;
    assert.deepEqual(bytes, Buffer.from(content));
    const snap = openCache(commonDir(project), 'test').snapshot(commit);
    assert.deepEqual(snap.files, [['notes/x.txt', blob, content]]);
  });
});

test('one command keeps at most 3 snapshots in memory, and blobs() reads the held ones, not the stored texts again (DH-811)', () => {
  const common = tmp();
  const id = (n) => n.toString(16).padStart(40, '0');
  const snap = (n) => ({ commit: id(n), files: [[`f${n}`, id(100 + n), `text ${n}`]], order: [] });
  const cache = openCache(common, 'bounded');
  for (let n = 1; n <= 5; n++) cache.putSnapshot(snap(n));
  const dir = path.join(common, 'hb/cache/bounded');
  for (const f of fs.readdirSync(dir).filter((f) => f.startsWith('files-'))) fs.rmSync(path.join(dir, f));
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => !!cache.snapshot(id(n))), [false, false, true, true, true]);
  // With the blob store gone, the held texts still answer, and only they.
  fs.rmSync(path.join(common, 'hb/blobs'), { recursive: true });
  assert.deepEqual([...cache.blobs(id(5), new Set([1, 2, 3, 4].map((n) => id(100 + n))))].map(([, text]) => text), ['text 3', 'text 4']);
  // A command with nothing in memory reads the texts it asks for from the blob store.
  cache.putSnapshot(snap(6));
  const fresh = openCache(common, 'bounded');
  assert.deepEqual([...fresh.blobs(id(7), new Set([id(106)]))].map(([, text]) => text), ['text 6']);
  assert.deepEqual(fresh.snapshot(id(6)), snap(6));
});

test('with no git common dir the cache opens and keeps snapshots in memory for the command', () => {
  const id = (n) => n.toString(16).padStart(40, '0');
  const snap = { commit: id(1), files: [['f1', id(101), 'text 1']], order: [] };
  const cache = openCache(null, 'nodir');
  cache.putSnapshot(snap);
  assert.deepEqual(cache.snapshot(id(1)), snap);
  assert.deepEqual([...cache.blobs(id(2), new Set([id(101)]))].map(([, text]) => text), ['text 1']);
});

test('merge-base answers survive reopening and malformed answers miss', () => {
  const common = tmp();
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const cache = openCache(common, 'merge-base');
  cache.remember(`m:${a}:${b}`, a);
  cache.remember(`m:${b}:${a}`, null);
  cache.remember(`m:${a}:${a}`, 'bad');
  cache.flush();
  const reopened = openCache(common, 'merge-base');
  assert.equal(reopened.answer(`m:${a}:${b}`), a);
  assert.equal(reopened.answer(`m:${b}:${a}`), null);
  assert.equal(reopened.answer(`m:${a}:${a}`), undefined);
});

test('a version without answers starts from the most recently used other version\'s fixed-commit answers, of the current format only (DH-2000)', () => {
  const common = tmp();
  const a = 'a'.repeat(40), b = 'b'.repeat(40);
  const keys = { a: `a:${a}:${b}`, m: `m:${a}:${b}`, c: `c:${a}:${b}:${b}`, f: `f:${a}:${b}`, p: `p:${a}:${b}`, q: `q:${a}:${b}`, o: `o:${a}:${'c'.repeat(64)}`, v: `v:${a}:${'c'.repeat(64)}` };
  const values = { a: true, m: a, c: 3, f: [[a, b]], p: 'empty', q: b, o: 'claude:old', v: 'd'.repeat(64) };
  const older = openCache(common, 'older');
  older.remember(keys.a, false);
  older.flush();
  const newer = openCache(common, 'newer');
  for (const [k, key] of Object.entries(keys)) newer.remember(key, values[k]);
  newer.flush();
  const used = (name, t) => fs.utimesSync(path.join(common, 'hb/cache', name, 'used'), t, t);
  used('older', new Date('2026-12-01'));
  used('newer', new Date('2026-12-02'));
  const fixed = Object.keys(keys).filter((k) => !['o', 'v'].includes(k));
  const read = (store) => Object.fromEntries(Object.entries(keys).map(([k, key]) => [k, store.answer(key)]));
  const want = { ...Object.fromEntries(fixed.map((k) => [k, values[k]])), o: undefined, v: undefined };
  // The read-only load takes the same answers and creates nothing.
  const { readAnswers } = cacheModule;
  assert.deepEqual(read(readAnswers(common, 'fresh-read')), want);
  assert.equal(fs.existsSync(path.join(common, 'hb/cache/fresh-read')), false);
  const fresh = openCache(common, 'fresh');
  assert.deepEqual(read(fresh), want);
  fresh.remember(keys.m, b); // Distinguish this store from newer when its mark is missing.
  fresh.remember(`a:${b}:${a}`, false);
  fresh.flush();
  const file = JSON.parse(fs.readFileSync(path.join(common, 'hb/cache/fresh/answers.json'), 'utf8'));
  assert.deepEqual(Object.keys(file).sort(), [...fixed.map((k) => keys[k]), `a:${b}:${a}`, 'format'].sort());
  // A version that has a file of its own takes nothing.
  assert.equal(openCache(common, 'older').answer(keys.m), undefined);
  // The newest other folder's file without the format mark gives nothing.
  const raw = path.join(common, 'hb/cache/newer/answers.json');
  const { format, ...unmarked } = JSON.parse(fs.readFileSync(raw, 'utf8'));
  assert.equal(format, 2);
  fs.writeFileSync(raw, JSON.stringify(unmarked));
  used('older', new Date('2026-12-01'));
  used('fresh', new Date('2026-12-02'));
  used('newer', new Date('2026-12-03'));
  assert.equal(openCache(common, 'unmarked').answer(keys.m), b);
  // With the mark back, the same folder lends its answers.
  fs.writeFileSync(raw, JSON.stringify({ ...unmarked, format }));
  used('unmarked', new Date('2026-11-01'));
  assert.equal(openCache(common, 'marked').answer(keys.m), a);
});

for (const state of ['missing', 'corrupt', 'wrong format', 'no reusable answers']) {
  test(`a new version skips the most recent store when it is ${state} (DH-2075)`, () => {
    const common = tmp();
    const key = `a:${'a'.repeat(40)}:${'b'.repeat(40)}`;
    const older = openCache(common, 'older');
    older.remember(key, false);
    older.flush();
    openCache(common, 'newer');
    const root = path.join(common, 'hb/cache');
    fs.utimesSync(path.join(root, 'older/used'), 1, 1);
    fs.utimesSync(path.join(root, 'newer/used'), 2, 2);
    const file = path.join(root, 'newer/answers.json');
    if (state === 'corrupt') fs.writeFileSync(file, '{');
    if (state === 'wrong format') fs.writeFileSync(file, JSON.stringify({ format: 1, [key]: true }));
    if (state === 'no reusable answers') fs.writeFileSync(file, JSON.stringify({ format: 2, [key]: 'bad' }));
    assert.equal(cacheModule.readAnswers(common, 'fresh').answer(key), false);
    assert.equal(openCache(common, 'fresh').answer(key), false);
  });
}

test('new answers are saved while a call still runs, never by a read-only store or in a shallow copy (DH-2780)', () => {
  const key = `a:${'a'.repeat(40)}:${'b'.repeat(40)}`;
  const stopped = (common, options) => { openCache(common, 'long', undefined, { saveEvery: 0, ...options }).remember(key, true); return openCache(common, 'long').answer(key); };
  assert.equal(stopped(tmp()), true);
  const files = (common) => fs.readdirSync(common, { recursive: true }).filter((f) => path.basename(f) === 'answers.json');
  const reader = tmp();
  assert.equal(stopped(reader, { readOnly: true }), undefined);
  assert.deepEqual(files(reader), []);
  const shallow = tmp();
  fs.writeFileSync(path.join(shallow, 'shallow'), '');
  assert.equal(stopped(shallow), undefined);
  assert.deepEqual(files(shallow), []);
});

test('a long first read says so once before its normal output, and a list still stores its result (DH-2780)', () => {
  const { project } = fixtures.at('DONE');
  const common = commonDir(project);
  const read = (args, { slow = false, shallow = false } = {}) => {
    fs.rmSync(path.join(common, 'hb/cache'), { recursive: true, force: true });
    if (shallow) fs.writeFileSync(path.join(common, 'shallow'), '');
    const order = [];
    const real = Date.now;
    const began = real();
    let ahead = 0;
    // The clock of a short read stands still, so a slow computer does not make it a long one.
    Date.now = () => (slow ? real() + (ahead += 60_000) : began);
    try {
      const res = runSync([...args, '--json', ...NOW, '--no-fetch'], { project, cwd: project, env: { ...process.env, HB_ACTOR: '' },
        stdout: (s) => order.push(['stdout', s]), stderr: (s) => order.push(['stderr', s]) });
      assert.equal(res.status, 0, res.stderr);
      return { ...res, order };
    } finally { Date.now = real; fs.rmSync(path.join(common, 'shallow'), { force: true }); }
  };
  const quiet = read(['brief']);
  assert.equal(quiet.stderr, '');
  const long = read(['brief'], { slow: true });
  assert.equal(long.stdout, quiet.stdout);
  assert.match(long.stderr, /^task: [^\n]*first [^\n]*minutes[^\n]*again[^\n]*\n$/);
  assert.deepEqual(long.order[0], ['stderr', long.stderr]);
  assert.equal(long.order.filter(([stream]) => stream === 'stderr').length, 1);
  // Nothing is saved in a shallow copy, so the line does not say that a stopped command goes on.
  const cut = read(['brief'], { slow: true, shallow: true });
  assert.match(cut.stderr, /^task: [^\n]*minutes[^\n]*\n$/);
  assert.doesNotMatch(cut.stderr, /again/);
  // The line is not an error of the read, so its printed result is kept. NOW would leave a list unstored.
  fs.rmSync(path.join(common, 'hb/cache'), { recursive: true, force: true });
  const real = Date.now;
  let ahead = 0;
  Date.now = () => real() + (ahead += 60_000);
  let list;
  try { list = runSync(['list', '--json', '--no-fetch'], { project, cwd: project, env: { ...process.env, HB_ACTOR: '' } }); } finally { Date.now = real; }
  assert.match(list.stderr, /^task: [^\n]*minutes[^\n]*\n$/);
  assert.equal(fs.readdirSync(cacheDir(project)).filter((f) => f.startsWith('result-')).length, 1);
});
