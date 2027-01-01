// DH-145 criterion 9: clones that add at the same time. A pre-push hook makes each race deterministic (armRace).
import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from './backlog-helpers.mjs';
import { NOW, armRace, events, fresh, optimise, refused, second } from './backlog-optimisation-helpers.mjs';

test('9: two clones adding different options keep both entries under different ids; the same option is refused', () => {
  const p = fresh();
  const other = second(p, 'other');
  optimise(p, ['add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works']);
  assert.equal(optimise(other, ['add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--json'], { as: 'claude:other' }).id, 'O2');
  assert.match(refused(other, ['add', '--option', 'batch  BUILDS', '--effect', 'e', '--evidence', 'r', '--status', 'works'], { as: 'claude:other' }), /O1/);
  assert.deepEqual(events(p.remote).map((e) => [e.id, e.option]), [['O1', 'Batch builds'], ['O2', 'Cut suite time']]);
  // Two options that differ only in the address of a page are one option once they are cleaned, so the refusal shows that text.
  optimise(p, ['add', '--option', 'Load /shop/cart first', '--effect', 'e', '--evidence', 'r', '--status', 'works']);
  const twice = refused(other, ['add', '--option', 'Load /shop/checkout first', '--effect', 'e', '--evidence', 'r', '--status', 'works'], { as: 'claude:other' });
  assert.match(twice, /O3 already has this option[^\n]*Load <path> first/);
  assert.doesNotMatch(twice, /checkout/);
});

test('9: a push that loses a race retries on the new tip: different options are both kept, the same option is refused', () => {
  const p = fresh();
  const loser = second(p, 'racer');
  armRace(p, loser, ['optimise', 'add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--now', NOW, '--as', 'claude:winner']);
  const r = optimise(loser, ['add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--json'], { as: 'claude:racer' });
  assert.equal(r.id, 'O2');
  assert.deepEqual(events(p.remote).map((e) => [e.id, e.option]), [['O1', 'Batch builds'], ['O2', 'Cut suite time']]);

  const again = second(p, 'racer2');
  armRace(p, again, ['optimise', 'add', '--option', 'Eat less', '--effect', 'e', '--evidence', 'r', '--status', 'unclear', '--now', NOW, '--as', 'claude:winner']);
  const res = run(again.project, ['optimise', 'add', '--option', 'eat  LESS', '--effect', 'e2', '--evidence', 'r2', '--status', 'works', '--now', NOW], { as: 'claude:racer2' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /O3 already has this option/);
});

test('9: an add with --expect-next writes nothing when the log moved since its check', () => {
  const p = fresh();
  const loser = second(p, 'checker');
  armRace(p, loser, ['optimise', 'add', '--option', 'Batch builds', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--now', NOW, '--as', 'claude:winner']);
  const res = run(loser.project, ['optimise', 'add', '--option', 'Cut suite time', '--effect', 'e', '--evidence', 'r', '--status', 'works', '--expect-next', 'O1', '--now', NOW], { as: 'claude:checker' });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /--expect-next O1 is not the next id, O2/);
  assert.deepEqual(events(p.remote).map((e) => e.option), ['Batch builds'], 'the refused add wrote a line');
});
