// DH-2002: after the main branch moves, a reading of the backlog asks git about its new tip a handful of times, not once
// per finished task: past a few questions about one commit, hb reads that commit's history once and answers from it.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltins } from './runtime-fakes.cjs';
import { TEST_TMP } from './temp-root.mjs';
import { commonDir, openCache } from '../components/backlog/lib/cache.mjs';
import { asker } from '../components/backlog/lib/state.mjs';
import { advance, git, makeReady, run, setup, sharedSnapshot, task } from './backlog-helpers.mjs';

const DONE = 12;
// Twelve DONE tasks, each integrated on main by its own commit.
const finished = () => sharedSnapshot(`ancestry ${DONE} done`, () => {
  const p = setup(DONE);
  for (let i = 1; i <= DONE; i++) {
    makeReady(p.project, `DH-${i}`);
    task(p.project, ['claim', `DH-${i}`], { as: 'codex:w1' });
    advance(p.project, `DH-${i}`, 'DONE');
  }
  return p;
});

// The git processes this process starts while fn runs, each with its arguments and exit status.
function gitCalls(fn) {
  const calls = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, args, options) {
    const result = original.call(this, command, args, options);
    if (command === 'git') calls.push({ args, status: result.status });
    return result;
  };
  syncBuiltins();
  try { return { result: fn(), calls }; } finally { cp.spawnSync = original; syncBuiltins(); }
}

const list = (project) => {
  const res = run(project, ['list', '--json'], { env: { HB_FETCH_WINDOW: '0' } });
  assert.equal(res.status, 0, res.stderr);
  return Object.fromEntries(JSON.parse(res.stdout).tasks.map((t) => [t.id, t.stage]));
};
// A new commit on origin's main, as a landing makes it.
function moveMain(project, file) {
  git(project, 'checkout', '-q', '-B', `move-${file}`, 'origin/main');
  fs.writeFileSync(path.join(project, file), `${file}\n`);
  git(project, 'add', file);
  git(project, 'commit', '-qm', file);
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
  return git(project, 'rev-parse', 'HEAD');
}
const cacheFile = (project, name) => {
  const root = path.join(commonDir(project), 'hb/cache');
  return path.join(root, fs.readdirSync(root)[0], name);
};

// The whole list as printed at a fixed time.
const printed = (project, args = ['list']) => {
  const res = run(project, [...args, '--json', '--now', '2027-01-01T00:00:00.000Z'], { env: { HB_FETCH_WINDOW: '0' } });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
};

describe('questions of a fresh copy (DH-2780)', () => {
  test('a fresh copy asks git about its finished tasks in groups', () => {
    const { project } = finished();
    const before = printed(project);
    const forget = () => fs.rmSync(path.join(commonDir(project), 'hb/cache'), { recursive: true, force: true });
    forget();
    const { result, calls } = gitCalls(() => printed(project));
    assert.equal(result, before);
    const patches = calls.filter((c) => c.args[0] === 'patch-id').length;
    assert.ok(patches <= 16, `${patches} git patch-id processes`);
    forget();
    const one = gitCalls(() => printed(project, ['status', 'DH-1'])).calls;
    // A limit: hb reads the credential helpers from git config only on WSL.
    // DH-3116: three of them find the integration branches the backlog names, which the fetch brings too.
    assert.ok(one.length <= 22, `${one.length} git processes:\n${one.map((c) => c.args.join(' ')).join('\n')}`);
  });

  test('one list of all commits answers as git does', () => {
    const dir = fs.mkdtempSync(path.join(TEST_TMP, 'commits-'));
    git(dir, 'init', '-q');
    git(dir, 'config', 'user.name', 't');
    git(dir, 'config', 'user.email', 't@example.com');
    const tree = git(dir, 'write-tree');
    const commit = (name, ...parents) => git(dir, 'commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', name);
    const a = commit('a');
    const [b, c] = [commit('b', a), commit('c', a)];
    // Two merges of the same two commits: each pair of their descendants has two merge bases.
    const [x, y] = [commit('x', b, c), commit('y', c, b)];
    const root = commit('second root');
    const m = commit('m', x, root);
    const z = commit('z', y);
    const d = commit('d', b);
    const e = commit('e', d);
    const f = commit('f', e, z);
    const g = commit('g', f);
    git(dir, 'update-ref', 'refs/heads/one', m);
    git(dir, 'update-ref', 'refs/heads/two', g);
    const listed = [a, b, c, x, y, root, m, z, d, e, f, g];
    const loose = [commit('on no branch', b), 'f'.repeat(40)];
    const own = (...args) => { const r = cp.spawnSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true }); return r.status === 0 ? r.stdout.trim() : null; };
    const count = (text) => (text === null ? null : Number(text));
    const pairs = (left, right) => left.flatMap((p) => right.map((q) => [p, q]));
    const compare = (ask, list) => {
      const { result, calls } = gitCalls(() => ({
        ancestor: list.map(([p, q]) => ask.isAncestor(p, q)),
        base: list.map(([p, q]) => ask.mergeBase(p, q)),
        count: list.map(([p, q]) => ask.revCount(p, q)),
        without: list.map(([p, q]) => ask.revCount(p, q, c)),
      }));
      assert.deepEqual(result, {
        ancestor: list.map(([p, q]) => own('merge-base', '--is-ancestor', p, q) !== null),
        base: list.map(([p, q]) => own('merge-base', p, q)),
        count: list.map(([p, q]) => count(own('rev-list', '--count', `${p}..${q}`))),
        without: list.map(([p, q]) => count(own('rev-list', '--count', `${p}..${q}`, '--not', c))),
      });
      return calls.length;
    };
    const ask = asker(dir);
    const started = compare(ask, pairs(listed, listed));
    assert.ok(started < 100, `${started} git processes for 576 questions`);
    compare(ask, [...pairs(loose, listed.slice(0, 4)), ...pairs(listed.slice(0, 4), loose), ...pairs(loose, loose)]);
  });
});

describe('ancestry questions about a new tip of main', () => {
  test('one list reads the new tip once and asks a handful of single questions, whatever the number of finished tasks, and keeps few answers', () => {
    const { project } = finished();
    const before = list(project);
    assert.equal(Object.values(before).filter((s) => s === 'DONE').length, DONE);
    const tip = moveMain(project, 'landing.txt');
    // Without the store of finished tasks (DH-2843) the list works out every one of them.
    fs.rmSync(cacheFile(project, 'brief-ended.json'));
    const { result: after, calls } = gitCalls(() => list(project));
    assert.deepEqual(after, before);
    const about = calls.filter((c) => c.args.includes(tip));
    const single = about.filter((c) => c.args[0] === 'merge-base' && c.args[1] === '--is-ancestor');
    assert.ok(single.length <= 5, `${single.length} merge-base --is-ancestor for the new tip`);
    assert.equal(about.filter((c) => c.args[0] === 'rev-list').length, 1, JSON.stringify(about));
    const kept = Object.keys(JSON.parse(fs.readFileSync(cacheFile(project, 'answers.json'), 'utf8'))).filter((k) => k.startsWith('a:') && k.endsWith(`:${tip}`));
    assert.ok(kept.length <= 5, `${kept.length} ancestry answers kept for the new tip`);
  });

  test('a list with the finished tasks in its store asks one question about a new tip and never reads its history', () => {
    const { project } = finished();
    const before = list(project);
    const tip = moveMain(project, 'stored.txt');
    const { result: after, calls } = gitCalls(() => list(project));
    assert.deepEqual(after, before);
    assert.deepEqual(calls.filter((c) => c.args.includes(tip)).map((c) => c.args.slice(0, 2)), [['merge-base', '--is-ancestor']]);
  });

  test('fresh readers share the ancestry limit for a new tip', () => {
    const { project } = finished();
    const common = commonDir(project);
    const tip = moveMain(project, 'repeated.txt');
    const ancestors = git(project, 'rev-list', tip).split('\n').slice(1).filter(Boolean);
    assert.ok(ancestors.length >= 12);
    const { calls } = gitCalls(() => {
      for (let i = 0; i < 4; i++) {
        const cache = openCache(common, 'repeated');
        const ask = asker(project, cache);
        for (const a of ancestors) assert.equal(ask.isAncestor(a, tip), true, a);
        cache.flush();
      }
    });
    const saved = JSON.parse(fs.readFileSync(path.join(common, 'hb/cache/repeated/answers.json'), 'utf8'));
    const kept = Object.keys(saved).filter((k) => k.startsWith('a:') && k.endsWith(`:${tip}`));
    assert.ok(kept.length <= 5, `${kept.length} answers kept across readers`);
    assert.ok(calls.filter((c) => c.args[0] === 'merge-base').length <= 5);
    assert.equal(calls.filter((c) => c.args[0] === 'rev-list').length, 4);
  });

  test('once the history is read, ten side commits and a missing commit answer false without saving any of them', () => {
    const { project } = finished();
    git(project, 'fetch', '-q', 'origin');
    const tip = git(project, 'rev-parse', 'origin/main');
    const reachable = git(project, 'rev-list', tip).split('\n').filter(Boolean);
    assert.ok(reachable.length > 6);
    const side = Array.from({ length: 10 }, (_, i) =>
      git(project, 'commit-tree', `${tip}^{tree}`, '-p', `${tip}~3`, '-m', `side ${i}`));
    const missing = 'f'.repeat(40);
    const kept = new Map();
    const ask = asker(project, { answer: (k) => kept.get(k), remember: (k, v) => kept.set(k, v) });
    const { calls } = gitCalls(() => {
      for (const c of reachable) assert.equal(ask.isAncestor(c, tip), true, c);
      for (const c of side) assert.equal(ask.isAncestor(c, tip), false, c);
      assert.equal(ask.isAncestor(missing, tip), false);
    });
    assert.equal(calls.filter((c) => c.args[0] === 'rev-list').length, 1);
    const single = calls.filter((c) => c.args[0] === 'merge-base' && c.args.includes(tip));
    assert.ok(single.length <= 5, `${single.length} merge-base calls`);
    for (const c of side) assert.equal(kept.has(`a:${c}:${tip}`), false);
    assert.equal(kept.has(`a:${missing}:${tip}`), false);
    assert.ok([...kept.keys()].filter((k) => k.startsWith('a:')).length <= 5, [...kept.keys()].join(' '));
  });
});
