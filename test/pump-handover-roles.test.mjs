// DH-1638: the pump reads a task's PO and coordinator as `hb task show --json` gives them in `roles`, with a handover
// applied, so the appointee's pump approves READY instead of naming the old holder from the task file.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, refine, run, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import { projectIo } from '../src/pump.mjs';

const OLD = 'codex:old', NEW = 'claude:new', OWNER = 'human:robert';

for (const po of [OLD, "''"]) test('projectIo roles() names the appointee as PO and coordinator after ' + po, () => {
  const p = fixtures.tasks(1);
  refine(p.project, 'DH-1', 'claude:coord', { po, owner: OWNER, coordinator: OLD });
  const authorization = { owner: OWNER, delegate: NEW, roles: ['po', 'coordinator'], tasks: ['DH-1'],
    words: `I hand po and coordinator of DH-1 to ${NEW}.`, source: 'owner chat 2026-12-08 10:00' };
  const res = run(p.project, ['handover', 'DH-1', '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization), '--json'], { as: NEW });
  assert.equal(res.status, 0, res.stderr);
  const roles = projectIo(p.project, NEW).roles('DH-1');
  assert.deepEqual({ po: roles.po, coordinator: roles.coordinator }, { po: NEW, coordinator: NEW });
  assert.equal(roles.owner, OWNER, 'the other fields stay as the reader gave them');
  assert.match(roles.version, /^[0-9a-f]{64}$/);
  const plan = preflightRun(p.project, 'hornbook-groom', '', { task: 'DH-1', actor: NEW, env: { HB_PUMP_GROOM: '1' } });
  assert.equal(plan.message, 'DH-1\nRun input: none');
});
