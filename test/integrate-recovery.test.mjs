// Two finishes that race for the lock, and a launch killed before its run had a name (fixture evidence only). A run killed
// inside its locked section is in integrate-finish-states.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { COORD, fixture, integrate, journal, journalDir, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';
import { cli } from './integrate-recovery-helpers.mjs';

test('two hb run --check finishes started together: one updates and records once; the other refuses and leaves the journal alone', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', '');
  const [a, b] = await Promise.all([cli(p, ['run', '--check', run, '--as', COORD]), cli(p, ['run', '--check', run, '--as', COORD])]);
  // Each finish either holds the lock and refuses (lock-held), or runs after the other and re-verifies without a new receipt.
  assert.ok(a.status === 0 || b.status === 0, `${a.stderr}\n${b.stderr}`);
  for (const r of [a, b].filter((x) => x.status !== 0)) assert.match(r.stderr, /\[lock-held\]/);
  assert.equal(journal(p, run).phase, 'done');
  assert.equal(verifies(p).length, 1);
  assert.equal(originMain(p), journal(p, run).candidate);
});

test('a launch killed before Archon named its run blocks the next launch, and the refusal says how to clear it', async () => {
  const p = fixture();
  useArchon(p);
  fs.mkdirSync(journalDir(p), { recursive: true });
  fs.writeFileSync(path.join(journalDir(p), 'stuck.json'), JSON.stringify({ v: 1, launch: 'stuck', run: null, task: 'DH-1', phase: 'launching', actor: COORD, base: 'hb/integrate-base/stuck' }));
  const err = await integrate(p).catch((e) => e);
  assert.equal(err.code, 'run-unfinished');
  assert.match(err.message, /recover-launch stuck --as claude:coord/);
});
