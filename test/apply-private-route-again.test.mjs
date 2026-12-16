// DH-2223: on a private workflow route, apply's backlog-folder check uses the route the manifest selects. A second
// hb apply after the setup commit passes and pushes nothing to the public origin; a backlog/ checkout on another
// ledger branch is refused by apply's own early check, with its advice, before the build and the backlog init.
// Both cases share one project, built once, in order: the second runs after the first's apply.
import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './backlog-helpers.mjs';
import { useArchon } from './integrate-helpers.mjs';
import { configure, COORD, hb, ok, plainProject, publicPushes, publicRefs, refused, REMOTE, saveSetup } from './private-project-fixture.mjs';

let s;
before(() => {
  s = plainProject();
  useArchon({});
  ok(hb(s, ['init', '--as', COORD]));
  configure(s);
  git(s.project, 'push', '-q', REMOTE, 'main');
  saveSetup(s, ok(hb(s, ['apply', '--as', COORD])).stdout, 'Set up Hornbook');
});

test('a private-route project applies again after its setup commit, pushing nothing to the public origin', () => {
  const refs = publicRefs(s);
  ok(hb(s, ['apply', '--as', COORD]));
  assert.deepEqual(publicPushes(s), []);
  assert.equal(fs.existsSync(s.log), false, 'the public endpoint received nothing');
  assert.equal(publicRefs(s), refs);
});

test("a backlog/ on another ledger branch is refused by apply's early check, before the backlog init", () => {
  git(path.join(s.project, 'backlog'), 'checkout', '-q', '-b', 'hb/backlog');
  const r = hb(s, ['apply', '--as', COORD]);
  refused(r, /different ledger route.*move it aside .*hb task migrate/s);
  assert.doesNotMatch(r.stderr, /backlog init failed/);
  assert.deepEqual(publicPushes(s), []);
});
