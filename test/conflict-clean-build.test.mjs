// DH-1853: a merge hb made without an agent (conflict.json state clean: here every conflicted doc merged word by word)
// that fails a check with an exit code in time stays committed for a build, as a repaired merge does (DH-1789). A check
// that timed out, or a change to a file the merge may not change, still hands off to the coordinator with nothing
// committed. Offline: origin is a local bare repository.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanMerges } from './conflict-clean-fixture.mjs';

const prepared = cleanMerges({ seconds: 0.5 });

test('a clean merge whose check fails in time stays committed for a build, and the final gate accepts it', () => {
  const r = prepared();
  r.write('.hornbook/fail', '');
  const check = r.first();
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout, 'merged\n');
  const merge = r.git('rev-parse', 'HEAD');
  assert.deepEqual(r.git('rev-list', '--parents', '-n', '1', 'HEAD').split(' ').slice(1), [r.head, r.main]);
  assert.deepEqual(r.json('conflict-first.json'), { outcome: 'merged', commit: merge });
  assert.equal(r.has('conflict-handoff.json'), false, 'no coordinator hand-off');
  const build = r.json('conflict-build.json');
  assert.equal(build.check.name, 'changed');
  assert.match(build.reason, /check changed failed/);
  assert.match(build.output, /doc index is stale, sign unset/, 'the sign the caller set is removed (DH-2846)');
  assert.equal(build.merge, merge);
  assert.equal('earlier' in build, false, 'no repair ran, so there is no earlier failure');
  assert.match(build.next, /hb run hornbook-task --task DH-1/);
  const fin = r.finish();
  assert.equal(fin.status, 0, fin.stderr + fin.stdout);
  assert.equal(r.git('rev-parse', 'HEAD'), merge);
  assert.equal(r.git('status', '--porcelain'), '');
});

for (const [name, setup, reason] of [
  ['a timed-out check', (r) => r.write('.hornbook/hang', ''), /check changed failed \(timed out after 0\.5 s\)/],
  ['a file-rule refusal', (r) => { r.write('.hornbook/fail', ''); r.write('x.txt', 'x changed outside the merge\n'); }, /not conflicted, carried nor changed by the task: x\.txt/],
]) {
  test(`a clean merge with ${name} is handed off to the coordinator with nothing committed`, () => {
    const r = prepared();
    setup(r);
    const check = r.first();
    assert.equal(check.status, 1, check.stdout);
    assert.equal(check.stdout, '');
    assert.equal(r.git('rev-parse', 'HEAD'), r.head, 'nothing was committed');
    const handoff = r.json('conflict-handoff.json');
    assert.match(handoff.reason, reason);
    assert.match(handoff.next, /coordinator/);
    assert.deepEqual(r.json('conflict-first.json'), { outcome: 'refused' });
    assert.equal(r.has('conflict-build.json'), false);
    const fin = r.finish();
    assert.equal(fin.status, 1, fin.stdout);
    assert.ok(fin.stderr.includes(`coordinator: ${handoff.reason}`), fin.stderr);
    assert.deepEqual(r.json('conflict-handoff.json'), handoff, 'the final gate leaves the hand-off unchanged');
    assert.equal(r.git('rev-parse', 'HEAD'), r.head);
  });
}
