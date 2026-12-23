// DH-2776: a landing's push that finds a ref locked in the remote waits and is sent again. Real git and a real lock file;
// the waits are replaced through Atomics.wait. A file of its own, since test/integrate-ledger-race.test.mjs takes minutes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, ledgerTip, makeProject } from './backlog-helpers.mjs';
import { push } from '../src/integrate.mjs';
import { privateRoute } from './private-route-fixture.mjs';

function landing(route) {
  let p = makeProject();
  if (route) {
    fs.writeFileSync(path.join(p.project, 'harness.json'), '{}\n');
    git(p.project, 'add', 'harness.json');
    git(p.project, 'commit', '-qm', 'manifest');
    p = privateRoute(p);
  }
  const { root, project } = p;
  const remote = p.privateRepo ?? p.remote;
  const target = git(project, 'rev-parse', 'HEAD');
  const commit = (tree, parent, message) => git(project, 'commit-tree', `${tree}^{tree}`, ...(parent ? ['-p', parent] : []), '-m', message);
  const ledger = commit(target, null, 'ledger');
  git(project, 'push', '-q', remote, `${ledger}:refs/heads/hb/backlog`);
  const candidate = commit(target, target, 'candidate');
  const fence = commit(ledger, ledger, 'fence');
  const other = commit(ledger, ledger, 'other ledger write');
  // Each push writes the locale git gave its hook.
  const sent = path.join(root, 'sent');
  fs.writeFileSync(path.join(project, '.git/hooks/pre-push'), `#!/bin/sh\necho "$LC_ALL" >> '${sent.replaceAll('\\', '/')}'\n`, { mode: 0o755 });
  const lock = path.join(remote, 'refs/heads/hb/backlog.lock');
  fs.writeFileSync(lock, '', { flag: 'wx' });
  const tips = () => [git(remote, 'rev-parse', 'refs/heads/main'), ledgerTip(remote)];
  // Pushes with every wait answered by onWait; returns the result, the waits and the locale of each push.
  const land = (onWait = () => {}) => {
    const waits = [];
    const { wait } = Atomics;
    const locale = process.env.LC_ALL;
    process.env.LC_ALL = 'de_DE.UTF-8';
    Atomics.wait = (cell, index, value, ms) => { waits.push(ms); onWait(); return 'timed-out'; };
    try {
      const result = push(project, { integration: 'main', target }, candidate, 'run-1', '0123456789abcdef', fence, ledger, p.route);
      return { result, waits, locales: fs.readFileSync(sent, 'utf8').trim().split('\n') };
    } finally {
      Atomics.wait = wait;
      if (locale === undefined) delete process.env.LC_ALL; else process.env.LC_ALL = locale;
    }
  };
  return { ...p, remote, target, ledger, candidate, fence, other, lock, tips, land };
}

test('a lock that goes during the first wait: the landing is pushed and proved', () => {
  const p = landing();
  const { result, waits, locales } = p.land(() => fs.unlinkSync(p.lock));
  assert.equal(result.error, undefined);
  assert.deepEqual([result.proof?.from, result.proof?.to], [p.target, p.candidate]);
  assert.deepEqual(waits, [1000]);
  assert.deepEqual(locales, ['C', 'C']);
  assert.deepEqual(p.tips(), [p.candidate, p.fence]);
});

for (const route of [false, true]) {
  test(`a lock that stays: nothing moves and the refusal says what to do${route ? ', without a path on a private remote' : ''}`, () => {
    const p = landing(route);
    const { result, waits, locales } = p.land();
    assert.equal(result.proof, undefined);
    assert.ok(!result.ledgerRace);
    assert.match(result.error, /^push failed after 4 attempts: another hb or git process holds the lock on refs\/heads\/hb\/backlog.*nothing was written/);
    if (route) {
      assert.ok(result.error.includes(p.route.alias), result.error);
      assert.ok(!result.error.includes(path.basename(p.root)), result.error);
    } else assert.equal(fs.realpathSync(result.error.match(/delete (.+\.lock)$/)[1]), fs.realpathSync(p.lock));
    assert.deepEqual(waits, [1000, 2000, 4000]);
    assert.equal(locales.length, 4);
    assert.deepEqual(p.tips(), [p.target, p.ledger]);
  });
}

test('a ledger that moved during the wait is a ledger race', () => {
  const p = landing();
  const { result, waits } = p.land(() => { fs.unlinkSync(p.lock); git(p.remote, 'fetch', '-q', p.project, `${p.other}:refs/heads/hb/backlog`); });
  assert.equal(result.proof, undefined);
  assert.equal(result.ledgerRace, true);
  assert.deepEqual(waits, [1000]);
  assert.deepEqual(p.tips(), [p.target, p.other]);
});
