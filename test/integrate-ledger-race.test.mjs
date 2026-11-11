import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { fixture, integrate, journal, originMain, otherClone, refusal, ROOT, useArchon, verifies } from './integrate-helpers.mjs';
test('a ledger-only lease race retries after revalidating the task and gates', async () => {
  const p = fixture();
  useArchon(p);
  const other = otherClone(p);
  git(other, 'fetch', '-q', 'origin', 'refs/heads/hb/backlog:refs/remotes/origin/hb/backlog');
  const base = git(other, 'rev-parse', 'refs/remotes/origin/hb/backlog');
  const moved = git(other, 'commit-tree', `${base}^{tree}`, '-p', base, '-m', 'concurrent ledger write');
  const hook = path.join(p.project, '.git/hooks/pre-push');
  const marker = path.join(p.root, 'race-fired');
  fs.writeFileSync(hook, `#!/bin/sh\nif [ ! -f '${marker}' ]; then\n  touch '${marker}'\n  git -C '${other}' push -q origin '${moved}:refs/heads/hb/backlog'\nfi\n`, { mode: 0o755 });
  const result = await integrate(p);
  assert.equal(result.recorded.status, 'ACCEPTANCE');
  assert.ok(fs.existsSync(marker));
  assert.equal(originMain(p), journal(p, result.run).candidate);
  assert.equal(verifies(p).length, 1);
});

test('a ledger race that changes the task stops before a second integration push', async () => {
  const p = fixture();
  useArchon(p);
  const other = otherClone(p);
  const hook = path.join(p.project, '.git/hooks/pre-push');
  const marker = path.join(p.root, 'attempts');
  const mover = path.join(ROOT, 'test/fixtures/integrate/move-task.mjs');
  fs.writeFileSync(hook, `#!/bin/sh\necho attempt >> '${marker}'\nnode '${mover}' '${other}'\n`, { mode: 0o755 });
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'task-changed');
  assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('repeated ledger races stop after the finite integration retry limit', async () => {
  const p = fixture();
  useArchon(p);
  const other = otherClone(p);
  const marker = path.join(p.root, 'race-attempts');
  const hook = path.join(p.project, '.git/hooks/pre-push');
  fs.writeFileSync(hook, `#!/bin/sh\necho attempt >> '${marker}'\ngit -C '${other}' fetch -q origin refs/heads/hb/backlog:refs/remotes/origin/hb/backlog\nbase=$(git -C '${other}' rev-parse refs/remotes/origin/hb/backlog)\nnext=$(git -C '${other}' commit-tree "$base^{tree}" -p "$base" -m contention)\ngit -C '${other}' push -q origin "$next:refs/heads/hb/backlog"\n`, { mode: 0o755 });
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'push-failed');
  assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 5);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});
