import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { sha256 } from '../src/util.mjs';
import { taskRunLimitCheck } from '../src/run-prepare.mjs';

test('a reservation counts once from before listing through naming, apart from older runs', () => {
  const owner = { host: 'local', pid: 123 };
  const row = { id: randomUUID(), workflow_name: 'hornbook-task', status: 'running',
    user_message: 'DH-1', metadata: { execution_owner: owner } };
  const old = { ...row, id: randomUUID() };
  const slot = { attempt: { workflow: row.workflow_name, messageHash: sha256(row.user_message),
    before: [old.id], owner: { ...owner, archon: true } } };
  const pending = new Map([['DH-1', slot]]);
  const count = runs => taskRunLimitCheck({ limit: 1, mode: 'warn' }, () => ({ runs, total: runs.length }), pending);
  assert.match(count([old]), /active count 2$/);
  assert.match(count([old, row]), /active count 2$/);
  assert.match(count([{ ...row, user_message: 'DH-1 different' }]), /active count 2$/);
  assert.match(count([{ ...row, metadata: { execution_owner: { ...owner, pid: 124 } } }]), /active count 2$/);
  assert.equal(count([{ ...row, status: 'failed' }]), null);
  slot.run = row.id;
  assert.match(count([old, row]), /active count 2$/);
});
