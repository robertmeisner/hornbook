// DH-269: a split parent names the children it is to be delivered as in `expected_children`; while the list is not
// empty it is neither approved READY nor claimed, also before the first child exists.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { makeReady, run, setup, task, taskPath } from './backlog-helpers.mjs';

// Writes the field into the task's front matter and saves the file as the given actor.
function expect(project, id, list, as = 'claude:coord') {
  const file = taskPath(project, id);
  const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').replace(/^expected_children:.*\n/m, '');
  fs.writeFileSync(file, text.replace(/^paths:/m, `expected_children: ${list}\npaths:`));
  return run(project, ['save', id, '--json'], { as });
}

test('a split parent that names its expected children is not approved READY and not claimed before they exist', () => {
  const { project } = setup(2);
  // DH-1 was READY before its split was declared: the claim is refused and names the children to create.
  makeReady(project, 'DH-1');
  assert.equal(expect(project, 'DH-1', "['DH-7', 'DH-8']").status, 0);
  const claim = () => run(project, ['claim', 'DH-1'], { as: 'codex:a' });
  assert.equal(claim().status, 1);
  assert.match(claim().stderr, /DH-1 is a split parent that expects the children DH-7, DH-8; create and claim those instead/);
  assert.equal(task(project, ['who', '--json']).claims.length, 0);
  // The actor the refusal restrains cannot lift it: from READY on only the PO or the coordinator changes the list.
  const lifted = expect(project, 'DH-1', '[]', 'codex:a');
  assert.equal(lifted.status, 1);
  assert.match(lifted.stderr, /codex:a may not change expected_children of DH-1 at READY; only the coordinator \(claude:coord\), the PO \(human:robert\)/);
  assert.equal(claim().status, 1);
  // DH-2 declares its children before any approval: the PO decision is refused.
  assert.equal(expect(project, 'DH-2', "['DH-9']").status, 0);
  const ready = run(project, ['ready', 'DH-2', '--channel', 'chat: "Publish READY"'], { as: 'human:robert' });
  assert.equal(ready.status, 1);
  assert.match(ready.stderr, /DH-2 is a split parent that expects the children DH-9; create and decide those instead/);
  // The coordinator empties the list, and the task is ordinary work again.
  assert.equal(expect(project, 'DH-1', '[]').status, 0);
  task(project, ['claim', 'DH-1'], { as: 'codex:a' });
  assert.deepEqual(task(project, ['who', '--json']).claims.map((c) => c.task), ['DH-1']);
});
