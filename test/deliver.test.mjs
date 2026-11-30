// A passing hornbook-task run fast-forwards hb/task/<ID> on origin; every other case leaves it alone.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commitOnTaskBranch, git, makeReady, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { buildBatch } from '../src/archon.mjs';
import { deliver } from '../src/deliver.mjs';
import { hashFile } from '../src/util.mjs';
import { builderIdentity } from '../src/build.mjs';
import { importHost } from '../src/host.mjs';
import { writeDeliveryArchonShim } from './deliver-fixture.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflow, writeWorkflows } from './release-fixture.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATES = ['provenance', 'verify', 'final-gate'];

// A project with DH-1 and DH-2 claimed by codex:w1, and a fake Archon that prints one detail fixture.
function project() {
  const { project: p, root } = setup(2);
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  fs.copyFileSync(process.execPath, archon);
  fs.mkdirSync(path.join(p, '.harness/releases/test'), { recursive: true });
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test' }));
  // The release copy holds the harness files the ledger names, as a build copies them, and its content hash is its folder's.
  // A run that names this release is checked against it and against the baseline ledger, as an installed release is.
  const relDir = path.join(p, '.harness/releases/test');
  for (const f of git(p, 'ls-files', '.harness/bin').split('\n').filter(Boolean)) {
    const dest = path.join(relDir, 'bin', f.slice('.harness/bin/'.length));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(p, f), dest);
  }
  const gates = { 'hornbook-task': GATES };
  const facts = writeWorkflows(relDir, gates, { 'hornbook-task': legacyWorkflow(GATES) });
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml');
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  fs.writeFileSync(path.join(relDir, 'release.json'), JSON.stringify({ id: 'test', skills: {}, content, lockFingerprint, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(p, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  importHost(ROOT, builder, { HB_HOME: home });
  // The task branches are cut from main, so main holds the active release and the run's surfaces are unchanged.
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  fs.writeFileSync(path.join(p, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(relDir), reused: {}, preexisting }));
  git(p, 'add', '.harness/ledger.json', '.harness/active.json');
  git(p, 'commit', '-qm', 'harness test');
  git(p, 'push', '-q', 'origin', 'main');
  for (const id of ['DH-1', 'DH-2']) {
    makeReady(p, id);
    task(p, ['claim', id], { as: 'codex:w1' });
  }
  const fixture = path.join(root, 'detail.json');
  const launches = path.join(root, 'provider-launches');
  const shim = path.join(root, 'archon-shim.cjs');
  writeDeliveryArchonShim(shim, fixture, { launches });
  const env = { ...process.env, HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  let proof;
  const hb = (...args) => {
    const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', ...args, '--project', p], { encoding: 'utf8', env, windowsHide: true });
    if (args[0] === 'hornbook-task' && proof) fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    let out = null;
    try { out = JSON.parse(r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1)); } catch { /* not a summary */ }
    return { ...r, out };
  };
  // The supervisor records a launched run itself once Archon exits; wait for it so the explicit check is the second
  // observer rather than a race with it.
  const settled = async () => {
    for (let i = 0; i < 900; i++) {
      const dir = path.join(p, '.harness');
      const logs = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^last-run-.*\.log$/.test(f)) : [];
      const live = logs.map((f) => {
        try { return Number(fs.readFileSync(path.join(dir, f), 'utf8').match(/supervisor-pid (\d+)/)?.[1]) || null; } catch { return null; }
      }).filter(Boolean).filter((pid) => { try { process.kill(pid, 0); return true; } catch { return false; } });
      if (logs.length && !live.length) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail('the detached supervisor did not finish recording the run');
  };
  let n = 0;
  // A run whose worktree is a real git worktree of the project, cut from `from`, with one commit unless `commit` is false.
  const runCase = ({ from = 'origin/hb/task/DH-1', commit = true, provenance = 'DH-1', message = 'DH-1', status = 'completed', nodes = {}, execution = {}, metadata } = {}) => {
    n += 1;
    const run = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const wt = path.join(root, `wt-${n}`);
    git(p, 'fetch', '-q', 'origin');
    git(p, 'worktree', 'add', '-q', '--detach', wt, from);
    if (commit) {
      fs.mkdirSync(path.join(wt, 'src/dh-1'), { recursive: true });
      fs.writeFileSync(path.join(wt, `src/dh-1/run-${n}.txt`), `${n}\n`);
      git(wt, 'add', '-A', 'src');
      git(wt, 'commit', '-qm', `run ${n}`);
    }
    const head = git(wt, 'rev-parse', 'HEAD');
    const tree = git(wt, 'rev-parse', 'HEAD^{tree}');
    const branch = `hb/hornbook-task-${n}`;
    git(p, 'branch', branch, head);
    proof = { run, workflow: 'hornbook-task', deliveryLaunch: { task: message, branch } };
    fs.appendFileSync(path.join(p, '.harness/runs.jsonl'), JSON.stringify(proof) + '\n');
    const art = path.join(root, 'arch/artifacts/runs', run);
    fs.mkdirSync(path.join(art, 'reviews'), { recursive: true });
    fs.writeFileSync(path.join(art, 'provenance.json'), JSON.stringify({ branch, task: `Backlog task ${provenance} (version x): Task`, release: 'test', lockFingerprint, builder, baseline: git(p, 'rev-parse', from) }));
    fs.writeFileSync(path.join(art, 'reviews/1.json'), JSON.stringify({ n: 1, head, tree, verdict: 'approve', findings: [] }));
    const states = { ...Object.fromEntries(GATES.map((g) => [g, 'completed'])), 'review-r1': 'completed', ...nodes };
    fs.writeFileSync(fixture, JSON.stringify({ workflow_name: 'hornbook-task', status, user_message: `Backlog task ${message} (version x): Task`, working_path: wt, checkout_baseline: { commit: git(p, 'rev-parse', from) },
      transcript_path: `${root.replaceAll('\\', '/')}/arch/logs/${run}.jsonl`, events: [{ workflow_run_id: run, event_type: 'node_started', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' } } }, { workflow_run_id: run, event_type: 'node_completed', step_name: 'review-r1', data: { attempt: { id: 'attempt-1' }, node_output: JSON.stringify({ verdict: 'approve' }) } }], runs: [], total: 0, ...(metadata && { metadata }),
      nodes: Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, ...(nodeId === 'review-r1' ? { outputPreview: '{"verdict":"approve"}' } : {}), ...((execution[nodeId] || nodeId === 'review-r1') && { execution: { ...execution[nodeId], ...(nodeId === 'review-r1' && { attempt: { id: 'attempt-1' }, binding: { ...execution[nodeId]?.binding, sessionOrigin: 'fresh' } }) } }) })) }));
    return { run, head, tree, art };
  };
  const origin = (id = 'DH-1') => git(p, 'ls-remote', 'origin', `refs/heads/hb/task/${id}`).split(/\s/)[0];
  // Every receipt this run wrote on the ledger, read raw.
  const receipts = (run) => {
    const { ledger, history } = task(p, ['history', '--json']);
    return history.map((h) => JSON.parse(git(p, 'show', `${ledger}:${h.receipt}`))).filter((r) => r.run === run);
  };
  // Every run receipt this run wrote, as the bytes stored on the ledger.
  const runReceipts = (run) => {
    const { ledger, history } = task(p, ['history', '--json']);
    return history.map((h) => git(p, 'show', `${ledger}:${h.receipt}`)).filter((t) => { const r = JSON.parse(t); return r.run === run && r.type === 'run'; });
  };
  return { p, hb, runCase, origin, receipts, runReceipts, fixture, launches, env, root, settled };
}

const short = (s) => s.slice(0, 12);

describe('hb run delivers a passing hornbook-task run to its task branch', () => {
  test('a passing run is pushed; a contained head is unchanged; a diverged branch is refused', async () => {
    const { p, hb, runCase, origin, receipts, settled } = project();
    const base = origin();
    // #1, #2: fast-forward from the batch baseline.
    const one = runCase();
    const dropped = [
      { receipt: 'receipts/DH-2/missing.json', finding: 'A' },
      { receipt: 'receipts/DH-2/other.json', finding: 'B' },
    ];
    const reviewFile = path.join(one.art, 'reviews/1.json');
    const review = JSON.parse(fs.readFileSync(reviewFile, 'utf8'));
    review.coverage = dropped.map((entry) => ({ ...entry, result: 'resolved' }));
    fs.writeFileSync(reviewFile, JSON.stringify(review));
    const launch1 = hb('hornbook-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch1.status, 0, launch1.stderr);
    assert.equal(launch1.out.run, one.run);
    await settled();
    const r1 = hb('--check', one.run, '--as', 'codex:w1');
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.out.verdict, 'passed');
    assert.equal(r1.out.recorded.unchanged, true, 'the supervisor recorded the run before this check');
    assert.equal(r1.out.recorded.droppedCoverage, undefined);
    assert.deepEqual(receipts(one.run).find((r) => r.type === 'review').coverage, [], 'stray coverage entries are dropped, not recorded');
    assert.equal(origin(), one.head);
    const delivered = { branch: 'hb/task/DH-1', from: base, to: one.head, outcome: 'pushed' };
    assert.deepEqual(r1.out.recorded.delivery, { branch: 'hb/task/DH-1', from: one.head, to: one.head, outcome: 'unchanged' });
    assert.deepEqual(receipts(one.run).find((r) => r.type === 'run').delivery, delivered);
    const status = task(p, ['status', 'DH-1', '--json']);
    assert.equal(status.inputs.taskBranch, one.head);
    assert.ok(!JSON.stringify(status.gates).includes('no commits after the batch baseline'), JSON.stringify(status.gates));
    // #4: origin already at the run head. The task is at VERIFY, so a second build is refused; --check still records it.
    const two = runCase({ commit: false });
    assert.equal(two.head, one.head);
    const launch2 = hb('hornbook-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch2.status, 1);
    assert.match(launch2.stderr, /DH-1 is at VERIFY, so its reviewed work is integrated rather than built again/);
    const r2 = hb('--check', two.run, '--as', 'codex:w1');
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(r2.out.recorded.droppedCoverage, undefined);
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
    // #3: a run cut before that commit has diverged from origin. The new head is unreviewed, so the task is at REVIEW
    // and a build still starts; --check refuses the diverged delivery.
    const three = runCase({ from: one.head });
    const launch3 = hb('hornbook-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch3.status, 0, launch3.stderr);
    assert.equal(launch3.out.run, three.run);
    await settled();
    const r3 = hb('--check', three.run, '--as', 'codex:w1');
    assert.equal(r3.status, 1);
    assert.equal(r3.out.verdict, 'passed');
    const reason = `run branch hb/hornbook-task-3: origin hb/task/DH-1 is at ${short(past)}, which is not an ancestor of run head ${short(three.head)}; not pushed; fix the cause and retry with hb run --check ${three.run} --as <actor>`;
    assert.match(r3.stderr, new RegExp(`task branch not delivered: ${reason}`));
    assert.equal(origin(), past);
    assert.deepEqual(receipts(three.run).find((r) => r.type === 'run').delivery, { branch: 'hb/task/DH-1', from: past, to: null, outcome: 'refused', reason });
  });
});

describe('hb run keeps per-step token accounting (DH-23)', () => {
  const spend = (input, cacheRead, output, cost) => ({ spend: { tokens: { source: 'provider', value: { input, output, cacheRead, cacheWrite: 0 } }, costUsd: cost === undefined ? { source: 'unavailable', reason: 'not_reported' } : { source: 'provider', value: cost } } });
  const script = { spend: { tokens: { source: 'unavailable', reason: 'not_applicable' } } };
  const MARKED = '# Costs\n\n<!-- hb:costs:begin -->\nold\n<!-- hb:costs:end -->\n\nhand-kept\n';

  test('the run receipt keeps the first snapshot; a recheck rewrites no receipt; mismatched provenance refuses delivery', async () => {
    const { p, hb, runCase, runReceipts, fixture, settled } = project();
    const one = runCase({
      execution: { provenance: script, verify: spend(1000, 400, 50, 0.25), 'review-r1': spend(2000, 1500, 80, 0.5), 'final-gate': script },
      metadata: { total_tokens_in: 3000, total_cache_read_tokens: 1900, total_tokens_out: 130, total_cost_usd: 0.75 },
    });
    const launch = hb('hornbook-task', '--task', 'DH-1', '--as', 'codex:w1');
    assert.equal(launch.status, 0, launch.stderr);
    assert.equal(launch.out.run, one.run);
    await settled();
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
    fs.unlinkSync(fixture + '.run'); // The retained detail can be checked even when the project list is empty.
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
    const { batch } = buildBatch({ run: two.run, workflow: 'hornbook-task', verdict: 'passed', provenance, nodes: {} },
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

// A recording refusal identifies the passed run, the cause and the retry, and a retained passed run that a pre-fix
// recorder refused for a joined reference records through the active check once, without launching a provider.
describe('a recording refusal and retained passed coverage', () => {
  test('the refusal names the run, its verdict, the cause and the retry; the retained run then records joined coverage once', () => {
    const { p, hb, runCase, receipts, launches } = project();
    const base = task(p, ['status', 'DH-1', '--json']).batchBaseline;
    const first = commitOnTaskBranch(p, 'DH-1', 'src/dh-1/source.txt');
    task(p, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'source-review.json', { base, head: first, findings: [{ id: 'F1', severity: 'blocker', text: 'broken' }] })], { as: 'claude:reviewer' });
    const source = task(p, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type === 'review').at(-1).receipt;
    // A mismatched joined reference is a genuine refusal by the active check: nothing is recorded.
    const refusedRun = runCase();
    const refusedReview = path.join(refusedRun.art, 'reviews/1.json');
    fs.writeFileSync(refusedReview, JSON.stringify({ n: 1, head: refusedRun.head, tree: refusedRun.tree, verdict: 'approve', findings: [], coverage: [{ receipt: `${source}#WRONG`, finding: 'F1', result: 'resolved' }] }));
    const refused = hb('--check', refusedRun.run, '--as', 'claude:coord');
    assert.equal(refused.status, 1, refused.stderr);
    assert.equal(refused.out.run, refusedRun.run);
    assert.equal(refused.out.verdict, 'passed');
    assert.match(refused.out.recorded.refused, /mismatched or ambiguous coverage reference/);
    assert.match(refused.stderr, new RegExp(`run ${refusedRun.run} recording refused \\(verdict passed\\): .*mismatched or ambiguous`));
    assert.match(refused.stderr, new RegExp(`hb run --check ${refusedRun.run}`));
    assert.deepEqual(receipts(refusedRun.run), []);
    const refusedJson = hb('--check', refusedRun.run, '--as', 'claude:coord', '--json');
    assert.equal(refusedJson.status, 1, refusedJson.stderr);
    assert.equal(refusedJson.out.verdict, 'passed');
    assert.match(refusedJson.out.actionable.blockers.map((b) => b.message).join('\n'), new RegExp(`Recording refused \\(run ${refusedRun.run}, verdict passed\\): .*mismatched or ambiguous`));
    assert.match(refusedJson.out.actionable.next_action, new RegExp(`Fix the recording refusal and retry: hb run --check ${refusedRun.run}`));
    assert.deepEqual(receipts(refusedRun.run), []);
    // A retained passed run whose joined reference the pre-fix recorder refused records now, and a repeat adds nothing.
    const kept = runCase();
    const keptReview = path.join(kept.art, 'reviews/1.json');
    fs.writeFileSync(keptReview, JSON.stringify({ n: 1, head: kept.head, tree: kept.tree, verdict: 'approve', findings: [], coverage: [{ receipt: `${source}#F1`, finding: 'F1', result: 'resolved' }] }));
    const originalReview = fs.readFileSync(keptReview);
    const provenance = fs.readFileSync(path.join(kept.art, 'provenance.json'));
    const script = path.join(p, '.harness/bin/task.mjs');
    const fixed = fs.readFileSync(script, 'utf8');
    assert.ok(fixed.includes('fields.coverage.map(normalizeCoverage)'), 'the recorder normalizes joined references');
    assert.ok(fixed.includes('attestCoverage(model, id, fields, a, earlier, type, dropped)'), 'record-batch passes its dropped list');
    let refusedEarlier;
    try {
      fs.writeFileSync(script, fixed.replace('fields.coverage.map(normalizeCoverage)', 'fields.coverage')
        .replace('attestCoverage(model, id, fields, a, earlier, type, dropped)', 'attestCoverage(model, id, fields, a, earlier, type)'));
      refusedEarlier = hb('--check', kept.run, '--as', 'claude:coord');
    } finally { fs.writeFileSync(script, fixed); }
    assert.equal(refusedEarlier.status, 1, refusedEarlier.stderr);
    assert.equal(refusedEarlier.out.verdict, 'passed');
    assert.match(refusedEarlier.out.recorded.refused, /unknown code finding .*#F1#F1/);
    assert.deepEqual(receipts(kept.run), []);
    const recorded = hb('--check', kept.run, '--as', 'claude:coord');
    assert.equal(recorded.status, 0, recorded.stderr);
    assert.equal(recorded.out.verdict, 'passed');
    const saved = receipts(kept.run);
    const review = saved.find((r) => r.type === 'review');
    assert.deepEqual(review.coverage.map(({ receipt, finding, result }) => ({ receipt, finding, result })), [{ receipt: source, finding: 'F1', result: 'resolved' }]);
    const repeat = hb('--check', kept.run, '--as', 'claude:coord', '--json');
    assert.equal(repeat.status, 0, repeat.stderr);
    assert.equal(repeat.out.recorded.unchanged, true);
    assert.deepEqual(receipts(kept.run), saved);
    assert.deepEqual(fs.readFileSync(keptReview), originalReview);
    assert.deepEqual(fs.readFileSync(path.join(kept.art, 'provenance.json')), provenance);
    assert.equal(fs.existsSync(launches), false, 'no provider run was launched');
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

// DH-1020: hb deliver adopts the groom the pump started, and waits out a launch proof whose run id binds seconds after it
// was written. These drive the deliver seam with fixture journals and launches; no project processes are started.
const AT = 'claude:coord';
const approvalGate = [{ into: 'READY', ok: false, reasons: ['no PO approval for the current version'] }];

// The injected parts of one delivery over fixtures: the task script, the Archon run list, the journals and the launches.
// `extra` overrides or, with an undefined value, restores the real implementation that key would default to.
function deliveryDeps({ stage, claim = { actor: { id: AT } }, gates = [], po = 'human:po', fastLaneProposal, listing = () => [], resume, launch, extra = {} }) {
  const at = { stage, claim, gates };
  const calls = [], resumed = [];
  const deps = {
    calls, resumed,
    admission: 'the coordinator confirmed the instruction and the capacity', recordAdmission: () => {}, sayAdmission: () => {},
    now: () => '2026-01-01T00:00:00.000Z',
    task: (_project, args) => {
      if (args[0] === 'show') return { ledger: 'l', version: 'v', meta: { coordinator: AT, po, owner: 'human:owner' }, sections: { description: '', scope: '', excluded: '', acceptance: '- [ ] #1 criteria' } };
      if (args[0] === 'history') return { ledger: 'l', history: [] };
      return { ledger: 'l', version: 'v', stage: at.stage, fastLane: null, fastLaneProposal, claim: at.claim, open: { task: [], code: [] }, children: [], gates: at.gates };
    },
    runs: () => { const rows = listing(); return { runs: rows, total: rows.length }; },
    readJournals: () => [], journal: () => [], readReceipt: () => { throw new Error('no receipt'); },
    continuation: () => null,
    launch: async (_project, workflow) => { calls.push(workflow); return launch(workflow, at); },
    resume: async (_project, runId) => { resumed.push(runId); return resume(runId, at); },
    ...extra,
  };
  return deps;
}

test('delivery proposes the fast lane before launching a groom', async () => {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-proposal-'));
  fs.mkdirSync(path.join(project, '.git'));
  const command = `hb task fast-lane DH-1 --attest observable --as ${AT}`;
  const po = 'human:po(qa)';
  for (const [actor, as] of [[AT, AT], [po, "'human:po(qa)'"]]) {
    const writes = [];
    const deps = deliveryDeps({
      stage: 'REFINING', claim: null, gates: [{ into: 'READY', ok: false, reasons: ['no grill receipt'] }],
      po,
      fastLaneProposal: { eligible: true, reasons: [], command },
      launch: () => ({ run: 'groom-new', status: 'completed', verdict: 'passed', recorded: { proposalApplied: true } }),
      extra: { recordAdmission: (...args) => writes.push(args) },
    });
    const result = await deliver(project, 'DH-1', actor, deps);
    assert.deepEqual(deps.calls, []);
    assert.deepEqual(deps.resumed, []);
    assert.deepEqual(writes, []);
    assert.equal(result.outcome, 'fast-lane-proposed');
    assert.equal(result.command, command);
    assert.ok(result.nextAction.includes(command));
    assert.ok(result.nextAction.includes(`hb task fast-lane DH-1 --full --as ${as}`));
    assert.ok(result.nextAction.includes(`hb deliver DH-1 --as ${as}`));
  }
});

test('delivery records a signs selection, rereads READY, and launches no groom', async () => {
  for (const scenario of [
    { actor: AT, gates: approvalGate, outcome: 'approval-required' },
    { actor: 'human:po', gates: [{ into: 'READY', ok: false, reasons: ['the PO declined this version'] }], outcome: 'blocked', reason: /the PO declined this version/ },
    { actor: AT, refusal: 'auto selection is off', outcome: 'blocked', reason: /auto selection is off/ },
  ]) {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-auto-lane-'));
    fs.mkdirSync(path.join(project, '.git'));
    const writes = [];
    let selected = false;
    const deps = deliveryDeps({
      stage: 'REFINING', claim: null, gates: [{ into: 'READY', ok: false, reasons: ['no grill receipt'] }],
      fastLaneProposal: { eligible: true, auto: true, reasons: [] },
    });
    const readTask = deps.task;
    deps.task = (p, args) => {
      if (args[0] === 'fast-lane') {
        writes.push(args);
        if (scenario.refusal) throw new Error(scenario.refusal);
        selected = true;
        return;
      }
      const data = readTask(p, args);
      return args[0] === 'status' && selected ? { ...data, fastLaneProposal: null, gates: scenario.gates } : data;
    };
    const result = await deliver(project, 'DH-1', scenario.actor, deps);
    assert.deepEqual(writes, [['fast-lane', 'DH-1', '--attest', 'signs', '--as', scenario.actor]]);
    assert.equal(result.outcome, scenario.outcome);
    if (scenario.reason) assert.match(result.reason, scenario.reason);
    assert.deepEqual(deps.calls, []);
    assert.deepEqual(deps.resumed, []);
  }
});

describe('hb deliver adopts the pump\'s groom and waits for a launch binding (DH-1020)', () => {
  test('a groom the pump started after the run list was read is adopted and never launched beside (AC 1)', async () => {
    for (const [what, result] of [
      ['still running', (run, at) => ({ run, status: 'completed', verdict: 'passed', recorded: { proposalApplied: true } })],
      // The pump recorded it, and retired its worktree, before delivery's check: a stored passed verdict, no new receipt.
      ['already recorded', (run, at) => ({ run, status: 'completed', verdict: 'passed', readOnly: true, recorded: null })],
    ]) {
      const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-adopt-'));
      fs.mkdirSync(path.join(project, '.git'));
      let listings = 0;
      const pumpGroom = { id: 'groom-pump', workflow_name: 'hornbook-groom', status: 'running', started_at: '2026-01-01T00:00:00.000Z', user_message: 'DH-1\nRun input: none' };
      const deps = deliveryDeps({
        stage: 'REFINING', claim: null, gates: [{ into: 'READY', ok: false, reasons: ['no groom of the current version'] }],
        fastLaneProposal: { eligible: true, reasons: [], command: `hb task fast-lane DH-1 --attest observable --as ${AT}` },
        // The first read is the one before the pump starts its groom; every later read is the pump's running groom.
        listing: () => (++listings === 1 ? [] : [pumpGroom]),
        resume: (runId, at) => { at.gates = approvalGate; return result(runId, at); },
      });
      const outcome = await deliver(project, 'DH-1', AT, deps);
      assert.equal(outcome.outcome, 'approval-required', `${what}: ${JSON.stringify(outcome)}`);
      assert.deepEqual(deps.resumed, ['groom-pump'], what);
      assert.deepEqual(deps.calls, [], `${what}: two grooms of one version would make the second record-batch refuse`);
    }
  });

  test('with no groom run in the listing, delivery launches its own groom as before (AC 1 regression)', async () => {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-adopt-'));
    fs.mkdirSync(path.join(project, '.git'));
    const deps = deliveryDeps({
      stage: 'REFINING', claim: null, gates: [{ into: 'READY', ok: false, reasons: ['no groom of the current version'] }],
      resume: () => assert.fail('nothing is adopted'),
      launch: (workflow, at) => {
        assert.equal(workflow, 'hornbook-groom');
        at.gates = approvalGate;
        return { run: 'groom-new', status: 'completed', verdict: 'passed', recorded: { proposalApplied: true } };
      },
    });
    const result = await deliver(project, 'DH-1', AT, deps);
    assert.equal(result.outcome, 'approval-required', JSON.stringify(result));
    assert.deepEqual([deps.calls, deps.resumed], [['hornbook-groom'], []]);
  });

  // A launch proof already in runs.jsonl without its run id, and the run record the continuation reads once it binds.
  const binding = (project) => {
    fs.mkdirSync(path.join(project, '.git'));
    const state = path.join(project, '.hornbook');
    const artifacts = path.join(project, 'artifacts');
    fs.mkdirSync(state, { recursive: true });
    fs.mkdirSync(artifacts, { recursive: true });
    const proof = { task: 'DH-1', branch: 'hb/hornbook-task-1', taskBranch: 'b'.repeat(40), version: 'v', actor: AT, baseline: 'b'.repeat(40), release: 'r' };
    const file = path.join(state, 'runs.jsonl');
    fs.writeFileSync(file, `${JSON.stringify({ workflow: 'hornbook-task', deliveryLaunch: proof })}\n`);
    fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run: 'source-1', status: 'completed', verdict: 'passed', provenance: { criteriaSnapshot: { id: 'DH-1' } } }));
    return { file, artifacts, proof };
  };

  test('a build launch whose run id binds within the grace window completes without the unbound-launch stop (AC 2)', async () => {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-binding-'));
    const { file, artifacts, proof } = binding(project);
    const pauses = [];
    const deps = deliveryDeps({
      stage: 'IMPLEMENTING',
      resume: (runId, at) => { at.stage = 'VERIFY'; return { run: runId, status: 'completed', verdict: 'passed', recorded: { delivery: { outcome: 'pushed' } } }; },
      launch: () => assert.fail('a bound source is resumed, not launched'),
      extra: {
        continuation: undefined,
        bindingMs: 5000, bindingPollMs: 5000,
        // The binding Archon writes seconds later, on the first poll.
        pause: async (ms) => { pauses.push(ms); fs.appendFileSync(file, `${JSON.stringify({ run: 'source-1', workflow: 'hornbook-task', deliveryLaunch: proof, artifacts })}\n`); },
      },
    });
    const result = await deliver(project, 'DH-1', AT, deps);
    assert.equal(result.outcome, 'admission-required', JSON.stringify(result));
    assert.deepEqual(pauses, [5000]);
    assert.deepEqual(deps.resumed, ['source-1']);
    assert.deepEqual(deps.calls, []);
  });

  test('after the grace window an unbound launch stops exactly as before (AC 2)', async () => {
    const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-binding-'));
    binding(project);
    const pauses = [];
    const deps = deliveryDeps({
      stage: 'IMPLEMENTING',
      resume: () => assert.fail('an unbound source is never resumed'),
      launch: () => assert.fail('an unbound launch is never followed by a new one'),
      extra: { continuation: undefined, bindingMs: 0, pause: async (ms) => { pauses.push(ms); } },
    });
    const result = await deliver(project, 'DH-1', AT, deps);
    assert.equal(result.outcome, 'blocked', JSON.stringify(result));
    assert.equal(result.reason, 'a source launch has no run id; resolve that launch before continuing');
    assert.deepEqual(pauses, [], 'a zero window polls nothing');
    assert.deepEqual([deps.resumed, deps.calls], [[], []]);
  });
});
