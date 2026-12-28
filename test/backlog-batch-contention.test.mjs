import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import cp from 'node:child_process';
import { preloadArgs, syncBuiltins } from './runtime-fakes.cjs';
import path from 'node:path';
import { casWrite, setGitEnv, setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { clone, fixtures, git, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { ledgerPush, lostLock, withFirstPush } from './lock-race.mjs';
const tipOf = (p) => git(p, 'rev-parse', 'refs/remotes/origin/hb/backlog');
const ok = (r) => { assert.equal(r.status, 0, r.stderr); return r; };
test('batch creation validates all entries and writes ordered IDs in one commit', () => {
  const { project, root, remote } = fixtures.tasks(1);
  const file = path.join(root, 'batch.json');
  const before = tipOf(project);
  for (const value of ['{', '[]', '[{"title":"valid"},{"title":" "}]', '[{"title":"x","extra":1}]', '[{"title":"x","description":null}]']) {
    fs.writeFileSync(file, value);
    assert.notEqual(run(project, ['new', '--batch', file, '--json'], { as: 'claude:coord' }).status, 0);
    assert.equal(tipOf(project), before);
  }
  fs.writeFileSync(file, JSON.stringify([{ title: 'First', description: 'Details' }, { title: 'Second' }]));
  let pushes = 0;
  const originalSpawn = cp.spawnSync;
  cp.spawnSync = function (command, args, options) {
    if (command === 'git' && options?.cwd === project && args[0] === 'push') pushes++;
    return originalSpawn.call(this, command, args, options);
  };
  syncBuiltins();
  let r;
  try { r = ok(run(project, ['new', '--batch', file, '--json'], { as: 'claude:coord' })); }
  finally { cp.spawnSync = originalSpawn; syncBuiltins(); }
  assert.equal(pushes, 1);
  assert.equal(git(project, 'rev-parse', `${tipOf(project)}^`), before);
  assert.equal(task(project, ['show', 'DH-2', '--json']).sections.description, 'Details');
  assert.equal(task(project, ['show', 'DH-3', '--json']).meta.title, 'Second');

  const other = clone(root, remote, 'rival');
  git(project, 'push', '-q', 'origin', 'main:refs/heads/hb/integration');
  let moved;
  const retried = withFirstPush((spec) => {
    moved = casWrite(other, (base) => {
      const settings = JSON.parse(git(other, 'show', `${base}:hb.json`));
      assert.equal(settings.integration, 'main');
      settings.integration = 'hb/integration';
      return { message: 'Change default', changes: new Map([['hb.json', JSON.stringify(settings)]]) };
    }).commit;
    return cp.spawnSync('git', ['push', '--porcelain', 'origin', spec], { cwd: project, encoding: 'utf8', windowsHide: true });
  }, () => ok(run(project, ['new', '--batch', file, '--json'], { as: 'claude:coord' })));
  assert.equal(git(remote, 'rev-parse', 'hb/backlog^'), moved);
  const expected = (ids, defaultBranch) => ({ ids, targets: ids.map((id) => {
    const { meta } = task(project, ['show', id, '--json']);
    assert.deepEqual([meta.baseline, meta.integration], [defaultBranch, defaultBranch]);
    return { id, defaultBranch, baseline: { value: meta.baseline, origin: 'default' }, integration: { value: meta.integration, origin: 'default' } };
  }) });
  assert.deepEqual(JSON.parse(retried.stdout), expected(['DH-4', 'DH-5'], 'hb/integration'));
  assert.deepEqual(JSON.parse(r.stdout), expected(['DH-2', 'DH-3'], 'main'));

  const plain = task(project, ['new', '--batch', file], { as: 'claude:coord' });
  assert.match(plain, /^created DH-6, DH-7\n/);
  for (const id of ['DH-6', 'DH-7']) {
    const { meta } = task(project, ['show', id, '--json']);
    assert.ok(plain.includes(`${id} grooming baseline: ${meta.baseline} (project default)`), plain);
    assert.ok(plain.includes(`${id} integration branch: ${meta.integration} (project default)`), plain);
  }
});

test('ledger contention retries three races, stops at its limit, and reports hook rejection', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'contender');
  const plan = (n) => ({ message: `write ${n}`, changes: new Map([[`notes/${n}`, String(n)]]) });
  // The rival writes a ledger-wide record, which is every write's own, so its races count against the limit of 5.
  const rival = (n) => ({ message: `write ${n}`, changes: new Map([[`receipts/_global/${n}`, String(n)]]) });
  let races = 0;
  const result = casWrite(project, (_base, i) => {
    if (i < 3) casWrite(other, () => rival(`race-${races++}`));
    return plan('winner');
  });
  assert.equal(result.attempts, 4);
  assert.equal(git(project, 'show', `${result.commit}:notes/winner`), 'winner');
  assert.throws(() => casWrite(project, () => {
    casWrite(other, () => rival(`race-${races++}`));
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

const plan = (n) => ({ message: `write ${n}`, changes: new Map([[`notes/${n}`, String(n)]]) });
test('a push rejected with the lock text as its reason is rebuilt on the moved ledger', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'lock-text');
  let moved;
  let calls = 0;
  const result = withFirstPush((spec) => { const res = lostLock(other, spec); moved = res.moved; return res; },
    () => casWrite(project, () => { calls++; return plan('mine'); }));
  assert.equal(result.attempts, 2);
  assert.equal(calls, 2);
  assert.equal(git(project, 'rev-parse', `${result.commit}^`), moved);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/hb/backlog'), result.commit);
});

test('a refused push with the ledger unmoved, or one that never reached the remote, is reported after one attempt', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'unmoved');
  const hook = path.join(remote, 'hooks', 'pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  let tries = 0;
  assert.throws(() => casWrite(project, () => { tries++; return plan('refused'); }), (e) => e.message.startsWith('push failed') && !e.contention);
  assert.equal(tries, 1);
  fs.rmSync(hook);
  // Output without a rejection line (a lost connection) is not retried even though the ledger moved.
  tries = 0;
  assert.throws(() => withFirstPush((spec) => ({ ...lostLock(other, spec), status: 128, stdout: '', stderr: 'fatal: the remote end hung up unexpectedly\n' }),
    () => casWrite(project, () => { tries++; return plan('hung-up'); })), /^Error: push failed: fatal: the remote end hung up/);
  assert.equal(tries, 1);
});

test('competing single reviews each report the receipt added by their own commit after a retry', (t) => {
  const { root, remote, project } = fixtures.at('REVIEW');
  const other = clone(root, remote, 'rival');
  const { batchBaseline: base, inputs: { taskBranch: head } } = task(project, ['status', 'DH-1', '--json']);
  const file = writeJsonFile(root, 'review.json', { base, head, findings: [] });
  const args = ['record', 'DH-1', 'review', '--file', file, '--json'];
  let rival;
  const retried = withFirstPush((spec) => {
    rival = task(other, args, { as: 'claude:rival', cli: true });
    return cp.spawnSync('git', ['push', '--porcelain', 'origin', spec], { cwd: project, encoding: 'utf8', windowsHide: true });
  }, () => task(project, args, { as: 'codex:reviewer' }));
  assert.equal(git(remote, 'rev-parse', `${retried.ledger}^`), rival.ledger);
  t.diagnostic(`rival: ${JSON.stringify(rival)}\nretry: ${JSON.stringify(retried)}`);
  for (const [actor, result] of [['claude:rival', rival], ['codex:reviewer', retried]]) {
    const added = git(remote, 'diff-tree', '--no-commit-id', '--name-only', '--diff-filter=A', '-r', result.ledger, '--', 'receipts/DH-1');
    const saved = JSON.parse(git(remote, 'show', `${result.ledger}:${added}`));
    assert.deepEqual([saved.actor.id, saved.head], [actor, head]);
    assert.equal(result.receipt, added);
  }
});

test('hb task record-batch records its receipts once when another writer moves the ledger before its push', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'record-race');
  const version = task(project, ['show', 'DH-1', '--json']).version;
  const grill = { type: 'grill', task: 'DH-1', run: 'r1', node: 'n1', actor: { kind: 'workflow-node', id: 'archon:r1:n1', host: 'claude', session: 'r1', model: 'm' }, role: 'reviewer', taskVersion: version, findings: [] };
  const file = writeJsonFile(tmp(), 'b.json', { receipts: [grill] });
  const before = tipOf(project);
  const receipts = (ref) => git(project, 'ls-tree', '-r', '--name-only', ref, 'receipts/DH-1').split('\n').filter((f) => f.includes('-grill-')).length;
  const race = (mode) => ({ nodeArgs: preloadArgs(path.join(import.meta.dirname, 'lock-race.mjs')), cli: true, as: 'claude:coord',
    env: { HB_TEST_RACE: mode, HB_TEST_RACE_OTHER: other, HB_TEST_LEDGER_WAIT_MS: '1' } });
  const r = run(project, ['record-batch', '--file', file], race('once'));
  assert.equal(r.status, 0, r.stderr);
  const tip = tipOf(project);
  assert.equal(receipts(tip), receipts(before) + 1);
  // The rival write is an empty commit under the recorded one: the batch was rebuilt on it, not on the old tip.
  assert.equal(git(project, 'rev-parse', `${tip}^^{tree}`), git(project, 'rev-parse', `${before}^{tree}`));
  // A ledger that moves on every attempt ends with a plain sentence and status 75, and records nothing. The rival's
  // empty commits touch no record of DH-1, so the write gives up at the limit for unrelated races and names the last.
  const lost = run(project, ['record-batch', '--file', writeJsonFile(tmp(), 'c.json', { receipts: [{ ...grill, node: 'n2', actor: { ...grill.actor, id: 'archon:r1:n2' } }] })], race('always'));
  assert.equal(lost.status, 75, lost.stderr);
  assert.equal(lost.stderr.trim(), `task: contention: the ledger moved during 20 attempts; the last move was ${git(remote, 'rev-parse', 'refs/heads/hb/backlog').slice(0, 12)} "concurrent write"; run the command again`);
  assert.equal(receipts(tipOf(project)), receipts(tip));
});

test('a locale-sensitive ledger rejection uses the actual C child environment and records one rebuilt write', (t) => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'locale-contender');
  const locales = [];
  let first = true, moved, prepares = 0, result;
  setGitEnv({ ...process.env, LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' });
  setGitSpawn({ spawn: (command, args, options) => {
    const spec = ledgerPush(command, args);
    if (!spec || options.cwd !== project) return cp.spawnSync(command, args, { ...options, windowsHide: true });
    const actual = Object.fromEntries(['LC_ALL', 'LANG', 'LANGUAGE'].map((name) => [name, options.env[name]]));
    locales.push(actual);
    if (!first) return cp.spawnSync(command, args, { ...options, windowsHide: true });
    first = false;
    const rejected = lostLock(other, spec);
    moved = rejected.moved;
    const marker = Object.values(actual).every((value) => value === 'C') ? '[remote rejected]' : '[entfernt zurückgewiesen]';
    return { ...rejected, stdout: rejected.stdout.replace('[remote rejected]', marker) };
  } });
  try {
    result = casWrite(project, () => { prepares++; return plan('locale-safe'); });
  } finally {
    setGitSpawn();
    setGitEnv();
  }
  assert.equal(result.attempts, 2);
  assert.equal(prepares, 2);
  assert.deepEqual(locales, Array.from({ length: 2 }, () => ({ LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' })));
  assert.equal(git(project, 'rev-parse', `${result.commit}^`), moved, 'the write is rebuilt on the real rival ledger tip');
  assert.equal(git(project, 'rev-list', '--count', `${moved}..${result.commit}`), '1', 'the requested write is recorded once');
  assert.equal(git(project, 'show', `${result.commit}:notes/locale-safe`), 'locale-safe');
  assert.equal(git(remote, 'rev-parse', 'refs/heads/hb/backlog'), result.commit);
  t.diagnostic(`observed Git push child locales: ${JSON.stringify(locales)}; two prepares, one recorded write`);
});

test('races lost to unrelated writes wait longer each time, 100 ms doubling to 2 s with jitter, up to their own limit of 20', () => {
  const { root, remote, project } = fixtures.tasks(1);
  const other = clone(root, remote, 'unrelated');
  const waits = [];
  let moved, thrown, prepares = 0;
  setGitSpawn({ spawn: (command, args, options) => {
    if (!ledgerPush(command, args) || options.cwd !== project) return cp.spawnSync(command, args, { ...options, windowsHide: true });
    const res = lostLock(other, ledgerPush(command, args), 'receipts/DH-2/race.txt');
    moved = res.moved;
    return res;
  }, sleep: (ms) => waits.push(ms) });
  try { casWrite(project, () => { prepares++; return { message: 'mine', changes: new Map([['receipts/DH-1/mine.txt', 'mine']]) }; }); }
  catch (e) { thrown = e; } finally { setGitSpawn(); }
  assert.equal(thrown?.contention, true, thrown?.stack);
  assert.equal(thrown.message, `contention: the ledger moved during 20 attempts; the last move was ${moved.slice(0, 12)} "concurrent write of receipts/DH-2/race.txt"; run the command again`);
  assert.equal(prepares, 20, 'every attempt is prepared again on the new tip');
  assert.equal(waits.length, 19);
  waits.forEach((ms, n) => { const cap = Math.min(2000, 100 * 2 ** n); assert.ok(ms >= cap / 2 && ms <= cap, `wait ${n + 1} of ${ms} ms is outside ${cap / 2} to ${cap} ms`); });
});
