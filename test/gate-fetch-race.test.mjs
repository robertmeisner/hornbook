// DH-112: the workflow gate's fetches (load-task, load-findings) retry a lost ref-lock race with another git process,
// as hb task does (DH-90). End-to-end: these start the real gate with the git counter and hold real lock files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as ledger from '../components/backlog/lib/ledger.mjs';
import * as refLock from '../components/backlog/lib/ref-lock.mjs';
import { clone, git, ledgerTip, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { preloadArgs } from './runtime-fakes.cjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const COUNTER = preloadArgs(path.join(import.meta.dirname, 'count-git.mjs'));
const REF = 'refs/remotes/origin/hb/backlog';
const AS = 'claude:coord';

// DH-1 at REFINING with an unadjudicated blocker finding, and a second clone `other` of the same remote.
// Built once and shared by the tests in order: the gate only reads, and each test restores what it changes.
let fixture;
const race = () => (fixture ??= (() => {
  const p = setup(1);
  const rev = 'claude:reviewer';
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'F1', severity: 'blocker', text: 'Tighten the scope.' }] })], { as: rev, env: { HB_SESSION: 's-rev' } });
  const other = clone(p.root, p.remote, 'o');
  return { ...p, other };
})());
// origin's hb/backlog moves past the project's copy, so the gate's fetch must update the held ref.
let moves = 0;
const ahead = (p) => { if (git(p.project, 'rev-parse', REF) === ledgerTip(p.remote)) task(p.other, ['new', `Other ${++moves}`], { as: AS }); };

const lockOf = (project, ref) => path.resolve(project, git(project, 'rev-parse', '--git-path', `${ref}.lock`));
const hold = (file) => fs.writeFileSync(file, '');
const lines = (log) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const fetchesOf = (log) => lines(log).filter((l) => l.args[0] === 'fetch');
const failed = (ls) => ls.some((l) => l.args[0] === 'fetch' && l.status !== 0);
const failedThenOk = (ls) => {
  const f = ls.filter((l) => l.args[0] === 'fetch');
  const i = f.findIndex((l) => l.status !== 0);
  return i >= 0 && f.slice(i + 1).some((l) => l.status === 0);
};

const MSG = { 'load-task': ['DH-1'], 'load-findings': ['DH-1', 'task'] };
const FAIL = { 'load-task': 'cannot fetch the ledger', 'load-findings': 'cannot fetch' };
const OUT = { 'load-task': 'task.json', 'load-findings': 'selection.json' };
const gateArgs = (cmd) => {
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  const log = path.join(tmp(), 'git.log');
  return { art, log, full: [...COUNTER, GATE, cmd, art, ...MSG[cmd]], env: { ...process.env, NODE_OPTIONS: '', HB_ACTOR: '', HB_SESSION: '', HB_TEST_GIT_LOG: log } };
};
// Starts both gate commands at once in the project. With `act`, test/count-git.mjs holds each gate after its first
// failed fetch until `act` has run and the release file exists, so no retry depends on the test being scheduled within
// the production retry pause. HANDSHAKE_MS bounds the handshake: a timeout or an early exit kills both gates, removes
// `lock` and fails with their output and git logs. Without `act` neither gate can update a ref (origin unchanged, the ref
// locked or origin missing), so they cannot race each other. Each log counts only its own gate's fetches.
const HANDSHAKE_MS = 45000;
async function startGates(project, act, lock, extra = {}) {
  const runs = Object.keys(MSG).map((cmd) => ({ cmd, ...gateArgs(cmd) }));
  const release = act ? path.join(tmp(), 'release') : null;
  const procs = runs.map(({ cmd, art, log, full, env }) => {
    const child = spawn(process.execPath, full, { cwd: project, env: { ...env, ...extra, ...(act && { HB_TEST_GIT_HOLD: 'fetch', HB_TEST_GIT_RELEASE: release }) }, windowsHide: true });
    let status = null, stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const exited = new Promise((resolve) => child.on('close', (s) => { status = s; resolve(); }));
    return { cmd, art, log, child, exited, get status() { return status; }, get stdout() { return stdout; }, get stderr() { return stderr; } };
  });
  if (act) {
    const end = performance.now() + HANDSHAKE_MS;
    while (!procs.every((p) => failed(lines(p.log)))) {
      if (procs.some((p) => p.status !== null) || performance.now() > end) {
        for (const p of procs) p.child.kill('SIGKILL');
        if (lock) fs.rmSync(lock, { force: true });
        await Promise.all(procs.map((p) => p.exited));
        const why = (p) => (p.status === null ? `no failed fetch within ${HANDSHAKE_MS} ms` : `exited ${p.status} before a failed fetch`);
        throw new Error(procs.map((p) => [`gate ${p.cmd}: ${why(p)}`, `stderr:\n${p.stderr}`, `stdout:\n${p.stdout}`, `git:\n${fs.existsSync(p.log) ? fs.readFileSync(p.log, 'utf8') : '(no log)'}`].join('\n')).join('\n\n'));
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    try { act(); } finally { fs.writeFileSync(release, ''); }
  }
  await Promise.all(procs.map((p) => p.exited));
  return procs.map((p) => ({ cmd: p.cmd, status: p.status, stdout: p.stdout, stderr: p.stderr, log: p.log, art: p.art }));
}
const out = (res, cmd) => JSON.parse(fs.readFileSync(path.join(res.art, OUT[cmd]), 'utf8'));

describe('gate fetch race', () => {
  test('the lock-race helpers live in ref-lock.mjs and the ledger re-exports them', () => {
    assert.equal(refLock.LOCK_ATTEMPTS, 5);
    for (const name of ['isLockRace', 'lockRetry', 'fetchFailure']) assert.equal(ledger[name], refLock[name], name);
  });

  test('without a race each gate fetches once', async () => {
    const p = race();
    assert.equal(git(p.project, 'rev-parse', REF), ledgerTip(p.remote));
    for (const res of await startGates(p.project)) {
      assert.equal(res.status, 0, res.stderr);
      assert.equal(fetchesOf(res.log).length, 1);
    }
  });

  test('a lock held throughout fails after five fetches', async () => {
    const p = race();
    const lock = lockOf(p.project, REF);
    ahead(p);
    hold(lock);
    try {
      for (const res of await startGates(p.project)) {
        assert.equal(res.status, 1, res.stderr);
        assert.ok(res.stderr.includes(`GATE FAILED: ${FAIL[res.cmd]} after 5 attempts:`), res.stderr);
        assert.match(res.stderr, /File exists/);
        assert.equal(fetchesOf(res.log).length, 5);
        assert.equal(fs.existsSync(path.join(res.art, OUT[res.cmd])), false);
      }
    } finally { fs.rmSync(lock, { force: true }); }
  });

  // Both gates lose the race together and then contend with each other, as two runs starting at once do;
  // the held-lock test already moved origin, so this reuses that move.
  test('both gate fetches succeed after a lost race once the lock is released', async () => {
    const p = race();
    const lock = lockOf(p.project, REF);
    ahead(p);
    hold(lock);
    let both;
    try { both = await startGates(p.project, () => fs.rmSync(lock, { force: true }), lock); } finally { fs.rmSync(lock, { force: true }); }
    for (const res of both) {
      assert.equal(res.status, 0, res.stderr);
      assert.ok(failedThenOk(lines(res.log)), fs.readFileSync(res.log, 'utf8'));
      if (res.cmd === 'load-task') assert.equal(out(res, res.cmd).id, 'DH-1');
      else assert.ok(out(res, res.cmd).findings.some((f) => f.finding === 'F1'), JSON.stringify(out(res, res.cmd)));
    }
  });

  test('another fetch failure is not retried', async () => {
    const p = race();
    const url = git(p.project, 'remote', 'get-url', 'origin');
    git(p.project, 'remote', 'set-url', 'origin', path.join(tmp(), 'missing'));
    try {
      for (const res of await startGates(p.project)) {
        assert.equal(res.status, 1, res.stderr);
        assert.ok(res.stderr.includes(`GATE FAILED: ${FAIL[res.cmd]}: `), res.stderr);
        assert.doesNotMatch(res.stderr, /after 5 attempts/);
        assert.equal(fetchesOf(res.log).length, 1);
        assert.equal(fs.existsSync(path.join(res.art, OUT[res.cmd])), false);
      }
    } finally { git(p.project, 'remote', 'set-url', 'origin', url); }
  });

  // DH-1495: test/count-git.mjs answers each gate's first fetch with a lost connection, without running it.
  test('a fetch whose connection was reset once is fetched again after 1 s and the gate passes', async () => {
    const p = race();
    ahead(p);
    const reset = { HB_TEST_GIT_FAIL_ONCE: 'fetch', HB_TEST_GIT_FAIL_ERR: "fatal: unable to access 'https://github.com/o/r.git/': Recv failure: Connection reset by peer" };
    for (const res of await startGates(p.project, null, null, reset)) {
      assert.equal(res.status, 0, res.stderr);
      // Both gates fetch again after the same wait, so one may also lose a lock race to the other and retry that.
      const statuses = fetchesOf(res.log).map((l) => l.status);
      assert.equal(statuses[0], 128, JSON.stringify(statuses));
      assert.equal(statuses.filter((s) => s === 128).length, 1, JSON.stringify(statuses));
      assert.equal(statuses.at(-1), 0, JSON.stringify(statuses));
      if (res.cmd === 'load-task') assert.equal(out(res, res.cmd).id, 'DH-1');
      else assert.ok(out(res, res.cmd).findings.some((f) => f.finding === 'F1'), JSON.stringify(out(res, res.cmd)));
    }
    assert.equal(git(p.project, 'rev-parse', REF), ledgerTip(p.remote));
  });

  // DH-2638: test/count-git.mjs answers each gate's first fetch as a git that printed nothing. A second try would pass.
  for (const [how, result, ending] of [
    ['was ended by a signal', { status: null, signal: 'SIGKILL' }, 'Git printed nothing; it was ended by signal SIGKILL'],
    ['ended with status 128', { status: 128 }, 'Git printed nothing; exit status 128'],
    ['could not start', { status: null, stdout: null, stderr: null, output: null, error: { code: 'ENOENT', syscall: 'spawnSync git', message: 'spawnSync git ENOENT' } }, 'Git could not run (ENOENT: spawnSync git ENOENT)'],
  ]) {
    const silent = { HB_TEST_GIT_FAIL_ONCE: 'fetch', HB_TEST_GIT_FAIL_RESULT: JSON.stringify(result) };
    test(`a gate whose silent git ${how} says so and does not fetch again`, async () => {
      for (const res of await startGates(race().project, null, null, silent)) {
        assert.equal(res.status, 1, res.stderr);
        assert.equal(res.stderr.trim(), `GATE FAILED: ${FAIL[res.cmd]}: ${ending}`);
        assert.equal(fetchesOf(res.log).length, 1);
      }
    });

    test(`the task notes of a run whose silent git ${how} say so`, () => {
      const { art, log, env } = gateArgs('load-task');
      writeJsonFile(art, 'provenance.json', { criteriaSnapshot: { id: 'DH-1', version: '' } });
      writeJsonFile(art, 'implement-status.json', { complete: false, remaining: ['run: finish'] });
      const res = spawnSync(process.execPath, [...COUNTER, GATE, 'implement-complete', art], { cwd: race().project, env: { ...env, ...silent }, encoding: 'utf8', windowsHide: true });
      const notes = path.join(art, 'task-notes.md');
      assert.ok(fs.existsSync(notes), res.stderr);
      assert.ok(fs.readFileSync(notes, 'utf8').includes(`\n\ncannot fetch the ledger: ${ending}\n\n`), fs.readFileSync(notes, 'utf8'));
      assert.equal(fetchesOf(log).length, 1);
    });
  }
});
