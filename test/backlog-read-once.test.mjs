import { test } from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltins } from './runtime-fakes.cjs';
import { advance, fixtures, importCommits, receiptFile, task, taskFile } from './backlog-helpers.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';

test('list works out no delivered diff; status works out each once and reuses it after a ledger write', () => {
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
  // What a command printed, and the git diffs it started.
  function counted(args) {
    let diffs = 0;
    const spawn = cp.spawnSync;
    cp.spawnSync = function spawnSync(command, args, options) {
      if (command === 'git' && args[0] === 'diff') diffs++;
      return spawn.call(this, command, args, options);
    };
    syncBuiltins();
    try {
      const shown = task(project, args);
      return { shown, diffs };
    } finally { cp.spawnSync = spawn; syncBuiltins(); }
  }
  // The list shows only that a task is in the fast lane, so it leaves the diffs out (DH-3124).
  const list = () => {
    const { shown: { ledger, tasks }, diffs } = counted(['list', '--json']);
    assert.equal(diffs, 0);
    return { ledger, rows: JSON.stringify(tasks.filter((r) => ids.includes(r.id))) };
  };
  // Each task's status shows them; returns the git diffs that took.
  const status = () => ids.map((id, i) => {
    const { shown, diffs } = counted(['status', id, '--json']);
    assert.equal(shown.stage, 'DONE');
    assert.equal(shown.fastLane.digest, expected[i]);
    assert.equal(shown.fastLane.eligible, true);
    return diffs;
  });
  const cold = list();
  assert.ok(status().every((diffs) => diffs > 0), 'the first status works the diff out');
  task(project, ['new', 'Another task'], coord);
  const warm = list();
  assert.notEqual(warm.ledger, cold.ledger);
  assert.equal(warm.rows, cold.rows);
  assert.deepEqual(status(), [0, 0]);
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
