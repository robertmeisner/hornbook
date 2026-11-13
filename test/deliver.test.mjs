// A passing harness-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, git, task } from './backlog-helpers.mjs';
import { buildBatch } from '../src/archon.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
import { project } from './deliver-fixture.mjs';

const short = (s) => s.slice(0, 12);

describe('hb run delivers a passing harness-task run to its task branch', () => {
  test('a passing run is pushed; a contained head is unchanged; a diverged branch is refused', () => {
    const { p, hb, runCase, origin, receipts } = project();
    const base = origin();
    // #1, #2: fast-forward from the batch baseline.
    const one = runCase();
    const launch1 = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch1.status, 0, launch1.stderr);
    assert.equal(launch1.out.run, one.run);
    const r1 = hb('--check', one.run, '--as', 'codex:w1');
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.out.verdict, 'passed');
    assert.equal(origin(), one.head);
    const delivered = { branch: 'hb/task/DH-1', from: base, to: one.head, outcome: 'pushed' };
    assert.deepEqual(r1.out.recorded.delivery, delivered);
    assert.deepEqual(receipts(one.run).find((r) => r.type === 'run').delivery, delivered);
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.inputs.taskBranch, one.head);
    assert.ok(!JSON.stringify(status.gates).includes('no commits after the batch baseline'), JSON.stringify(status.gates));
    // #4: origin already at the run head.
    const two = runCase({ commit: false });
    assert.equal(two.head, one.head);
    const launch2 = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch2.status, 0, launch2.stderr);
    assert.equal(launch2.out.run, two.run);
    const r2 = hb('--check', two.run, '--as', 'codex:w1');
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(r2.out.recorded.delivery, { branch: 'hb/task/DH-1', from: one.head, to: one.head, outcome: 'unchanged' });
    assert.equal(receipts(two.run).find((r) => r.type === 'run').delivery.outcome, 'unchanged');
    const originalReceipt = receipts(two.run).find((r) => r.type === 'run');
    assert.equal(originalReceipt.actor.id, 'codex:w1');
    assert.equal(origin(), one.head);
    // #5: origin one commit past the run head; --check leaves it alone.
    const past = commitOnTaskBranch(p, 'DH-1', 'src/dh-1/x.txt');
    const r5 = hb('--check', two.run, '--as', 'claude:coord');
    assert.equal(r5.status, 0, r5.stderr);
    assert.deepEqual(r5.out.recorded.delivery, { branch: 'hb/task/DH-1', from: past, to: past, outcome: 'unchanged' });
    assert.deepEqual(receipts(two.run).find((r) => r.type === 'run'), originalReceipt, 'later observer keeps the first actor and evidence');
    assert.equal(origin(), past);
    // #3: a run cut before that commit has diverged from origin.
    const three = runCase({ from: one.head });
    const launch3 = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch3.status, 0, launch3.stderr);
    assert.equal(launch3.out.run, three.run);
    const r3 = hb('--check', three.run, '--as', 'codex:w1');
    assert.equal(r3.status, 1);
    assert.equal(r3.out.verdict, 'passed');
    const reason = `run branch hb/harness-task-3: origin hb/task/DH-1 is at ${short(past)}, which is not an ancestor of run head ${short(three.head)}; not pushed; fix the cause and retry with hb run --check ${three.run} --as <actor>`;
    assert.match(r3.stderr, new RegExp(`task branch not delivered: ${reason}`));
    assert.equal(origin(), past);
    assert.deepEqual(receipts(three.run).find((r) => r.type === 'run').delivery, { branch: 'hb/task/DH-1', from: past, to: null, outcome: 'refused', reason });
  });
});

test('a passed run reports recording refusal in JSON and text', () => {
  const { hb, runCase } = project();
  const run = runCase();
  const review = path.join(run.art, 'reviews/1.json');
  const data = JSON.parse(fs.readFileSync(review));
  data.coverage = [{ receipt: 'receipts/DH-1/missing.json', finding: 'F1', result: 'resolved' }];
  fs.writeFileSync(review, JSON.stringify(data));
  const result = hb('--check', run.run, '--as', 'claude:coord', '--json');
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.out.run, run.run);
  assert.match(result.out.actionable.blockers[0].message, /unknown code finding/);
  const text = hb('--check', run.run, '--as', 'claude:coord');
  assert.equal(text.status, 1, text.stderr);
  assert.match(text.stderr, /recording refused:.*unknown code finding/);
});

describe('hb run keeps per-step token accounting (DH-23)', () => {
  const spend = (input, cacheRead, output, cost) => ({ spend: { tokens: { source: 'provider', value: { input, output, cacheRead, cacheWrite: 0 } }, costUsd: cost === undefined ? { source: 'unavailable', reason: 'not_reported' } : { source: 'provider', value: cost } } });
  const script = { spend: { tokens: { source: 'unavailable', reason: 'not_applicable' } } };
  const MARKED = '# Costs\n\n<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\n\nhand-kept\n';

  test('the run receipt keeps the first snapshot; a recheck rewrites no receipt; mismatched provenance refuses delivery', () => {
    const { p, hb, runCase, runReceipts, fixture } = project();
    const one = runCase({
      execution: { provenance: script, verify: spend(1000, 400, 50, 0.25), 'review-r1': spend(2000, 1500, 80, 0.5), 'final-gate': script },
      metadata: { total_tokens_in: 3000, total_cache_read_tokens: 1900, total_tokens_out: 130, total_cost_usd: 0.75 },
    });
    const launch = hb('harness-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch.status, 0, launch.stderr);
    assert.equal(launch.out.run, one.run);
    const r1 = hb('--check', one.run, '--as', 'codex:w1');
    assert.equal(r1.status, 0, r1.stderr);
    const record = () => JSON.parse(fs.readFileSync(path.join(one.art, 'run-record.json'), 'utf8'));
    const first = record();
    assert.deepEqual(first.tokens.total, { input: 3000, cacheRead: 1900, nonCached: 1100, output: 130, costUsd: 0.75, steps: { reported: 2, unknown: 0 } });
    assert.deepEqual(first.tokens.run, { input: 3000, cacheRead: 1900, output: 130, costUsd: 0.75 });
    assert.equal(first.costUsd, 0.75);
    // The summary on stdout carries only the totals; the table goes to stderr alone.
    assert.deepEqual(r1.out.tokens, { total: first.tokens.total, run: first.tokens.run });
    assert.match(r1.stderr, /^review-r1 +completed +2000 +1500 +500 +80 +\$0\.50$/m);
    assert.match(r1.stderr, /^total +3000 +1900 +1100 +130 +\$0\.75$/m);
    assert.ok(!/Archon run total|cost record/.test(r1.stdout), r1.stdout);
    const stored = runReceipts(one.run);
    assert.equal(stored.length, 1);
    assert.deepEqual(JSON.parse(stored[0]).tokens, first.tokens);

    // A recheck with changed spend: same receipt bytes, the current snapshot in the record and table, the cost record regenerated.
    fs.mkdirSync(path.join(p, 'docs'));
    fs.writeFileSync(path.join(p, 'docs/costs.md'), MARKED);
    const detail = JSON.parse(fs.readFileSync(fixture, 'utf8'));
    detail.nodes.find((n) => n.nodeId === 'review-r1').execution.spend = spend(2500, 1500, 80).spend;
    fs.writeFileSync(fixture, JSON.stringify(detail));
    const r2 = hb('--check', one.run, '--as', 'claude:coord');
    assert.equal(r2.status, 0, r2.stderr);
    assert.deepEqual(runReceipts(one.run), stored);
    assert.equal(record().tokens.total.input, 3500);
    assert.equal(record().tokens.total.costUsd, null);
    assert.match(r2.stderr, /^review-r1 +completed +2500 +1500 +1000 +80 +unknown$/m);
    assert.match(r2.stderr, /^cost record updated: 0 runs$/m);
    const regenerated = fs.readFileSync(path.join(p, 'docs/costs.md'), 'utf8');
    assert.ok(regenerated.startsWith('# Costs\n\n<!-- hb:costs:begin -->\n\n## Per task\n') && regenerated.endsWith('\n<!-- hb:costs:end -->\n\nhand-kept\n'), regenerated);

    // A receipt recorded before DH-23, without tokens, is left exactly as it is. The run is at the reviewed head, so DH-1 stays in VERIFY.
    const two = runCase({ commit: false });
    const provenance = JSON.parse(fs.readFileSync(path.join(two.art, 'provenance.json'), 'utf8'));
    const { batch } = buildBatch({ run: two.run, workflow: 'harness-task', verdict: 'passed', provenance, nodes: {} },
      { actor: 'claude:coord', artifacts: two.art, status: task(p, ['status', 'DH-1', '--json']), head: two.head, tree: two.tree });
    delete batch.receipts[0].tokens;
    fs.writeFileSync(path.join(two.art, 'old-batch.json'), JSON.stringify(batch));
    task(p, ['record-batch', '--file', path.join(two.art, 'old-batch.json')], { as: 'claude:coord' });
    const old = runReceipts(two.run);
    assert.equal(old.length, 1);
    assert.ok(!('tokens' in JSON.parse(old[0])));
    const r3 = hb('--check', two.run, '--as', 'claude:coord');
    assert.equal(r3.status, 0, r3.stderr);
    assert.deepEqual(runReceipts(two.run), old);
    assert.ok(Array.isArray(JSON.parse(fs.readFileSync(path.join(two.art, 'run-record.json'), 'utf8')).tokens.nodes));

    // The message names DH-1; mismatched provenance refuses delivery.
    const bad = runCase({ provenance: 'DH-99', execution: { verify: spend(10, 0, 1) } });
    const r4 = hb('--check', bad.run, '--as', 'claude:coord');
    assert.equal(r4.status, 1);
    const refused = JSON.parse(r4.stdout);
    assert.equal(refused.recorded.task, 'DH-1');
    assert.equal(refused.recorded.delivery.outcome, 'refused');
    assert.match(refused.recorded.delivery.reason, /message names DH-1.*provenance names DH-99/);
    assert.match(r4.stderr, /task branch not delivered/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(bad.art, 'run-record.json'), 'utf8')).tokens.nodes.find((n) => n.node === 'verify').input, 10);
  });
});

// A wait and a check of one passing run, started together by two actors, record it once: one run receipt, one receipt
// per node, one delivery. The second call finds the batch already recorded and pushes nothing.
describe('a waited run and a checked run of one passing run record it once', () => {
  test('two concurrent calls with different actors: one set of receipts, one delivery, and the second reports already recorded', async () => {
    const { p, runCase, origin, runReceipts, receipts, env } = project();
    const run = runCase();
    const call = (args) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', p], { env, windowsHide: true });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => { out += d; });
      child.stderr.on('data', (d) => { err += d; });
      child.on('error', reject);
      child.on('close', (status) => {
        let summary = null;
        try { summary = JSON.parse(out.slice(0, out.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
        resolve({ status, out, err, summary });
      });
    });
    const [waited, checked] = await Promise.all([
      call(['run', '--wait', run.run, '--as', 'codex:w1']),
      call(['run', '--check', run.run, '--as', 'claude:c']),
    ]);
    assert.equal(waited.status, 0, waited.err);
    assert.equal(checked.status, 0, checked.err);
    assert.equal(waited.summary.verdict, 'passed');
    assert.equal(checked.summary.verdict, 'passed');
    assert.equal(runReceipts(run.run).length, 1, 'one run receipt');
    const kinds = receipts(run.run).map((r) => `${r.type}:${r.node}`);
    assert.equal(new Set(kinds).size, kinds.length, `one receipt per node: ${kinds.join(', ')}`);
    assert.equal(kinds.filter((k) => k.startsWith('review:')).length, 1, 'the review is recorded once');
    const calls = [waited, checked];
    assert.equal(calls.filter((c) => c.summary.recorded?.delivery?.outcome === 'pushed').length, 1, 'one delivery');
    assert.equal(calls.filter((c) => /already recorded/.test(c.err)).length, 1, 'exactly one call reports already recorded');
    assert.equal(calls.filter((c) => c.summary.recorded?.unchanged).length, 1);
    assert.equal(origin(), run.head);
  });
});
