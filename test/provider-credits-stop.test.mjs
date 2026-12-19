// A run whose step failed because the provider account has no credits says so: hb run --check leads with it, the
// continuation and the retrospective name it, and the review and refine cycles start no further round (DH-2421).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { verifyRun } from '../src/archon.mjs';
import { expandRounds } from '../src/build.mjs';
import { detect } from '../src/retrospect.mjs';
import { ROOT, RUN, node, stage, useArchon } from './run-retrospective-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

// Issue #312's error as Archon wrote it for a Pi step on an OpenAI key.
const CREDITS = 'Loop iteration 1 failed: provider reported unknown: You have no credits remaining. Add credits to continue using the API';
const WORDING = '"You have no credits remaining"';
const STOP = 'provider account has no credits';

const root = fs.mkdtempSync(path.join(TEST_TMP, 'provider-credits-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));

// One checked run whose implement step failed for lack of credits, shared by the report and retrospective cases.
let checked;
function creditsRun() {
  if (checked) return checked;
  const s = stage({ status: 'failed', implementState: 'failed', gate: 'failed', seed: false });
  const detail = JSON.parse(fs.readFileSync(s.detail, 'utf8'));
  detail.nodes[0] = { ...node('implement', 'failed', 1000, 0), error: CREDITS };
  fs.writeFileSync(s.detail, JSON.stringify(detail));
  const restore = useArchon(s.detail);
  try { checked = verifyRun(s.p, RUN, 'hornbook-task', { actor: 'claude:tester' }); } finally { restore(); }
  return checked;
}

test('hb run --check leads with the credits stop: the step, the provider words and what to do', () => {
  const record = creditsRun();
  assert.equal(record.verdict, 'blocked');
  const [first] = record.problems;
  assert.ok(first.includes(STOP), `no credits stop first: ${record.problems.join(' | ')}`);
  for (const part of ['implement', WORDING, 'add credits', 'another provider', 'hb run --clear-route-hold']) assert.ok(first.includes(part), `${part} missing from: ${first}`);
  // Only the recognised wording is quoted, never the rest of the provider's text.
  assert.equal(first.includes('Add credits to continue using the API'), false, first);
  assert.deepEqual(record.providerCredits, { step: 'implement', wording: 'You have no credits remaining' });
});

test('the retrospective blames the empty account, not a failed final gate', () => {
  const causes = detect(creditsRun()).map((f) => f.cause);
  assert.ok(causes.includes('provider-error:credits'), causes.join(', '));
  assert.equal(causes.includes('final-gate-failed'), false, causes.join(', '));
});

test('a source run that stopped for lack of credits is blocked with the credits stop, not unavailable evidence', () => {
  const project = path.join(root, 'continuation'), artifacts = path.join(project, 'artifacts');
  fs.mkdirSync(path.join(project, '.harness'), { recursive: true });
  fs.mkdirSync(artifacts);
  const version = 'a'.repeat(64), run = '00000000-0000-4000-8000-000000000002';
  const claim = { actor: { id: 'codex:builder' }, receipt: 'claim.json', baseline: 'b'.repeat(40) };
  const proof = { task: 'APP-1', version, actor: claim.actor.id, claimReceipt: claim.receipt, claimBaseline: claim.baseline, baseline: claim.baseline, release: 'test', branch: 'task-run' };
  const provenance = { ...proof, run, workflow: 'hornbook-task', criteriaSnapshot: { id: 'APP-1', version: version.slice(0, 12) } };
  const rows = [{ run, workflow: 'hornbook-task', deliveryLaunch: proof }, { run, workflow: 'hornbook-task', artifacts }];
  fs.writeFileSync(path.join(project, '.harness/runs.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n'));
  fs.writeFileSync(path.join(artifacts, 'run-record.json'), JSON.stringify({ run, status: 'failed', verdict: 'blocked', provenance, nodeErrors: { implement: CREDITS } }));
  const continuation = stoppedContinuation(project, { id: 'APP-1', version, claim, decisions: [] });
  assert.equal(continuation.action, 'blocked');
  assert.ok(continuation.reason.includes(STOP) && continuation.reason.includes(WORDING), continuation.reason);
  assert.notEqual(continuation.reason, 'the source stop evidence is unavailable');
});

// --- the round checks of the built cycles, run with a stand-in Archon ---

const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const built = (w) => expandRounds(fs.readFileSync(path.join(ROOT, 'components/workflows', w, `${w}.yaml`), 'utf8').replace(/\r\n/g, '\n'), `${w}.yaml`);
const block = (text, id) => {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => l === `  - id: ${id}` || l.startsWith(`  - id: ${id} `));
  let j = i + 1;
  while (j < lines.length && !/^  - id: /.test(lines[j])) j++;
  return i < 0 ? '' : lines.slice(i, j).join('\n');
};
// The node's bash body, with the installed gate path pointed at this checkout's gate.
const bashOf = (text, id) => {
  const lines = block(text, id).split('\n');
  const at = lines.indexOf('    bash: |');
  assert.ok(at > 0, `${id} has no bash body`);
  return lines.slice(at + 1).filter((l) => l.startsWith('      ')).map((l) => l.slice(6)).join('\n')
    .replaceAll('node .archon/workflows/hornbook/.shared/gate.mjs', `"${process.execPath}" "${GATE}"`);
};

// A stand-in Archon that answers only `workflow get <run> --verbose --json` for its own run, with these node states.
let stubs = 0;
function standIn(run, nodes) {
  const file = path.join(root, `archon-${++stubs}.mjs`);
  fs.writeFileSync(file, `#!/usr/bin/env node
const want = ${JSON.stringify(['workflow', 'get', run, '--verbose', '--json'])};
if (JSON.stringify(process.argv.slice(2)) !== JSON.stringify(want)) { process.stderr.write('unexpected call ' + process.argv.slice(2).join(' ')); process.exit(2); }
process.stdout.write(${JSON.stringify(JSON.stringify({ nodes }))});
`, { mode: 0o755 });
  return file;
}

function runNode(text, id, caller) {
  const cwd = fs.mkdtempSync(path.join(root, 'node-'));
  const art = path.join(cwd, 'art');
  fs.mkdirSync(art);
  const env = { ...process.env, ARTIFACTS_DIR: art, HB_HEAVY_CHECKS: '0' };
  for (const k of ['WORKFLOW_ID', 'HB_ARCHON', 'ARCHON_NODE_EXECUTION']) delete env[k];
  return spawnSync('bash', ['-c', bashOf(text, id)], { cwd, env: { ...env, ...caller }, encoding: 'utf8', windowsHide: true });
}

test('the gate keeps the same credits wordings as the shared recogniser, insufficient_quota among them', async () => {
  const { CREDITS_WORDINGS, creditsOf } = await import('../components/backlog/lib/provider-credits.mjs');
  const copy = fs.readFileSync(GATE, 'utf8').match(/^const CREDITS_WORDINGS = (\[.*\]);$/m)?.[1];
  assert.ok(copy, 'gate.mjs has no CREDITS_WORDINGS line');
  assert.deepEqual(JSON.parse(copy.replaceAll("'", '"')), CREDITS_WORDINGS);
  assert.ok(CREDITS_WORDINGS.includes('insufficient_quota'));
  assert.deepEqual(creditsOf({ review: 'exit code 1', implement: CREDITS }), { step: 'implement', wording: 'You have no credits remaining' });
  assert.equal(creditsOf({ implement: "you've hit your usage limit; purchase more credits" }), null);
});

const cycles = [
  { workflow: 'hornbook-groom', cycle: 'refine-cycle', first: 'draft', failed: 'draft-r1' },
  { workflow: 'hornbook-task', cycle: 'review-cycle', first: 'review-head', failed: 'implement' },
];

for (const { workflow, cycle, first, failed } of cycles) {
  test(`${workflow}: a step failed for lack of credits fails the ${cycle} checks, so round 2 does not start`, () => {
    const text = built(workflow);
    // Round 2's first step runs only when round 1's check printed open.
    assert.match(block(text, `${first}-r2`), new RegExp(`when: "\\$${cycle}-check-r1\\.output == 'open'"`));
    const caller = { WORKFLOW_ID: 'run-credits', HB_ARCHON: standIn('run-credits', [{ nodeId: failed, state: 'failed', error: CREDITS }]) };
    const check = runNode(text, `${cycle}-check-r1`, caller);
    assert.notEqual(check.status, 0, check.stdout);
    assert.notEqual(check.stdout.trim(), 'open');
    assert.ok(check.stdout.includes(STOP) && check.stdout.includes(WORDING) && check.stdout.includes(failed), check.stdout + check.stderr);
    // The final cycle node names the credits stop instead of its round limit.
    const final = runNode(text, cycle, caller);
    assert.notEqual(final.status, 0);
    assert.ok(final.stdout.includes(STOP), final.stdout + final.stderr);
    assert.equal(final.stdout.includes('reached its limit'), false, final.stdout);
  });

  test(`${workflow}: the ${cycle} check prints open as before when the run's node states cannot be read or name no credits stop`, () => {
    const text = built(workflow);
    for (const caller of [{}, { WORKFLOW_ID: 'run-other', HB_ARCHON: standIn('run-other', [{ nodeId: failed, state: 'failed', error: 'exit code 1' }]) }]) {
      const check = runNode(text, `${cycle}-check-r1`, caller);
      assert.equal(check.status, 0, check.stderr);
      assert.equal(check.stdout.trim(), 'open');
    }
  });
}
