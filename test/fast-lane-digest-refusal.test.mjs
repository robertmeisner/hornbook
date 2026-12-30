import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, task, tmp, writeJsonFile, commitOnTaskBranch } from './backlog-helpers.mjs';

// DH-1792: a wrong --digest for the fast-lane diff attestation is refused with what the value is and where the right one is.

// A reviewed fast-lane task DH-1 at VERIFY, built once: every case below is a refusal that writes nothing.
const { project } = fixtures.tasks(1);
task(project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
task(project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord' });
task(project, ['ready', 'DH-1', '--channel', 'approved'], { as: 'human:robert' });
task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
const head = commitOnTaskBranch(project, 'DH-1', 'docs/change.md');
task(project, ['record', 'DH-1', 'run', '--file', writeJsonFile(tmp(), 'run.json', { run: 'example', head, verdict: 'pass', claimant: 'codex:w1', role: 'implementer' })], { as: 'codex:w1' });
const batchBaseline = task(project, ['status', 'DH-1', '--json']).batchBaseline;
task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base: batchBaseline, head, findings: [] })], { as: 'claude:reviewer' });
const probe = task(project, ['fast-lane-diff', 'DH-1', '--json']);

const attest = (digest) => task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', digest], { as: 'claude:coord', fail: true });
const attested = () => task(project, ['history', '--task', 'DH-1', '--json']).history.some((r) => r.type === 'fast-lane-diff');

test('the plain text of fast-lane-diff carries the whole 64-character digest that --json reports', () => {
  assert.match(probe.digest, /^[0-9a-f]{64}$/);
  const text = task(project, ['fast-lane-diff', 'DH-1']);
  assert.ok(text.includes(probe.digest));
  assert.ok(text.includes('Attest only if no change affects schema, authentication, contracts or safety.'), text);
});

test('the reviewed head commit given as the digest is refused as the head commit, asking for the 64-character digest', () => {
  assert.equal(probe.head, head);
  const out = attest(head);
  assert.match(out, /digest/);
  assert.match(out, /head commit/);
  assert.match(out, /64/);
  assert.equal(attested(), false);
});

test('the diff base commit given as the digest is refused as the base commit', () => {
  const out = attest(probe.base);
  assert.match(out, /digest/);
  assert.match(out, /base commit/);
  assert.equal(attested(), false);
});

test('a shortened digest is refused with the expected 64 characters and the count given', () => {
  const out = attest(probe.digest.slice(0, 40));
  assert.match(out, /digest/);
  assert.match(out, /64/);
  assert.match(out, /\b40\b/);
  assert.equal(attested(), false);
});

test('a 64-character digest of another diff is refused and points back to the inspect command', () => {
  const out = attest('0'.repeat(64));
  assert.match(out, /digest/);
  assert.match(out, /hb task fast-lane-diff DH-1\b/);
  assert.equal(attested(), false);
});
