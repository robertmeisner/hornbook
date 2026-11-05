// DH-112: the workflow gate's fetches (load-task, load-findings) retry a lost ref-lock race with another git process,
// as hb task does (DH-90). End-to-end: these start the real gate with the git counter and hold real lock files.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as ledger from '../components/backlog/lib/ledger.mjs';
import * as refLock from '../components/backlog/lib/ref-lock.mjs';
import { clone, git, setup, snapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const COUNTER = ['--import', pathToFileURL(path.join(import.meta.dirname, 'count-git.mjs')).href];
const REF = 'refs/remotes/origin/hb/backlog';
const AS = 'claude:coord';

// DH-1 at REFINING with an unadjudicated should finding, and a second clone `other` of the same remote.
const race = () => snapshot('gate race', () => {
  const p = setup(1);
  const rev = 'claude:reviewer';
  task(p.project, ['record', 'DH-1', 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings: [{ id: 'F1', severity: 'should', text: 'Tighten the scope.' }] })], { as: rev, env: { HB_SESSION: 's-rev' } });
  const other = clone(p.root, p.remote, 'o');
  task(other, ['list', '--json']);
  return { ...p, other };
});
// origin's hb/backlog moves past the project's copy, so the gate's fetch must update the held ref.
const move = (p, title) => task(p.other, ['new', title], { as: AS });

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
const OUT = { 'load-task': 'task.json', 'load-findings': 'selection.json' };
const gateArgs = (cmd) => {
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  const log = path.join(tmp(), 'git.log');
  return { art, log, full: [...COUNTER, GATE, cmd, art, ...MSG[cmd]], env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_TEST_GIT_LOG: log } };
};
const runGate = (project, cmd) => {
  const { art, log, full, env } = gateArgs(cmd);
  return { ...spawnSync(process.execPath, full, { cwd: project, encoding: 'utf8', env }), art, log };
};
// Starts the gate without waiting; once the log shows a failed fetch (or after 20 s) `act` runs once.
function startGate(project, cmd, act) {
  const { art, log, full, env } = gateArgs(cmd);
  const child = spawn(process.execPath, full, { cwd: project, env });
  let stdout = '', stderr = '', acted = false;
  child.stdout.on('data', (d) => { stdout += d; });
  child.stderr.on('data', (d) => { stderr += d; });
  const guard = Date.now() + 20000;
  const timer = setInterval(() => {
    if (!acted && (failed(lines(log)) || Date.now() > guard)) { acted = true; act(); }
  }, 10);
  return new Promise((resolve) => child.on('close', (status) => { clearInterval(timer); resolve({ status, stdout, stderr, log, art }); }));
}
const out = (res, cmd) => JSON.parse(fs.readFileSync(path.join(res.art, OUT[cmd]), 'utf8'));

describe('gate fetch race', () => {
  test('the lock-race helpers live in ref-lock.mjs and the ledger re-exports them', () => {
    assert.equal(refLock.LOCK_ATTEMPTS, 5);
    for (const name of ['isLockRace', 'lockRetry', 'fetchFailure']) assert.equal(ledger[name], refLock[name], name);
  });

  test('both gate fetches succeed after a lost race once the lock is released', async () => {
    const p = race();
    const lock = lockOf(p.project, REF);
    for (const cmd of ['load-task', 'load-findings']) {
      move(p, `Other ${cmd}`);
      hold(lock);
      let res;
      try { res = await startGate(p.project, cmd, () => fs.rmSync(lock, { force: true })); } finally { fs.rmSync(lock, { force: true }); }
      assert.equal(res.status, 0, res.stderr);
      assert.ok(failedThenOk(lines(res.log)), fs.readFileSync(res.log, 'utf8'));
      if (cmd === 'load-task') assert.equal(out(res, cmd).id, 'DH-1');
      else assert.ok(out(res, cmd).findings.some((f) => f.finding === 'F1'), JSON.stringify(out(res, cmd)));
    }
  });

  test('a lock held throughout fails after five fetches', () => {
    const p = race();
    const lock = lockOf(p.project, REF);
    move(p, 'Other');
    hold(lock);
    try {
      for (const [cmd, fail] of [['load-task', 'cannot fetch the ledger'], ['load-findings', 'cannot fetch']]) {
        const res = runGate(p.project, cmd);
        assert.equal(res.status, 1, res.stderr);
        assert.ok(res.stderr.includes(`GATE FAILED: ${fail} after 5 attempts:`), res.stderr);
        assert.match(res.stderr, /File exists/);
        assert.equal(fetchesOf(res.log).length, 5);
        assert.equal(fs.existsSync(path.join(res.art, OUT[cmd])), false);
      }
    } finally { fs.rmSync(lock, { force: true }); }
  });

  test('without a race each gate fetches once; another failure is not retried', () => {
    const p = race();
    move(p, 'Other');
    for (const cmd of ['load-task', 'load-findings']) {
      const res = runGate(p.project, cmd);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(fetchesOf(res.log).length, 1);
    }
    git(p.project, 'remote', 'set-url', 'origin', path.join(tmp(), 'missing'));
    for (const [cmd, fail] of [['load-task', 'cannot fetch the ledger'], ['load-findings', 'cannot fetch']]) {
      const res = runGate(p.project, cmd);
      assert.equal(res.status, 1, res.stderr);
      assert.ok(res.stderr.includes(`GATE FAILED: ${fail}: `), res.stderr);
      assert.doesNotMatch(res.stderr, /after 5 attempts/);
      assert.equal(fetchesOf(res.log).length, 1);
      assert.equal(fs.existsSync(path.join(res.art, OUT[cmd])), false);
    }
  });
});
