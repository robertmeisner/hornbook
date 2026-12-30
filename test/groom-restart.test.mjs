// Groom runs that start again, and rounds with nothing to merge: a restarted run carries the task's open findings and
// the earlier run's drafts (DH-526, DH-529), a task with no PO stops at load (DH-467, DH-472), the synthesis
// step answers in JSON (DH-504), and a round without a material reviewer finding skips the synthesis model step (DH-505).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { refine, setup, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { buildBatch } from '../src/verdict-recording.mjs';
import { roundProblems } from '../src/run-verify.mjs';
import { expandRounds } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const SOURCE = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\r\n/g, '\n');

function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env, NODE_OPTIONS: '', HB_ACTOR: '', HB_SESSION: '' };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}
const as = (node, run = 'run1') => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: node }) });

// --- load: carried findings and drafts, and the role check ---

const grill = (project, id, findings, who) => task(project, ['record', id, 'grill', '--file', writeJsonFile(tmp(), 'g.json', { findings })], { as: `claude:${who}`, env: { HB_SESSION: `s-${who}` } });
// A groom run's receipt, as the host records it from its round files.
const runReceipt = (project, run, node, round, findings) => ({
  type: round === 1 ? 'grill' : 'recheck', ...(round > 1 && { subject: 'task' }), task: 'DH-1', run, node, role: 'reviewer', round, findings,
  actor: { kind: 'agent', id: `archon:${run}:${node}`, host: 'archon', model: 'unknown', session: run },
  taskVersion: task(project, ['status', 'DH-1', '--json']).version,
});
const record = (project, receipts) => task(project, ['record-batch', '--file', writeJsonFile(tmp(), 'b.json', { receipts })], { as: 'claude:coord' });

test('load-task carries every undecided finding with its reference and the draft of its own run, and the open ones as the first synthesis', () => {
  const p = setup(2);
  const f1 = { id: 'F1', severity: 'blocker', text: 'proposal.md:31 leaves the owner open.' };
  const f2 = { id: 'F2', severity: 'blocker', text: 'split/1.md:4 names no test.' };
  const h1 = { id: 'H1', severity: 'blocker', text: 'recorded by hand' };
  // Two earlier groom runs found F1 in round 1 and F2 in round 2; a person recorded H1 by hand.
  record(p.project, [runReceipt(p.project, 'run-a', 'grill-structure-r1', 1, [f1, { id: 'N1', severity: 'nit', text: 'a nit' }])]);
  record(p.project, [runReceipt(p.project, 'run-b', 'grill-risk-r2', 2, [f2])]);
  grill(p.project, 'DH-1', [h1], 'reviewer');
  const receipts = task(p.project, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.type !== 'draft').map((r) => r.receipt);
  const runs = tmp();
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(runs, file)), { recursive: true }); fs.writeFileSync(path.join(runs, file), text); };
  write('run-a/rounds/1/proposal.md', 'run a, round 1 draft');
  write('run-a/rounds/2/proposal.md', 'run a, round 2 draft');
  write('run-b/rounds/2/proposal.md', 'run b, round 2 draft');
  write('run-b/rounds/2/split/1.md', 'run b, round 2, child 1');
  const art = path.join(runs, 'new');
  fs.mkdirSync(art);

  const res = gate(p.project, ['load-task', art, 'DH-1']);
  assert.equal(res.status, 0, res.stderr);
  // The host reads the task line first; the carry line follows it.
  assert.match(res.stdout, /^DH-1 version [0-9a-f]{12} at ledger [0-9a-f]{12}\ncarried 3 finding\(s\) from earlier reviews, 3 open now, and 2 earlier draft\(s\)\n$/);
  const carried = readJson(path.join(art, 'carried.json'));
  const version = readJson(path.join(art, 'task.json')).version;
  // Each finding points into the draft of its own run and round, not the latest run's.
  assert.deepEqual(carried.findings.map(({ version: v, ...f }) => f), [
    { ref: `${receipts[0]}#F1`, ...f1, draft: 'previous/run-a/1/proposal.md' },
    { ref: `${receipts[1]}#F2`, ...f2, draft: 'previous/run-b/2/proposal.md' },
    { ref: `${receipts[2]}#H1`, ...h1, draft: null },
  ]);
  assert.equal(carried.carried, true);
  assert.equal(carried.round, 0, 'no round of this run, so it settles none');
  assert.equal(carried.version, version);
  assert.equal(fs.readFileSync(path.join(art, 'previous/run-a/1/proposal.md'), 'utf8'), 'run a, round 1 draft');
  assert.equal(fs.readFileSync(path.join(art, 'previous/run-b/2/split/1.md'), 'utf8'), 'run b, round 2, child 1');
  assert.ok(!fs.existsSync(path.join(art, 'previous/run-a/2')), 'only the rounds a finding came from');
  const synthesis = readJson(path.join(art, 'synthesis.json'));
  assert.deepEqual([synthesis.round, synthesis.carried, synthesis.findings], [0, true, carried.findings]);

  // A copy that fails does not stop the load: that draft is null and one line says why.
  const blocked = path.join(runs, 'blocked');
  fs.mkdirSync(blocked);
  fs.writeFileSync(path.join(blocked, 'previous'), 'a file where the folder would go');
  const skipped = gate(p.project, ['load-task', blocked, 'DH-1']);
  assert.equal(skipped.status, 0, skipped.stderr);
  assert.match(skipped.stderr, /^the draft of run run-a round 1 was not copied to previous\/: \S.*$/m);
  assert.deepEqual(readJson(path.join(blocked, 'carried.json')).findings.map((f) => f.draft), [null, null, null]);

  // Without the earlier run folders the findings are still carried, and the note says where the text is.
  const alone = path.join(tmp(), 'art');
  fs.mkdirSync(alone);
  assert.equal(gate(p.project, ['load-task', alone, 'DH-1']).status, 0);
  assert.match(readJson(path.join(alone, 'carried.json')).note, /null when this machine no longer holds it; the task text in task\.json is then the nearest text/);
  assert.ok(!fs.existsSync(path.join(alone, 'previous')));

  // A task with no finding starts as before, also beside earlier runs, and a load that runs again removes what an
  // earlier load carried.
  const clean = path.join(runs, 'clean');
  fs.mkdirSync(clean);
  for (const f of ['carried.json', 'synthesis.json']) writeJson(path.join(clean, f), { round: 0, carried: true, findings: [f1] });
  const second = gate(p.project, ['load-task', clean, 'DH-2']);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(fs.readdirSync(clean), ['task.json']);
});

test('a carried finding reported again under its id is a second open entry, and both are carried by their own references', () => {
  const p = setup(1);
  const finding = { id: 'F1', severity: 'blocker', text: 'still unresolved' };
  grill(p.project, 'DH-1', [finding], 'reviewer');
  // A reviewer of the restarted run reported the unresolved finding again with its original id.
  grill(p.project, 'DH-1', [finding], 'second');
  const open = task(p.project, ['show', 'DH-1', '--json']).derived.open.task;
  // The ledger keys a finding by its receipt and id, so the same id in a new receipt is its own entry, as a new id would be.
  assert.deepEqual(open.map((f) => f.finding), ['F1', 'F1']);
  assert.equal(new Set(open.map((f) => f.receipt)).size, 2);
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  assert.equal(gate(p.project, ['load-task', art, 'DH-1']).status, 0);
  assert.deepEqual(readJson(path.join(art, 'carried.json')).findings.map((f) => f.ref), open.map((f) => `${f.receipt}#F1`));
});

test('an approved task carries its undecided findings for the reviewers, but none for the drafter', () => {
  const p = setup(1);
  grill(p.project, 'DH-1', [{ id: 'F1', severity: 'blocker', text: 'decided' }], 'reviewer');
  const receipt = task(p.project, ['history', '--task', 'DH-1', '--json']).history.find((r) => r.type === 'grill').receipt;
  task(p.project, ['record', 'DH-1', 'adjudication', '--file', writeJsonFile(tmp(), 'a.json', { subject: 'task', dispositions: [{ receipt, finding: 'F1', disposition: 'rejected', note: 'addressed' }] })], { as: 'claude:coord' });
  // Recorded at the approved version and named resolved by a reviewer of that version: open for no one now.
  record(p.project, [runReceipt(p.project, 'run-a', 'grill-structure-r1', 1, [{ id: 'S1', severity: 'blocker', text: 'settled' }])]);
  record(p.project, [{ ...runReceipt(p.project, 'run-a', 'grill-structure-r2', 2, []), rechecked: ['run:run-a:grill-structure-r1#S1'] }]);
  task(p.project, ['ready', 'DH-1', '--channel', 'chat: approved'], { as: 'human:robert' });
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  const res = gate(p.project, ['load-task', art, 'DH-1']);
  assert.equal(res.status, 0, res.stderr);
  // A new draft is a new version, so the reviewers recheck S1 again; the drafter has nothing open to repair.
  assert.deepEqual(readJson(path.join(art, 'carried.json')).findings.map((f) => f.id), ['S1']);
  assert.ok(!fs.existsSync(path.join(art, 'synthesis.json')));
  assert.match(res.stdout, /\ncarried 1 finding\(s\) from earlier reviews, 0 open now\n$/);
});

test('load-task refuses a missing PO with either owner state and gives per-task recovery before model work', () => {
  const p = setup(0);
  for (const owner of ['', 'human:robert']) {
    const id = task(p.project, ['new', 'PO missing', '--json'], { as: 'claude:coord' }).id;
    refine(p.project, id, 'human:robert', { po: '', owner });
    const art = path.join(tmp(), 'art');
    fs.mkdirSync(art);
    const res = gate(p.project, ['load-task', art, id]);
    assert.equal(res.status, 1, res.stdout);
    assert.match(res.stderr, new RegExp('GATE FAILED: ' + id + ' has no product owner yet'));
    assert.ok(res.stderr.includes('hb task save ' + id + ' --as <the product owner>'), res.stderr);
    assert.match(res.stderr, /product owner is a person.*as themselves/);
    assert.doesNotMatch(res.stderr, /hb task role-default|has no owner/);
    assert.ok(!fs.existsSync(path.join(art, 'synthesis.json')));
  }
});

test('load-task permits either owner state when PO is present: acceptance still needs its owner', () => {
  const p = setup(1);
  for (const owner of ['', 'human:robert']) {
    refine(p.project, 'DH-1', 'human:robert', { owner });
    const art = path.join(tmp(), 'art');
    fs.mkdirSync(art);
    const res = gate(p.project, ['load-task', art, 'DH-1']);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /^DH-1 version [0-9a-f]{12} at ledger /m);
  }
});

test('load-task trusts the saved PO only when an older reader omits roles', () => {
  const { project } = setup(1);
  const art = tmp();
  const shown = task(project, ['show', 'DH-1', '--json', '--related']);
  delete shown.roles;
  const load = () => {
    fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), [
      "import assert from 'node:assert/strict';",
      "assert.deepEqual(process.argv.slice(2), ['show', 'DH-1', '--ref', 'origin/hb/backlog', '--json', '--related']);",
      'console.log(' + JSON.stringify(JSON.stringify(shown)) + ');',
    ].join('\n'));
    return gate(project, ['load-task', art, 'DH-1']);
  };
  const legacy = load();
  assert.equal(legacy.status, 0, legacy.stderr);
  for (const roles of [{ po: { holder: '' } }, {}, null, { po: { holder: '  ' } }]) {
    shown.roles = roles;
    assert.match(load().stderr, /has no product owner yet/);
  }
});

for (const po of ['human:robert', "''"]) test('load-task and proposal keep handed-over fields with original PO ' + po, () => {
  const { project } = setup(1);
  const art = tmp();
  const next = 'codex:next';
  refine(project, 'DH-1', 'human:robert', { po, implementer: "''" });
  const auth = { owner: 'human:robert', roles: ['po', 'coordinator', 'implementer'], delegate: next, tasks: ['DH-1'],
    words: 'Appoint codex:next to refine and build DH-1.', source: 'fixture owner instruction' };
  task(project, ['handover', 'DH-1', '--authorization', writeJsonFile(art, 'auth.json', auth)], { as: next });
  const res = gate(project, ['load-task', art, 'DH-1']);
  assert.equal(res.status, 0, res.stderr);
  const card = readJson(path.join(art, 'task.json'));
  assert.equal(card.meta.po, po === "''" ? '' : po);
  assert.equal(card.meta.implementer, '');
  assert.equal(card.meta.coordinator, 'claude:coord');
  for (const role of auth.roles) assert.equal(card.roles[role].holder, next);
  const content = card.raw.replace('The change.', 'A clearer change.');
  const proposal = (text) => {
    fs.writeFileSync(path.join(art, 'proposal.md'), text);
    return gate(project, ['proposal', art, '1'], as('check-proposal-r1'));
  };
  const batch = (text, fail = false) => task(project, ['record-batch', '--file', writeJsonFile(art, 'batch.json', {
    receipts: [], proposal: { task: card.id, expectVersion: card.version, loaded: card.raw, content: text },
  })], { as: next, fail });
  const replacement = content.replace(/^implementer:.*$/m, 'implementer: ' + next);
  if (po === "''") assert.match(batch(replacement, true), /implementer/);
  else {
    assert.match(proposal(replacement).stderr, /GATE FAILED: .*implementer/);
    assert.match(proposal(content.replace(/^coordinator:.*$/m, 'coordinator: ' + next)).stderr, /GATE FAILED: .*coordinator/);
  }
  const check = proposal(content);
  assert.equal(check.status, 0, check.stderr);
  batch(content);
  const saved = task(project, ['show', card.id, '--json']);
  assert.match(saved.raw, /A clearer change\./);
  assert.deepEqual(saved.roles, card.roles);
  for (const role of auth.roles) assert.equal(saved.meta[role], card.meta[role]);
});

test('load-task saves task.json with its related tasks and prints the same two lines; the draft prompt tells the drafter what to do with them (DH-928)', () => {
  const p = setup(2);
  refine(p.project, 'DH-1', 'claude:coord', { dependencies: "['DH-2']" });
  grill(p.project, 'DH-1', [{ id: 'F1', severity: 'blocker', text: 'a finding to carry' }], 'reviewer');
  const art = path.join(tmp(), 'art');
  fs.mkdirSync(art);
  const res = gate(p.project, ['load-task', art, 'DH-1']);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^DH-1 version [0-9a-f]{12} at ledger [0-9a-f]{12}\ncarried 1 finding\(s\) from earlier reviews, 1 open now\n$/);
  assert.deepEqual(readJson(path.join(art, 'task.json')).related, [{ id: 'DH-2', title: 'Task 2', stage: 'REFINING', claim: null, why: ['dependency'] }]);
  assert.match(SOURCE, /`related`[^\n]*`dependency`[^\n]*`stage` is IDEA or REFINING a `material:` question in Open Questions/);
});

// --- the synthesis route ---

// A gate folder at round 1 with both reviewers saved; grills is each reviewer's findings. outputs keeps what each
// bash node printed, as Archon records it for the host.
function round(grills, budget = 20000) {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'hb-route-'));
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  const art = path.join(cwd, 'art');
  fs.mkdirSync(art);
  fs.copyFileSync(path.join(FIXTURE, 'proposal.md'), path.join(art, 'proposal.md'));
  writeJson(path.join(art, 'task.json'), { ...readJson(path.join(FIXTURE, 'task.json')), size: { budget } });
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@t'], ['add', '-A'], ['commit', '-qm', 'base']]) {
    execFileSync('git', a, { cwd, stdio: 'pipe', windowsHide: true });
  }
  const outputs = {};
  const check = gate(cwd, ['proposal', 'art', '1'], as('check-proposal-r1'));
  assert.equal(check.status, 0, check.stderr);
  outputs['check-proposal-r1'] = check.stdout;
  outputs['save-grills-r1'] = '';
  for (const [g, findings] of Object.entries(grills)) {
    const saved = gate(cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), JSON.stringify({ findings }));
    assert.equal(saved.status, 0, g);
    outputs['save-grills-r1'] += saved.stdout;
  }
  return { cwd, art, outputs };
}
const route = (cwd, caller = as('synthesis-route-r1')) => gate(cwd, ['synthesis-route', 'art', '1'], caller);
// The save node of a round whose synthesize step was skipped: Archon gives it an empty output to pass on.
const save = (cwd, input = '') => gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), input);
const NIT = { id: 'S1', severity: 'nit', text: 'a wish' };

test('a quiet round is routed past the model, and its own save node saves the reviewers\' nits and prints the synthesis line', () => {
  const { cwd, art } = round({ 'grill-structure': [NIT], 'grill-risk': [] });
  const res = route(cwd);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'quiet\n', 'the when: line compares the whole output');
  assert.ok(!fs.existsSync(path.join(art, 'synthesis.json')), 'the route decides and saves nothing');
  const saved = save(cwd);
  assert.equal(saved.status, 0, saved.stderr);
  const synthesis = readJson(path.join(art, 'rounds/1/synthesis.json'));
  assert.equal(synthesis.round, 1);
  assert.deepEqual(synthesis.findings.filter((f) => f.id === 'S1'), [NIT]);
  assert.ok(!synthesis.findings.some((f) => f.severity !== 'nit'));
  assert.deepEqual(readJson(path.join(art, 'synthesis.json')), synthesis);
  assert.match(saved.stdout, /^round 1: 0 material finding\(s\)\nsave-synthesis round 1 sha256 [0-9a-f]{32}\n$/);
  assert.equal(gate(cwd, ['settled', 'art']).status, 0, 'a quiet round is a settled round');
});

test('a material finding or a draft over the budget goes to the model, and a missing model output is refused', () => {
  const material = round({ 'grill-structure': [], 'grill-risk': [{ id: 'R1', severity: 'blocker', text: 'guess' }] });
  assert.equal(route(material.cwd).stdout, 'merge\n');
  const empty = save(material.cwd);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /GATE FAILED: round 1: the synthesize step left no output, and the round is not a quiet one/);
  assert.ok(!fs.existsSync(path.join(material.art, 'synthesis.json')));
  const merged = save(material.cwd, JSON.stringify({ findings: [{ id: 'M1', severity: 'blocker', text: 'merged R1' }] }));
  assert.equal(merged.status, 0, merged.stderr);
  assert.deepEqual(readJson(path.join(material.art, 'synthesis.json')).findings.map((f) => f.id), ['M1']);

  // Over the budget the round cannot settle, and the next round's synthesis continues this round's session.
  const over = round({ 'grill-structure': [], 'grill-risk': [] }, 100);
  assert.equal(route(over.cwd).stdout, 'merge\n');
  assert.equal(save(over.cwd).status, 1);

  const quiet = round({ 'grill-structure': [], 'grill-risk': [] });
  const wrong = route(quiet.cwd, as('save-synthesis-r1'));
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /GATE FAILED: caller: node save-synthesis-r1 is not synthesis-route-r1/);
  // Only the round's own save node saves a synthesis, quiet or not.
  const other = gate(quiet.cwd, ['save-synthesis', 'art', '1'], as('synthesis-route-r1'));
  assert.match(other.stderr, /GATE FAILED: caller: node synthesis-route-r1 is not save-synthesis-r1/);
  assert.ok(!fs.existsSync(path.join(quiet.art, 'synthesis.json')));
});

test('the host accepts a settled run whose round 1 was quiet: the round matches and its proposal is applied', () => {
  const { cwd, art, outputs } = round({ 'grill-structure': [NIT], 'grill-risk': [] });
  outputs['synthesis-route-r1'] = route(cwd).stdout;
  const saved = save(cwd);
  assert.equal(saved.status, 0, saved.stderr);
  outputs['save-synthesis-r1'] = saved.stdout;
  const loaded = readJson(path.join(art, 'task.json'));
  outputs.load = `${loaded.id} version ${loaded.version.slice(0, 12)} at ledger ${'c'.repeat(12)}`;
  writeJson(path.join(art, 'provenance.json'), { run: 'run1', task: loaded.id });
  // Archon's record of the run: the model step of the quiet round and every node of the later rounds were skipped.
  const states = { provenance: 'completed', load: 'completed', 'baseline-check': 'completed', 'split-state': 'completed' };
  for (const n of [1, 2, 3]) {
    for (const id of ['draft', 'check-proposal', 'grill-structure', 'grill-risk', 'save-grills', 'synthesis-route', 'synthesize', 'save-synthesis']) states[`${id}-r${n}`] = n === 1 ? 'completed' : 'skipped';
    states[`refine-cycle-check-r${n}`] = 'completed';
    outputs[`refine-cycle-check-r${n}`] = 'settled';
  }
  Object.assign(states, { 'synthesize-r1': 'skipped', 'refine-cycle': 'completed', integrity: 'completed', 'final-gate': 'completed' });
  const nodes = Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, outputPreview: outputs[nodeId] ?? null }));

  // The host's round check, as hb run --wait and --check run it on Archon's node list and the run's artifacts.
  assert.deepEqual(roundProblems(nodes, art, 'completed'), []);
  // The synthesis on disk is the one the round's own save node printed, which is what the host compares at a round limit.
  const line = outputs['save-synthesis-r1'].match(/^save-synthesis round 1 sha256 ([0-9a-f]{32})$/m);
  assert.ok(line, outputs['save-synthesis-r1']);
  const record = { run: 'run1', workflow: 'hornbook-groom', status: 'completed', provenance: { task: loaded.id, provider: 'claude', requestedModel: 'm' }, nodes: states, outputs };
  const { batch, refusal } = buildBatch(record, { actor: 'claude:coord', artifacts: art, status: {} });
  assert.equal(refusal, undefined);
  assert.deepEqual(batch.receipts.map((r) => `${r.type}:${r.node}`), ['draft:draft-r1', 'grill:grill-structure-r1', 'grill:grill-risk-r1']);
  assert.equal(batch.proposal.content, fs.readFileSync(path.join(art, 'proposal.md'), 'utf8'));
  assert.equal(batch.proposal.expectVersion, loaded.version);
});

// --- the open list of every round (DH-684) ---

// A gate folder after load: `carried` is what load-task carried from the ledger.
function loaded(carried = []) {
  const { cwd, art } = round({});
  fs.rmSync(path.join(art, 'rounds'), { recursive: true, force: true });
  fs.rmSync(path.join(art, 'round'), { recursive: true, force: true });
  if (carried.length) writeJson(path.join(art, 'carried.json'), { round: 0, carried: true, findings: carried });
  return { cwd, art };
}
const propose = (cwd, n) => { const r = gate(cwd, ['proposal', 'art', String(n)], as(`check-proposal-r${n}`)); assert.equal(r.status, 0, r.stderr); };
const review = (cwd, n, g, out) => gate(cwd, ['save-grill', 'art', g, String(n)], as(`save-grills-r${n}`), JSON.stringify({ findings: [], observations: [], rechecked: [], ...out }));
const routeOf = (cwd, n) => gate(cwd, ['synthesis-route', 'art', String(n)], as(`synthesis-route-r${n}`)).stdout.trim();
const synthesize = (cwd, n, findings) => { const r = gate(cwd, ['save-synthesis', 'art', String(n)], as(`save-synthesis-r${n}`), findings ? JSON.stringify({ findings }) : ''); assert.equal(r.status, 0, r.stderr); };
const settles = (cwd) => gate(cwd, ['settled', 'art']).status === 0;
const listed = (art) => readJson(path.join(art, 'round/open.json')).findings.map((f) => f.ref);

test('every round lists the open findings by reference; a round settles only when each is named and none is new', () => {
  const F1 = { ref: 'receipts/DH-33/a-grill-1.json#F1', id: 'F1', severity: 'blocker', text: 'carried', version: 'v0', draft: null };
  const { cwd, art } = loaded([F1]);
  // Round 1 of a restarted run shows what load carried.
  propose(cwd, 1);
  assert.deepEqual(listed(art), [F1.ref]);
  // A reference the round did not list is left out; the risk reviewer is silent on F1.
  const saved = review(cwd, 1, 'grill-structure', { findings: [{ id: 'S1', severity: 'blocker', text: 'new' }], rechecked: ['receipts/DH-33/other.json#F9'] });
  assert.equal(saved.status, 0, saved.stderr);
  assert.match(saved.stderr, /grill-structure round 1: 1 rechecked reference\(s\) left out/);
  assert.deepEqual(readJson(path.join(art, 'rounds/1/grill-structure.json')).rechecked, []);
  assert.equal(review(cwd, 1, 'grill-risk', {}).status, 0);
  assert.equal(routeOf(cwd, 1), 'merge');
  synthesize(cwd, 1, [{ id: 'M1', severity: 'blocker', text: 'merged S1' }]);
  // The drafter reads F1 as still open, with its reference, beside the round's merged finding.
  assert.deepEqual(readJson(path.join(art, 'synthesis.json')).findings.map((f) => f.ref ?? f.id), ['M1', F1.ref]);
  assert.equal(settles(cwd), false);

  // Round 2 lists F1 and round 1's own finding by the reference its receipt will have. Naming S1 alone leaves F1 open,
  // so the round goes to the model and does not settle, even with no new finding.
  propose(cwd, 2);
  const S1 = 'run:run1:grill-structure-r1#S1';
  assert.deepEqual(listed(art), [F1.ref, S1]);
  assert.equal(review(cwd, 2, 'grill-structure', { rechecked: [S1] }).status, 0);
  assert.equal(review(cwd, 2, 'grill-risk', {}).status, 0);
  assert.equal(routeOf(cwd, 2), 'merge');
  synthesize(cwd, 2, []);
  assert.deepEqual(readJson(path.join(art, 'synthesis.json')).findings.map((f) => f.ref), [F1.ref]);
  assert.equal(settles(cwd), false);

  // Round 3 lists S1 again, because round 2's check was of other text; both reviewers together name everything.
  propose(cwd, 3);
  assert.deepEqual(listed(art), [F1.ref, S1]);
  assert.equal(review(cwd, 3, 'grill-structure', { rechecked: [S1] }).status, 0);
  assert.equal(review(cwd, 3, 'grill-risk', { rechecked: [F1.ref] }).status, 0);
  assert.equal(routeOf(cwd, 3), 'quiet');
  synthesize(cwd, 3);
  assert.equal(settles(cwd), true);
});

test('a contradicted prerequisite keeps one id across rounds and is reported again while observed, whoever names the earlier one', () => {
  const { cwd, art } = loaded();
  const observed = (criterion, result) => ({ observations: [{ criterion, intent: 'prerequisite', result, evidence: 'src/store.mjs:3' }] });
  propose(cwd, 1);
  assert.equal(review(cwd, 1, 'grill-risk', observed('#2 The store keeps its index', 'fail')).status, 0);
  assert.equal(review(cwd, 1, 'grill-structure', {}).status, 0);
  const [first] = readJson(path.join(art, 'rounds/1/grill-risk.json')).findings;
  assert.match(first.id, /^ROBS-[0-9a-f]{8}$/);
  synthesize(cwd, 1, [first]);

  // Round 2: reworded only in case and punctuation, it is the same finding and is reported again under its id. Its
  // observer cannot name the earlier one; the other reviewer can, which settles nothing while the new copy stands.
  propose(cwd, 2);
  const ref = `run:run1:grill-risk-r1#${first.id}`;
  assert.equal(review(cwd, 2, 'grill-risk', { ...observed('#2 the store keeps its index.', 'fail'), rechecked: [ref] }).status, 0);
  assert.equal(review(cwd, 2, 'grill-structure', { rechecked: [ref] }).status, 0);
  const second = readJson(path.join(art, 'rounds/2/grill-risk.json'));
  assert.deepEqual([second.findings.map((f) => f.id), second.rechecked], [[first.id], []]);
  assert.deepEqual(readJson(path.join(art, 'rounds/2/grill-structure.json')).rechecked, [ref]);
  assert.equal(routeOf(cwd, 2), 'merge');
  synthesize(cwd, 2, [second.findings[0]]);
  assert.equal(settles(cwd), false);

  // Round 3: the prerequisite holds now, and the reviewer names both copies.
  propose(cwd, 3);
  const refs = [ref, `run:run1:grill-risk-r2#${first.id}`];
  assert.deepEqual(listed(art), refs);
  assert.equal(review(cwd, 3, 'grill-risk', { ...observed('#2 The store keeps its index', 'pass'), rechecked: refs }).status, 0);
  assert.equal(review(cwd, 3, 'grill-structure', {}).status, 0);
  assert.equal(routeOf(cwd, 3), 'quiet');
  synthesize(cwd, 3);
  assert.equal(settles(cwd), true);
});

test('a contradiction id covers the criterion number, so criteria named only by number stay apart', () => {
  const { cwd, art } = loaded();
  propose(cwd, 1);
  const bare = (criterion) => ({ criterion, intent: 'prerequisite', result: 'fail', evidence: 'src/a.mjs:1' });
  assert.equal(review(cwd, 1, 'grill-structure', { observations: [bare('#2'), bare('#3'), bare('#3 ')] }).status, 0);
  assert.equal(new Set(readJson(path.join(art, 'rounds/1/grill-structure.json')).findings.map((f) => f.id)).size, 2);
});

test('a reviewer or synthesis finding with an unknown severity fails its save', () => {
  const { cwd, art } = loaded();
  propose(cwd, 1);
  const bad = review(cwd, 1, 'grill-structure', { findings: [{ id: 'S1', severity: 'major', text: 'not a known severity' }] });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /GATE FAILED: grill-structure: finding "S1" has severity "major"; each finding needs an id and a severity of blocker, should or nit/);
  assert.ok(!fs.existsSync(path.join(art, 'rounds/1/grill-structure.json')));
  for (const g of ['grill-structure', 'grill-risk']) assert.equal(review(cwd, 1, g, {}).status, 0);
  const synth = gate(cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), JSON.stringify({ findings: [{ id: 'M1', severity: 'Blocker', text: 'x' }] }));
  assert.equal(synth.status, 1);
  assert.match(synth.stderr, /GATE FAILED: synthesize: finding "M1" has severity "Blocker"/);
});

// --- the workflow source ---

const node = (text, id, next) => text.slice(text.indexOf(`- id: ${id}\n`), text.indexOf(`- id: ${next}\n`));

test('each round routes its synthesis: the model step runs only on merge and the save node runs after either route', () => {
  const text = expandRounds(SOURCE, 'hornbook-groom.yaml');
  for (const r of [1, 2, 3]) {
    const routeNode = node(text, `synthesis-route-r${r}`, `synthesize-r${r}`);
    assert.match(routeNode, new RegExp(`^    depends_on: \\[save-grills-r${r}\\]$`, 'm'));
    assert.match(routeNode, new RegExp(`gate\\.mjs synthesis-route "\\$ARTIFACTS_DIR" ${r}$`, 'm'));
    const synth = node(text, `synthesize-r${r}`, `save-synthesis-r${r}`);
    assert.match(synth, new RegExp(`^    depends_on: \\[synthesis-route-r${r}\\]\\n(?: *#.*\\n)*    when: "\\$synthesis-route-r${r}\\.output == 'merge'"$`, 'm'));
    // No failed dependency and one completed: the save node runs when the model step was skipped, and not after a failure.
    assert.match(node(text, `save-synthesis-r${r}`, `refine-cycle-check-r${r}`), new RegExp(`^    depends_on: \\[synthesis-route-r${r}, synthesize-r${r}${r > 1 ? `, synthesize-fresh-r${r}` : ''}\\]\\n(?: *#.*\\n)*    trigger_rule: none_failed_min_one_success$`, 'm'));
    assert.match(node(text, `refine-cycle-check-r${r}`, r < 3 ? `draft-r${r + 1}` : 'refine-cycle'), new RegExp(`^    depends_on: \\[save-synthesis-r${r}[,\\]]`, 'm'));
  }
});

test('the synthesis prompt asks for the JSON answer only, and every round\'s prompts name the open list', () => {
  const flat = (id, next) => node(SOURCE, id, next).replace(/\s+/g, ' ');
  const synth = flat('synthesize', 'save-synthesis');
  assert.doesNotMatch(synth, /synthesizer\.md/, 'that guide orders a Markdown report file and its own reviewers');
  for (const s of [
    'Your whole answer is the JSON object of this step\'s output format: a findings list whose items each have an id, a severity (blocker, should or nit) and a text.',
    'Write no report file and no Markdown, and start no reviewers or subagents.',
  ]) assert.ok(synth.includes(s), s);
  for (const [id, next] of [['grill-structure', 'grill-risk'], ['grill-risk', 'save-grills']]) {
    const prompt = flat(id, next);
    for (const s of [
      'In every round, read $ARTIFACTS_DIR/round/open.json.',
      'also those found resolved in an earlier draft, because only a check of the current draft counts',
      'List in rechecked the `ref` of each one you checked and found resolved, exactly as written there',
      'Do not report an earlier finding again: an unresolved one stays open as it was recorded',
      'Report only new problems as new findings, with ids that none of the listed findings uses.',
    ]) assert.ok(prompt.includes(s), `${id}: ${s}`);
    assert.doesNotMatch(prompt, /report only the unresolved ones|carried\.json/, id);
  }
  const draft = flat('draft', 'check-proposal');
  for (const s of [
    'An entry of synthesis.json that carries a `ref` is an earlier finding',
    'In round 1 a $ARTIFACTS_DIR/synthesis.json marked `carried` holds the task\'s open findings from earlier reviews instead: resolve them the same way.',
  ]) assert.ok(draft.includes(s), s);
});
