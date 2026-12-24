// DH-2722: on a private workflow route hb doctor fetches the private branches before it judges them, so its `workflows` row
// tells the state after the last push. HB_FETCH_WINDOW=600 keeps every earlier fetch "recent", so no case depends on the clock.
// Both cases share one project, in order: the first ends before the push, the second makes it.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { git } from './backlog-helpers.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { commitSetup, configure, COORD, hb, ok, plainProject, publicPushes, REMOTE } from './private-project-fixture.mjs';

let s;
before(() => {
  s = plainProject();
  useArchon({});
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  git(s.project, 'push', '-q', REMOTE, 'main');
  commitSetup(s, ok(hb(s, ['apply', '--as', COORD])).stdout, 'Set up Hornbook');
});

const row = () => {
  const r = hb(s, ['doctor', '--json'], { HB_FETCH_WINDOW: '600' });
  const workflows = JSON.parse(r.stdout).components.find((c) => c.active?.includes('pushed'));
  assert.ok(workflows, r.stdout + r.stderr);
  return workflows.active;
};

test('before the push the health check asks for it', () => {
  assert.match(row(), /^not pushed: hb-private\/main/);
  assert.deepEqual(publicPushes(s), []);
});

test('on a private route the health check sees the activation right after its push', () => {
  row(); // the fetch of this check is the recent one the next check must not reuse
  git(s.project, 'push', '-q', REMOTE, 'main');
  assert.equal(row(), 'pushed to hb-private/main');
  assert.deepEqual(publicPushes(s), []);
});
