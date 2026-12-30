// A provider content-policy refusal during a build is recorded and reported as a refusal, with the provider's text and
// the routes onward, by hb run --check and by the continuation hb task next-step and hb deliver read (DH-1721).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { verifyRun } from '../src/run-verify.mjs';
import { RUN, node, stage, useArchon } from './run-retrospective-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

// Issue #180's error as Archon wrote it, cut where the run record's one-line text would keep it.
const REFUSED = 'Loop iteration 1 failed: provider reported unknown: This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request.';

test('refusalOf finds a listed refusal wording with its step and iteration, and nothing else', async () => {
  const { refusalOf } = await import('../components/backlog/lib/provider-refusal.mjs');
  assert.deepEqual(refusalOf({ implement: REFUSED }), { step: 'implement', iteration: 1, message: REFUSED });
  assert.equal(refusalOf({ implement: 'Loop iteration 2 failed: provider reported unknown: usage or credit limit reached' }), null);
  assert.equal(refusalOf({ review: '400 Content Exists Risk' }).iteration, null);
  for (const flagged of ['message', 'session']) {
    const text = `Loop iteration 2 failed: provider reported unknown: Opus 5.6's safeguards flagged this ${flagged}. Try rephrasing your request.`;
    assert.deepEqual(refusalOf({ implement: text }), { step: 'implement', iteration: 2, message: text });
  }
});

test('a refused implement step is a blocked run whose first problem quotes the provider and lists the routes in order', () => {
  const s = stage({ status: 'failed', implementState: 'failed', gate: 'failed', seed: false });
  const detail = JSON.parse(fs.readFileSync(s.detail, 'utf8'));
  detail.nodes[0] = { ...node('implement', 'failed', 1000, 0), error: REFUSED };
  fs.writeFileSync(s.detail, JSON.stringify(detail));
  const restore = useArchon(s.detail);
  let record;
  try { record = verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }); } finally { restore(); }
  assert.equal(record.verdict, 'blocked');
  const [first] = record.problems;
  assert.ok(first.startsWith('provider refused content at implement (iteration 1): "'), first);
  assert.ok(first.includes('This content was flagged for possible cybersecurity risk'), first);
  assert.equal(record.providerRefusal.step, 'implement');
  assert.equal(record.providerRefusal.iteration, 1);
  const at = ['retry once: hb run hornbook-task --task DH-1 --as claude:tester', 'hb task scope-change', 'modelSet', "owner's decision"].map((s) => first.indexOf(s));
  assert.ok(at.every((i, k) => i > 0 && (k === 0 || i > at[k - 1])), `routes out of order in: ${first}`);
  assert.equal(record.problems.some((p) => p.includes('nothing blocks it')), false);
});

const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-refusal-'));
after(() => removeFolder(root));

test('a source run that stopped on a refusal is blocked with the refusal and the retry command, not unavailable evidence', () => {
  const project = path.join(root, 'continuation'), artifacts = path.join(project, 'artifacts');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.mkdirSync(artifacts);
  const version = 'a'.repeat(64), run = '00000000-0000-4000-8000-000000000001';
  const claim = { actor: { id: 'codex:builder' }, receipt: 'claim.json', baseline: 'b'.repeat(40) };
  const proof = { task: 'APP-1', version, actor: claim.actor.id, claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline: claim.baseline, release: 'test', branch: 'task-run' };
  const provenance = { ...proof, run, workflow: 'hornbook-task', criteriaSnapshot: { id: 'APP-1', version: version.slice(0, 12) } };
  const rows = [{ run, workflow: 'hornbook-task', deliveryLaunch: proof }, { run, workflow: 'hornbook-task', artifacts }];
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, status: 'failed', verdict: 'blocked', provenance, nodeErrors: { implement: REFUSED } }));
  const continuation = stoppedContinuation(project, { id: 'APP-1', version, claim, decisions: [] });
  assert.equal(continuation.action, 'blocked');
  assert.ok(continuation.reason.startsWith('the source run stopped on a provider refusal at implement'), continuation.reason);
  assert.ok(continuation.nextAction.startsWith('hb run hornbook-task --task APP-1 --as codex:builder'), continuation.nextAction);
});
