// DH-2383: the hornbook-integrate finish checks the candidate's commit addresses against integration.commitEmails,
// read at origin's tip, before its push intent (fixture evidence only, stand-in Archon). The cutoff lies far before any
// fixture commit, so no case reads the clock.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { check, fixture, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';

const OTHER = 'dev@example.invalid';

// Commits the settings into harness.json on main and pushes them, so the launch pins a target that holds them.
function settings(p, values) {
  const file = path.join(p.project, 'harness.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(manifest.integration, values);
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  git(p.project, 'commit', '-qm', 'privacy settings', 'harness.json');
  git(p.project, 'push', '-q', 'origin', 'main');
}

test('a candidate holding a commit under an unlisted address after the cutoff is refused as private-material before the intent', async () => {
  const p = fixture();
  settings(p, { commitEmails: [OTHER], commitEmailsSince: '2001-01-01T00:00:00Z' });
  const st = useArchon(p);
  const before = originMain(p);
  const address = git(p.project, 'log', '-1', '--format=%ae', 'origin/hb/task/DH-1');
  const ledger = git(p.remote, 'rev-parse', 'refs/heads/hb/backlog');
  assert.equal(await refusal(integrate(p)), 'private-material');
  const j = journal(p, journalFiles(p)[0].replace('.json', ''));
  assert.deepEqual([j.refusal.kind, j.refusal.from, j.intent ?? null], ['retry', 'checked', null]);
  const task = git(p.project, 'rev-parse', '--short', 'origin/hb/task/DH-1');
  assert.match(j.refusal.message, new RegExp(`commit ${task}: its author and committer address is not in integration\\.commitEmails`));
  assert.match(j.refusal.message, /next: the coordinator decides how each named commit is made again .*integration\.commitEmails through a task/);
  // The merge node's own identity (hb-integrate) is always allowed, so only the task's commit is named.
  assert.equal(j.refusal.message.match(/^commit /gm).length, 1);
  assert.ok(!j.refusal.message.toLowerCase().includes(address.toLowerCase()), j.refusal.message);
  assert.equal(st.checksRun(), 1);
  // A retry meets the same refusal and pushes nothing either.
  assert.equal(await refusal(check(p, j.run)), 'private-material');
  assert.equal(originMain(p), before);
  assert.equal(git(p.remote, 'rev-parse', 'refs/heads/hb/backlog'), ledger);
  assert.equal(verifies(p).length, 0);
  assert.equal(fs.existsSync(path.join(p.project, '.harness/integration/attempts')), false);
});
