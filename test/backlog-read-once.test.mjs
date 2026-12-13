import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltins } from './runtime-fakes.cjs';
import { advance, fixtures, importCommits, receiptFile, task, taskFile } from './backlog-helpers.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';

test('list reuses both delivered diffs after a ledger write', () => {
  const { project } = fixtures.tasks(2);
  const coord = { as: 'claude:coord' };
  const ids = ['DH-1', 'DH-2'];
  task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  const expected = ids.map((id) => {
    task(project, ['fast-lane', id, '--attest', 'observable'], coord);
    task(project, ['ready', id, '--channel', 'approved'], { as: 'human:robert' });
    task(project, ['claim', id], { as: 'codex:w1' });
    advance(project, id, 'VERIFY');
    const { digest } = task(project, ['fast-lane-diff', id, '--json']);
    task(project, ['fast-lane-diff', id, '--attest', 'eligible', '--digest', digest], coord);
    advance(project, id, 'DONE');
    return digest;
  });
  // Keep the unrelated patch-id answers populated by delivery.
  const root = path.join(commonDir(project), 'hb/cache');
  for (const dir of fs.readdirSync(root)) {
    const file = path.join(root, dir, 'answers.json');
    if (!fs.existsSync(file)) continue;
    const answers = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const key of Object.keys(answers)) if (key.startsWith('d:')) delete answers[key];
    fs.writeFileSync(file, JSON.stringify(answers));
  }
  function list() {
    let diffs = 0;
    const spawn = cp.spawnSync;
    cp.spawnSync = function spawnSync(command, args, options) {
      if (command === 'git' && args[0] === 'diff') diffs++;
      return spawn.call(this, command, args, options);
    };
    syncBuiltins();
    try {
      const { ledger, tasks } = task(project, ['list', '--json']);
      return { ledger, rows: JSON.stringify(tasks.filter((r) => ids.includes(r.id))), diffs };
    } finally { cp.spawnSync = spawn; syncBuiltins(); }
  }
  // The compact list omits the digest. Read it from each task's status.
  const digests = () => ids.map((id) => {
    const status = task(project, ['status', id, '--json']);
    assert.equal(status.stage, 'DONE');
    return status.fastLane.digest;
  });
  const cold = list();
  assert.equal(cold.diffs, 4);
  assert.deepEqual(digests(), expected);
  task(project, ['new', 'Another task'], coord);
  const warm = list();
  assert.notEqual(warm.ledger, cold.ledger);
  assert.equal(warm.rows, cold.rows);
  assert.deepEqual(digests(), expected);
  assert.equal(warm.diffs, 0);
});

test('list checks each of 60 delegations once across 40 tasks', (t) => {
  const { project } = fixtures.tasks(1);
  const files = Object.fromEntries([
    ...Array.from({ length: 39 }, (_, i) => taskFile('DH-' + (i + 2))),
    ...Array.from({ length: 60 }, (_, i) => receiptFile('*', 'delegation', 'human:robert', i,
      { delegate: 'claude:agent' + i, scope: '*', channel: 'chat' })),
  ]);
  importCommits(project, 'refs/remotes/origin/hb/backlog', [{ files }]);
  const checks = new Map();
  const parse = JSON.parse;
  t.mock.method(JSON, 'parse', (...args) => {
    const r = parse(...args);
    if (r?.type === 'delegation') {
      // Only receipt validation needs the actor's model.
      const model = r.actor.model;
      Object.defineProperty(r.actor, 'model', { get() {
        checks.set(r.delegate, (checks.get(r.delegate) ?? 0) + 1);
        return model;
      } });
    }
    return r;
  });
  assert.equal(task(project, ['list', '--json', '--no-fetch']).tasks.length, 40);
  assert.equal(checks.size, 60);
  for (const count of checks.values()) assert.equal(count, 1);
});
