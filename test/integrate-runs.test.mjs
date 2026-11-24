// How a hornbook-integrate run is bound and judged: failed gates, a message Archon did not record as pinned, a run
// found only in Archon's listing, and a launch that started no run (fixture evidence only).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git } from './backlog-helpers.mjs';
import { REFUSALS, recoverLaunch } from '../src/integrate.mjs';
import { check, COORD, fixture, hb, integrate, journal, journalFiles, originMain, refusal, ROOT, runs, useArchon, verifies } from './integrate-helpers.mjs';

test('a run whose candidate gate failed is refused as run-failed and never re-judged', async () => {
  const p = fixture();
  useArchon(p, 'gate-fail');
  const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'run-failed');
  const run = journalFiles(p)[0].replace('.json', '');
  assert.equal(journal(p, run).refusal.kind, 'final');
  assert.equal(await refusal(check(p, run)), 'run-failed');
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});

test('a run whose recorded message differs from the pinned one is refused as run-mismatch', async () => {
  const p = fixture();
  useArchon(p, 'message');
  assert.equal(await refusal(integrate(p)), 'run-mismatch');
  assert.equal(verifies(p).length, 0);
});

test('a run Archon names only in its listing is bound by its exact message; an empty listing leaves the launch pending', async () => {
  const p = fixture();
  const st = useArchon(p, 'quiet');
  const r = await integrate(p);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.deepEqual(journalFiles(p), [`${runs(st)[0].id}.json`]);
  const q = fixture();
  useArchon(q, 'none');
  assert.equal(await refusal(integrate(q)), 'ambiguous-launch');
  assert.equal(journalFiles(q).length, 1);
  const launch = journalFiles(q)[0].replace('.json', '');
  const pending = journal(q, launch);
  assert.equal(pending.refusal.code, 'ambiguous-launch');
  assert.notEqual(git(q.project, 'branch', '--list', 'hb/integrate-base/*'), '');
  assert.equal(await refusal(integrate(q)), 'run-unfinished');
  assert.equal(verifies(q).length, 0);
  const run = { id: 'delayed-run', workflow_name: 'hornbook-integrate', user_message: pending.message };
  recoverLaunch(q.project, launch, COORD, () => ({ runs: [run] }));
  assert.deepEqual(journalFiles(q), ['delayed-run.json']);
  assert.equal(journal(q, 'delayed-run').run, 'delayed-run');
});

test('hb exits non-zero with the refusal code and the journal path', () => {
  const p = fixture();
  useArchon(p, 'noop');
  const r = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', 'claude:coord']);
  assert.equal(r.status, 0, r.stderr);
  const run = JSON.parse(r.stdout).run;
  assert.deepEqual(journalFiles(p), [`${run}.json`]);
  assert.equal(journal(p, run).run, run);
  const checked = hb(p, ['run', '--check', run, '--as', 'claude:coord']);
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /hb: integrate refused \[already-integrated\]: .*; journal .*\.harness[\\/]integration[\\/].*\.json/);
  const other = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', 'codex:w1']);
  assert.equal(other.status, 1);
  assert.match(other.stderr, /integrate refused \[not-authorized\]: codex:w1 is not the coordinator/);
  assert.match(hb(p, ['run', 'hornbook-selftest', '--reconcile', '--as', 'claude:coord']).stderr, /--reconcile goes with --check/);
});

test('a default integration launch with a mismatched message stays pending and gives recovery', () => {
  const p = fixture();
  const st = useArchon(p, 'message');
  const r = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /does not carry the pinned launch message/);
  const files = journalFiles(p);
  assert.equal(files.length, 1);
  const launch = files[0].replace('.json', '');
  assert.match(r.stderr, new RegExp(`--recover-launch ${launch} --as ${COORD}`));
  assert.equal(journal(p, launch).run, null);
  assert.equal(runs(st).length, 1);
});

test('--digest on a hornbook-integrate run is refused by name before anything finishes; the journal and the checks are untouched', async () => {
  const p = fixture();
  const st = useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', '');
  const saved = journal(p, run);
  assert.equal(await refusal(check(p, run, COORD, { digest: 'a'.repeat(64) })), 'digest-refused');
  assert.deepEqual(journal(p, run), saved);
  assert.equal(st.checksRun(), 1);
  assert.equal(verifies(p).length, 0);
});

test('every refusal code is named in docs/workflows.md, so a person can look up what it means', () => {
  const docs = fs.readFileSync(path.join(ROOT, 'docs/workflows.md'), 'utf8');
  const missing = Object.keys(REFUSALS).filter((c) => !docs.includes(`\`${c}\``) && !docs.includes(`[${c}]`));
  assert.deepEqual(missing, []);
});
