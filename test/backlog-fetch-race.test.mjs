// DH-90: a ledger fetch, a claim's fetch and the ref update after a push retry a lost ref-lock race with another git
// process. End-to-end: these start the real program with the git counter and hold real lock files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import cp, { spawn } from 'node:child_process';
import { preloadArgs, syncBuiltins } from './runtime-fakes.cjs';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { isLockRace } from '../components/backlog/lib/ledger.mjs';
import { clone, git, ledgerTip, refine, run, setup, sharedSnapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const COUNTER = preloadArgs(path.join(path.dirname(fileURLToPath(import.meta.url)), 'count-git.mjs'));
const REF = 'refs/remotes/origin/hb/backlog';
// The fetch's private copy of the ledger, which the fetch itself writes; hb then moves REF from it (DH-1864).
const FETCHED = 'refs/hb/fetched/origin/hb/backlog';
const MAIN = '+refs/heads/main:refs/remotes/origin/main';
const AS = 'claude:coord';

// DH-1 READY, DH-2 a draft, and a second clone `other` of the same remote. One migrate write makes the two tasks:
// the fetches, ref updates and claims below are what this file checks, not how DH-1 became READY.
const race = () => sharedSnapshot('fetch-race race', () => {
  const p = setup(0);
  const entry = (id, legacyStage) => ({
    meta: {
      id, title: id === 'DH-1' ? 'Task 1' : 'Task 2', labels: [], dependencies: [], ordinal: Number(id.split('-')[1]),
      po: 'human:robert', owner: 'human:robert', coordinator: 'claude:coord', implementer: 'pool:agents',
      baseline: 'main', integration: 'main', environment: 'local', paths: [`src/${id.toLowerCase()}`], permissions: 'none',
    },
    sections: {
      description: `Do ${id}.`, scope: 'The change.', excluded: 'Everything else.',
      acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: 'Build it',
    },
    legacyStage, history: `migrated test fixture ${id}`,
  });
  task(p.project, ['migrate', '--manifest', writeJsonFile(tmp(), 'race.json', { schema: 1, tasks: [entry('DH-1', 'READY'), entry('DH-2', 'REFINING')] }), '--json'], { as: AS });
  const other = clone(p.root, p.remote, 'o');
  task(other, ['list', '--json']);
  return { ...p, other };
});

const lockOf = (project, ref) => path.resolve(project, git(project, 'rev-parse', '--git-path', `${ref}.lock`));
const hold = (file) => fs.writeFileSync(file, '');
const lines = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const fetchesOf = (log) => lines(log).filter((l) => l.args[0] === 'fetch');
const updatesOf = (log) => lines(log).filter((l) => l.args[0] === 'update-ref');
// Runs the task script in this process, counting its git processes with a spawnSync patch and writing the same log
// lines test/count-git.mjs writes, so the assertions read one shape. `before(args)` and `after(args, result)` run around
// each git process.
const counted = (project, args, env = {}, as, { before, after } = {}) => {
  const log = path.join(tmp(), 'git.log');
  const rows = [];
  const original = cp.spawnSync;
  cp.spawnSync = function spawnSync(command, a, options) {
    if (command === 'git') before?.(a);
    const start = performance.now();
    const result = original.call(this, command, a, options);
    if (command === 'git') after?.(a, result);
    if (command === 'git') rows.push(JSON.stringify({ args: a, status: result.status, ms: Math.round(performance.now() - start) }));
    return result;
  };
  syncBuiltins();
  let res;
  // The cases here read after another clone changed the ledger or hold a lock, so no read may reuse a fetch (DH-1251).
  try { res = run(project, args, { as, env: { HB_FETCH_WINDOW: '0', ...env } }); } finally { cp.spawnSync = original; syncBuiltins(); }
  fs.writeFileSync(log, rows.length ? `${rows.join('\n')}\n` : '');
  return { ...res, log };
};
const tasksOnOrigin = (remote) => git(remote, 'ls-tree', '--name-only', 'refs/heads/hb/backlog', 'tasks/').split('\n');
// Task files are named "<id> - <title with dashes for spaces>.md".
const has = (remote, title) => tasksOnOrigin(remote).some((f) => f.toLowerCase().endsWith(` - ${title.replaceAll(' ', '-').toLowerCase()}.md`));

// The program is held by test/count-git.mjs after the failed git command `when` names until the test has run `act`, so
// the retry comes after the act however long the test takes to see the failure. `when` reads the git log, which the
// hold writes before it waits; HANDSHAKE_MS bounds that wait, and a timeout or an early exit kills the program,
// removes `lock` and fails with the program's output and git log.
const HANDSHAKE_MS = 45000;
const diagnostics = (what, args, { status, stdout, stderr, log }) => [
  `${what}; task.mjs ${args.join(' ')}`,
  `status: ${status}`,
  `stderr:\n${stderr}`,
  `stdout:\n${stdout}`,
  `git:\n${fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '(no log)'}`,
].join('\n');
// Starts the program as run() does, but without waiting; `when(lines)` true runs `act` once, then the exit is awaited.
// `count: false` skips the git counter for a run whose log the test does not read.
async function start(project, args, { as, env = {}, when, act, lock, count = true } = {}) {
  const dir = tmp();
  const log = path.join(dir, 'git.log');
  const release = path.join(dir, 'release');
  const held = when ? { HB_TEST_GIT_HOLD: when.cmd, HB_TEST_GIT_RELEASE: release } : {};
  const full = [...(count ? COUNTER : []), path.join(project, '.harness/bin/task.mjs'), ...args, ...(as ? ['--as', as] : [])];
  const child = spawn(process.execPath, full, { cwd: project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0', ...(count && { HB_TEST_GIT_LOG: log }), ...held, ...env }, windowsHide: true });
  let status = null, stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const exited = new Promise((resolve) => child.on('close', (s) => { status = s; resolve(); }));
  if (when) {
    const end = performance.now() + HANDSHAKE_MS;
    while (!when(lines(log))) {
      if (status !== null || performance.now() > end) {
        child.kill('SIGKILL');
        if (lock) fs.rmSync(lock, { force: true });
        await exited;
        throw new Error(diagnostics(status === null ? `no failed ${when.cmd} within ${HANDSHAKE_MS} ms` : `exited ${status} before a failed ${when.cmd}`, args, { status, stdout, stderr, log }));
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    try { act(); } finally { fs.writeFileSync(release, ''); }
  }
  await exited;
  return { status, stdout, stderr, log };
}
const failed = (cmd, match = () => true) => Object.assign((ls) => ls.some((l) => l.args[0] === cmd && l.status !== 0 && match(l)), { cmd });
const failedThenOk = (ls, match = () => true) => {
  const f = ls.filter((l) => l.args[0] === 'fetch' && match(l));
  const i = f.findIndex((l) => l.status !== 0);
  return i >= 0 && f.slice(i + 1).some((l) => l.status === 0);
};

describe('ledger fetch race', () => {
  test('isLockRace names the lock-race messages only', () => {
    const a = 'a'.repeat(40), b = 'b'.repeat(40);
    for (const t of [
      `error: cannot lock ref '${REF}': is at ${a} but expected ${b}`,
      `error: cannot lock ref '${REF}': Unable to create 'C:/p/.git/${REF}.lock': File exists.`,
      "error: could not delete reference refs/remotes/origin/hb/x: Unable to create 'C:/p/.git/packed-refs.lock': File exists.",
      `fatal: update_ref failed for ref '${REF}': cannot lock ref '${REF}': reference already exists`,
    ]) assert.equal(isLockRace(t), true, t);
    for (const t of [
      "fatal: 'C:/nowhere' does not appear to be a git repository",
      'fatal: Could not read from remote repository.',
      "error: cannot lock ref 'refs/remotes/origin/hb/x/y': 'refs/remotes/origin/hb/x' exists; cannot create 'refs/remotes/origin/hb/x/y'",
      `fatal: update_ref failed for ref '${REF}': cannot lock ref '${REF}': unable to resolve reference '${REF}'`,
      '',
    ]) assert.equal(isLockRace(t), false, t);
  });

  test('a write and a read survive a fetch that lost the race', async () => {
    const p = race();
    const lock = lockOf(p.project, FETCHED);
    task(p.other, ['new', 'Other'], { as: AS });
    fs.writeFileSync(path.join(commonDir(p.project), 'hb/last-fetch'), `${Date.now()}\n`);
    hold(lock);
    const w = await start(p.project, ['new', 'Mine'], { as: AS, env: { HB_FETCH_WINDOW: '30' }, when: failed('fetch'), act: () => fs.rmSync(lock), lock });
    assert.equal(w.status, 0, w.stderr);
    assert.ok(has(p.remote, 'Other') && has(p.remote, 'Mine'), tasksOnOrigin(p.remote).join('\n'));
    assert.ok(failedThenOk(lines(w.log)), fs.readFileSync(w.log, 'utf8'));

    task(p.other, ['new', 'Other 2'], { as: AS });
    hold(lock);
    const r = await start(p.project, ['list', '--json'], { when: failed('fetch'), act: () => fs.rmSync(lock), lock });
    assert.equal(r.status, 0, r.stderr);
    assert.ok(JSON.parse(r.stdout).tasks.some((t) => t.title === 'Other 2'));
    assert.ok(failedThenOk(lines(r.log)), fs.readFileSync(r.log, 'utf8'));
  });

  test('a lock held throughout fails after five fetches; no race or another failure is not retried', () => {
    const p = race();
    const lock = lockOf(p.project, FETCHED);
    task(p.other, ['new', 'Other'], { as: AS });
    const before = ledgerTip(p.remote);
    hold(lock);
    for (const [args, as] of [[['list', '--json']], [['new', 'Mine'], AS]]) {
      const t0 = performance.now();
      const res = counted(p.project, args, {}, as);
      const ms = performance.now() - t0;
      assert.equal(res.status, 1, res.stderr);
      assert.match(res.stderr, /cannot fetch hb\/backlog from origin after 5 attempts/);
      assert.match(res.stderr, /File exists/);
      assert.equal(fetchesOf(res.log).length, 5);
      assert.ok(ms >= 400, `${ms} ms`);
    }
    assert.equal(ledgerTip(p.remote), before);
    fs.rmSync(lock);

    // Without a race a read and a write each start one fetch, and the write no update-ref.
    const read = counted(p.project, ['list', '--json']);
    assert.equal(read.status, 0, read.stderr);
    assert.equal(fetchesOf(read.log).length, 1);
    const w = counted(p.project, ['new', 'Mine'], {}, AS);
    assert.equal(w.status, 0, w.stderr);
    assert.equal(fetchesOf(w.log).length, 1);
    assert.equal(updatesOf(w.log).length, 0);

    git(p.project, 'remote', 'set-url', 'origin', path.join(tmp(), 'missing'));
    const res = counted(p.project, ['list', '--json']);
    assert.equal(res.status, 1);
    assert.match(res.stderr, /cannot fetch hb\/backlog from origin:/);
    assert.doesNotMatch(res.stderr, /after 5 attempts/);
    assert.equal(fetchesOf(res.log).length, 1);
  });

  test('a ref update that loses throughout still writes, notes it and moves backlog/', () => {
    const p = race();
    const pre = ledgerTip(p.remote);
    assert.equal(git(p.project, 'rev-parse', REF), pre);
    const dir = path.join(p.project, 'backlog/tasks');
    const file = path.join(dir, fs.readdirSync(dir).find((f) => f.toLowerCase().startsWith('dh-2 - ')));
    const edited = fs.readFileSync(file, 'utf8').replace(/^ordinal: .*$/m, 'ordinal: 7');
    fs.writeFileSync(file, edited);
    const lock = lockOf(p.project, REF);
    hold(lock);
    const res = counted(p.project, ['save', 'DH-2'], {}, AS);
    assert.equal(res.status, 0, res.stderr);
    const pushed = ledgerTip(p.remote);
    assert.match(git(p.remote, 'show', `${pushed}:tasks/${path.basename(file)}`), /^ordinal: 7$/m);
    const updates = updatesOf(res.log);
    assert.equal(updates.length, 5);
    assert.ok(updates.every((u) => u.args[3] === pre), JSON.stringify(updates));
    assert.ok(res.stderr.includes(`note: wrote ${pushed.slice(0, 12)} to hb/backlog, but could not update ${REF}`), res.stderr);
    assert.equal(fs.existsSync(path.join(commonDir(p.project), 'hb/last-fetch')), false);
    assert.equal(git(path.join(p.project, 'backlog'), 'rev-parse', 'HEAD'), pushed);
    assert.equal(fs.readFileSync(file, 'utf8'), edited);
    assert.equal(git(path.join(p.project, 'backlog'), 'status', '--porcelain'), '');
    fs.rmSync(lock);
    const read = counted(p.project, ['list', '--json'], { HB_FETCH_WINDOW: '30' });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(fetchesOf(read.log).length, 1);
    assert.equal(JSON.parse(read.stdout).tasks.find((t) => t.id === 'DH-2').ordinal, 7);
  });

  test('a ref update that lost once lands, or leaves a ref another process moved alone', async () => {
    const p = race();
    const lock = lockOf(p.project, REF);
    hold(lock);
    const a = await start(p.project, ['new', 'Mine'], { as: AS, when: failed('update-ref'), act: () => fs.rmSync(lock), lock });
    assert.equal(a.status, 0, a.stderr);
    assert.doesNotMatch(a.stderr, /could not update/);
    assert.equal(git(p.project, 'rev-parse', REF), ledgerTip(p.remote));

    const pre = ledgerTip(p.remote);
    const x = git(p.project, 'commit-tree', `${pre}^{tree}`, '-p', pre, '-m', 'X');
    const loose = path.resolve(p.project, git(p.project, 'rev-parse', '--git-path', REF));
    hold(lock);
    const b = await start(p.project, ['new', 'Mine 2'], { as: AS, when: failed('update-ref'), act: () => { fs.writeFileSync(loose, `${x}\n`); fs.rmSync(lock); }, lock });
    assert.equal(b.status, 0, b.stderr);
    assert.doesNotMatch(b.stderr, /could not update/);
    assert.equal(git(p.project, 'rev-parse', REF), x);
    assert.ok(updatesOf(b.log).length && updatesOf(b.log).every((u) => u.status !== 0), fs.readFileSync(b.log, 'utf8'));
  });

  test('two writes started together in one repository both land', async () => {
    const p = race();
    for (let round = 1; round <= 3; round++) {
      task(p.other, ['new', `Other ${round}`], { as: AS });
      const both = await Promise.all(['a', 'b'].map((k) => start(p.project, ['new', `Mine ${round}${k}`], { as: AS, count: false })));
      for (const r of both) assert.equal(r.status, 0, r.stderr);
    }
    for (let round = 1; round <= 3; round++) for (const t of [`Other ${round}`, `Mine ${round}a`, `Mine ${round}b`]) assert.ok(has(p.remote, t), `${t}: ${tasksOnOrigin(p.remote).join(', ')}`);
  });

  test('a claim retries its fetch of the integration branch', () => {
    const p = race();
    const land = () => {
      fs.appendFileSync(path.join(p.other, 'app.txt'), 'more\n');
      git(p.other, 'commit', '-qam', 'more');
      git(p.other, 'push', '-q', 'origin', 'main');
      return git(p.remote, 'rev-parse', 'refs/heads/main');
    };
    const lock = lockOf(p.project, 'refs/remotes/origin/main');
    const own = (args) => args[0] === 'fetch' && args.includes(MAIN);
    // The read of the backlog has brought main, so main moves once more and the lock is taken just before the claim's own
    // fetch of it (DH-3116).
    const meet = () => { let main = null; return { main: () => main, before: (args) => { if (main === null && own(args)) { main = land(); hold(lock); } } }; };
    const throughout = meet();
    const held = counted(p.project, ['claim', 'DH-1'], {}, 'codex:w1', throughout);
    assert.equal(held.status, 1);
    assert.match(held.stderr, /cannot fetch main from origin after 5 attempts/);
    assert.equal(fetchesOf(held.log).filter((l) => own(l.args)).length, 5);
    const claims = () => task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'claim');
    fs.rmSync(lock);
    assert.equal(claims().length, 0);
    const once = meet();
    const res = counted(p.project, ['claim', 'DH-1'], {}, 'codex:w1', { before: once.before, after: (args, { status }) => { if (own(args) && status !== 0) fs.rmSync(lock, { force: true }); } });
    assert.equal(res.status, 0, res.stderr);
    assert.ok(failedThenOk(lines(res.log), (l) => own(l.args)), fs.readFileSync(res.log, 'utf8'));
    assert.equal(claims().length, 1);
    // The claim pushes its task branch at its baseline.
    assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/task/DH-1'), once.main());
  });

  test('a lock held on the integration branch from the start ends a read after five tries and is named', () => {
    const p = race();
    fs.appendFileSync(path.join(p.other, 'app.txt'), 'v2\n');
    git(p.other, 'commit', '-qam', 'v2');
    git(p.other, 'push', '-q', 'origin', 'main');
    const ref = 'refs/remotes/origin/main', lock = lockOf(p.project, ref);
    hold(lock);
    const held = counted(p.project, ['list', '--json']);
    assert.equal(held.status, 1);
    assert.ok(held.stderr.includes(`git update-ref ${ref}: `) && held.stderr.includes('main.lock'), held.stderr);
    assert.equal(updatesOf(held.log).filter((l) => l.args.includes(ref)).length, 5);
    assert.equal(fetchesOf(held.log).length, 1);
    fs.rmSync(lock);
    assert.equal(counted(p.project, ['list', '--json']).status, 0);
    assert.equal(git(p.project, 'rev-parse', ref), git(p.remote, 'rev-parse', 'refs/heads/main'));
  });

  test('an integration branch whose name an old one blocks here is named in a note and ends no read', () => {
    const p = race();
    git(p.project, 'update-ref', 'refs/remotes/origin/release', 'origin/main');
    git(p.remote, 'update-ref', 'refs/heads/release/1', 'refs/heads/main');
    refine(p.project, 'DH-2', AS, { integration: 'release/1' });
    const res = counted(p.project, ['list', '--json']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /note: refs\/remotes\/origin\/release\/1 stays as it was: .*'refs\/remotes\/origin\/release' exists/);
  });

});
