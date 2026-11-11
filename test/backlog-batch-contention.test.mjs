import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { casWrite } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, run, task } from './backlog-helpers.mjs';
const tipOf = (p) => git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const ok = (r) => { assert.equal(r.status, 0, r.stderr); return r; };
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
  let pushes = 0;
  const spawn = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    if (command === 'git' && options?.cwd === project && args[0] === 'push') pushes++;
    return spawn.call(this, command, args, options);
  };
  syncBuiltinESMExports();
  let r;
  try { r = ok(run(project, ['new', '--batch', file, '--json'], { as: 'claude:coord' })); }
  finally { cp.spawnSync = spawn; syncBuiltinESMExports(); }
  assert.equal(pushes, 1);
  assert.deepEqual(JSON.parse(r.stdout), { ids: ['DH-2', 'DH-3'] });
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
  fs.rmSync(hook);
  const otherLock = clone(root, remote, 'lock-contender');
  git(otherLock, 'fetch', '-q', 'origin', 'refs/heads/hb/backlog:refs/remotes/origin/hb/backlog');
  const base = git(otherLock, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  const moved = git(otherLock, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent write');
  const marker = path.join(root, 'lock-race');
  fs.writeFileSync(path.join(project, '.git/hooks/pre-push'), `#!/bin/sh\nif [ ! -f '${marker}' ]; then\n  touch '${marker}'\n  git -C '${otherLock}' push -q origin '${moved}:refs/heads/hb/backlog'\nfi\n`, { mode: 0o755 });
  const locked = casWrite(project, () => ({ message: 'mine', changes: new Map([['notes/mine', 'mine']]) }));
  assert.equal(locked.attempts, 2);
  assert.equal(git(project, 'rev-parse', `${locked.commit}^`), moved);
});

test('an atomic write re-reads a task branch that moved before its lease was sent', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'branch-contender');
  const original = git(project, 'rev-parse', 'origin/main');
  const ref = 'refs/heads/hb/task/DH-88';
  git(project, 'push', '-q', 'origin', `${original}:${ref}`);
  const moved = git(other, 'commit-tree', `${original}^{tree}`, '-p', original, '-m', 'branch move');
  let calls = 0;
  const result = casWrite(project, (_base, attempt) => {
    calls++;
    if (attempt) return null;
    git(other, 'push', '-q', 'origin', `${moved}:${ref}`);
    return { message: 'claim', changes: new Map([['notes/claim', 'claim']]), extraRefs: [`${original}:${ref}`], leases: [`${ref}:${original}`] };
  });
  assert.equal(calls, 2);
  assert.equal(result.unchanged, true);
  assert.equal(git(remote, 'rev-parse', ref), moved);
});
