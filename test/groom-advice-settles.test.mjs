// Groom advice that a later round repairs leaves the advice list (DH-1719): each round's open list shows earlier should
// findings beside blockers, so a reviewer can name one resolved, while a should finding still never keeps a round open.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');

// --- the gate's rounds ---

function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env, NODE_OPTIONS: '', HB_ACTOR: '', HB_SESSION: '' };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}
const as = (node, run = 'run1') => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) });

// A gate folder after load-task, with `carried` as what it carried from the ledger.
function gateDir(carried = []) {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'hb-advice-'));
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  const art = path.join(cwd, 'art');
  fs.mkdirSync(art);
  fs.copyFileSync(path.join(FIXTURE, 'proposal.md'), path.join(art, 'proposal.md'));
  writeJson(path.join(art, 'task.json'), { ...readJson(path.join(FIXTURE, 'task.json')), size: { budget: 20000 } });
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@t'], ['add', '-A'], ['commit', '-qm', 'base']]) {
    execFileSync('git', a, { cwd, stdio: 'pipe', windowsHide: true });
  }
  if (carried.length) writeJson(path.join(art, 'carried.json'), { round: 0, carried: true, findings: carried });
  return { cwd, art };
}
const ok = (res) => { assert.equal(res.status, 0, res.stderr); return res; };
const propose = (cwd, n) => ok(gate(cwd, ['proposal', 'art', String(n)], as(`check-proposal-r${n}`)));
const review = (cwd, n, g, out) => gate(cwd, ['save-grill', 'art', g, String(n)], as(`save-grills-r${n}`), JSON.stringify({ findings: [], observations: [], rechecked: [], ...out }));
const routeOf = (cwd, n) => gate(cwd, ['synthesis-route', 'art', String(n)], as(`synthesis-route-r${n}`)).stdout.trim();
const listed = (art) => readJson(path.join(art, 'round/open.json')).findings;

const C1 = { ref: 'receipts/DH-33/a-grill-1.json#C1', id: 'C1', severity: 'should', text: 'carried advice', version: 'v0', draft: null };
const S1 = { id: 'S1', severity: 'should', text: 'tighten the title' };
const S1_REF = 'run:run1:grill-structure-r1#S1';

// Round 1 saves `findings` from grill-structure and settles quietly (advice only), and round 2's draft is checked.
function roundTwo(findings, carried = [C1]) {
  const dir = gateDir(carried);
  propose(dir.cwd, 1);
  ok(review(dir.cwd, 1, 'grill-structure', { findings }));
  ok(review(dir.cwd, 1, 'grill-risk', {}));
  ok(gate(dir.cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1')));
  propose(dir.cwd, 2);
  return dir;
}

test('#1 round 2 lists the carried should finding and round 1\'s should finding by reference', () => {
  const { art } = roundTwo([S1]);
  assert.deepEqual(listed(art).map((f) => f.ref), [C1.ref, S1_REF]);
  const own = listed(art)[1];
  assert.deepEqual([own.id, own.severity, own.text, own.draft], ['S1', 'should', S1.text, 'rounds/1/proposal.md']);
});

test('#2 a round-2 reviewer naming a listed should finding keeps that reference', () => {
  const { cwd, art } = roundTwo([S1]);
  const saved = ok(review(cwd, 2, 'grill-structure', { rechecked: [S1_REF] }));
  assert.doesNotMatch(saved.stderr, /left out/);
  assert.deepEqual(readJson(path.join(art, 'rounds/2/grill-structure.json')).rechecked, [S1_REF]);
});

test('#3 listed should findings that no reviewer names never keep a round open', () => {
  const { cwd } = roundTwo([S1]);
  ok(review(cwd, 2, 'grill-structure', {}));
  ok(review(cwd, 2, 'grill-risk', {}));
  assert.equal(routeOf(cwd, 2), 'quiet');
  ok(gate(cwd, ['save-synthesis', 'art', '2'], as('save-synthesis-r2')));
  assert.equal(gate(cwd, ['settled', 'art']).status, 0);
});

test('#6 a question finding is never listed for a reviewer to settle', () => {
  const { art } = roundTwo([{ id: 'Q1', severity: 'blocker', kind: 'question', text: 'which owner decides?' }], []);
  assert.ok(!listed(art).some((f) => f.id === 'Q1'), JSON.stringify(listed(art)));
});

// --- the ledger ---

// A groom run's receipt, as the host records it from its round files.
const runReceipt = (project, run, node, round, findings, extra = {}) => ({
  type: round === 1 ? 'grill' : 'recheck', ...(round > 1 && { subject: 'task' }), task: 'DH-1', run, node, role: 'reviewer', round, findings,
  actor: { kind: 'agent', id: `archon:${run}:${node}`, host: 'archon', model: 'unknown', session: run },
  taskVersion: task(project, ['status', 'DH-1', '--json']).version, ...extra,
});
const record = (project, receipts) => task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'b.json', { receipts })], { as: 'claude:coord' });
const S2 = { id: 'S2', severity: 'should', text: 'name the default' };

test('#4 a should finding a later round names leaves the advice list; one it does not name stays', () => {
  const { project } = setup(1);
  record(project, [runReceipt(project, 'run-a', 'grill-structure-r1', 1, [S1, S2])]);
  record(project, [runReceipt(project, 'run-a', 'grill-structure-r2', 2, [], { rechecked: ['run:run-a:grill-structure-r1#S1'] })]);
  const listedAdvice = task(project, ['findings', 'DH-1', '--subject', 'task', '--json']);
  assert.deepEqual(listedAdvice.advice.map((f) => f.id), ['S2']);
});

test('#5 an earlier run\'s unsettled should finding is carried for recheck, but not as an open finding', () => {
  const { project } = setup(1);
  record(project, [runReceipt(project, 'run-a', 'grill-structure-r1', 1, [S2, { id: 'Q2', severity: 'should', kind: 'question', text: 'who decides?' }])]);
  const toRecheck = task(project, ['show', 'DH-1', '--json']).derived.toRecheck;
  assert.deepEqual(toRecheck.map((e) => [e.ref.replace(/^.*#/, '#'), e.severity, e.run, e.node]), [['#S2', 'should', 'run-a', 'grill-structure-r1']]);
  // load-task carries it into the open list, never into the round-0 synthesis the drafter repairs.
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  ok(gate(project, ['load-task', art, 'DH-1']));
  assert.deepEqual(readJson(path.join(art, 'carried.json')).findings.map((f) => [f.id, f.severity]), [['S2', 'should']]);
  assert.ok(!fs.existsSync(path.join(art, 'synthesis.json')));
});
