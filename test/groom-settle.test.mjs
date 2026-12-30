// A groom pays for no round that cannot help (DH-744): a round after a refused draft or after a fresh round starts its
// reviewers and synthesis fresh, and a round whose only open items are owner questions settles; the questions reach the
// saved task's Open Questions.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildBatch, questionLine, withQuestions } from '../src/verdict-recording.mjs';
import { roundProblems, sessionProblems } from '../src/run-verify.mjs';
import { checkSessionRules, expandRounds } from '../src/build.mjs';
import { parseTask, renderTask, taskVersion } from '../components/backlog/lib/format.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { fixtures, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const SOURCE = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\r\n/g, '\n');
const BUILT = expandRounds(SOURCE, 'hornbook-groom.yaml');
const RUN = 'run1';
const hash = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);

function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env, NODE_OPTIONS: '' };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}
const as = (node) => ({ WORKFLOW_ID: RUN, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: RUN, path: node }) });
const ok = (res) => { assert.equal(res.status, 0, res.stderr); return res.stdout; };

// --- the built graph ---

const graph = new Map();
for (const block of BUILT.split(/^(?=  - id: )/m).filter((b) => b.startsWith('  - id: '))) {
  graph.set(block.match(/^  - id: ([\w-]+)/)[1], {
    deps: block.match(/^    depends_on: \[(.*)\]/m)?.[1].split(',').map((x) => x.trim()) ?? [],
    when: block.match(/^    when: (.*)$/m)?.[1],
    rule: block.match(/^    trigger_rule: (.*)$/m)?.[1],
    context: block.match(/^    context: (.*)$/m)?.[1],
    body: block,
  });
}

test('every node that resumes a reviewer or synthesis session runs only when the route says its source ran, and has a fresh twin', () => {
  assert.ok(!graph.has('resume-route-r1'), 'round 1 has no route');
  for (const r of [2, 3]) {
    assert.deepEqual(graph.get(`resume-route-r${r}`).deps, [`check-proposal-r${r}`]);
    for (const id of ['grill-structure', 'grill-risk']) {
      const resuming = graph.get(`${id}-r${r}`), twin = graph.get(`${id}-fresh-r${r}`);
      assert.deepEqual([resuming.context, twin.context], [`{ resume: ${id}-r${r - 1} }`, 'fresh']);
      // grill-risk also keeps its own condition, the pair grill route (DH-1280).
      const pair = id === 'grill-risk' ? `$grill-route-r${r}.output == 'pair' && ` : '';
      assert.deepEqual([resuming.when, twin.when], [`"${pair}$resume-route-r${r}.output == 'resume'"`, `"${pair}$resume-route-r${r}.output == 'fresh'"`]);
      assert.deepEqual(twin.deps, resuming.deps);
      assert.ok(resuming.deps.includes(`resume-route-r${r}`));
    }
    const [synth, twin] = [graph.get(`synthesize-r${r}`), graph.get(`synthesize-fresh-r${r}`)];
    assert.deepEqual([synth.when, twin.when], [`"$synthesis-route-r${r}.output == 'merge'"`, `"$synthesis-route-r${r}.output == 'merge_fresh'"`]);
    assert.equal(twin.context, 'fresh');
    // The nodes after a twinned one wait on both variants and run when either did; each reads the output of whichever ran.
    assert.deepEqual(graph.get(`save-grills-r${r}`).deps, [`grill-structure-r${r}`, `grill-structure-fresh-r${r}`, `grill-risk-r${r}`, `grill-risk-fresh-r${r}`]);
    assert.equal(graph.get(`save-grills-r${r}`).rule, 'none_failed_min_one_success');
    assert.match(graph.get(`save-grills-r${r}`).body, new RegExp(`a=\\$grill-structure-r${r}\\.output\\n +a_fresh=\\$grill-structure-fresh-r${r}\\.output\\n +a="\\$a\\$a_fresh"\\n`));
    assert.match(graph.get(`save-synthesis-r${r}`).body, new RegExp(`s=\\$synthesize-r${r}\\.output\\n +s_fresh=\\$synthesize-fresh-r${r}\\.output\\n +s="\\$s\\$s_fresh"\\n`));
    assert.deepEqual(graph.get(`save-synthesis-r${r}`).deps, [`synthesis-route-r${r}`, `synthesize-r${r}`, `synthesize-fresh-r${r}`]);
  }
  // Round 1 is untouched: its nodes start fresh and nothing in it is twinned.
  assert.ok(![...graph.keys()].some((id) => /-fresh-r1$/.test(id)));
  assert.equal(graph.get('grill-structure-r1').context, 'fresh');
  assert.equal(graph.get('grill-structure-r1').when, undefined);
  // A resuming node never names a source that may not have run: every other context in the graph is the drafter's, whose own previous round always ran.
  for (const [id, n] of graph) {
    const source = n.context?.match(/^\{ resume: ([\w-]+) \}$/)?.[1];
    if (source && !id.startsWith('draft-')) assert.ok(n.when?.includes('== \'resume\'') || n.when?.includes('== \'merge\''), `${id} resumes ${source} unconditionally`);
  }
  const sessions = checkSessionRules('hornbook-groom.yaml', BUILT);
  assert.deepEqual(['grill-structure-fresh-r2', 'grill-risk-fresh-r3', 'synthesize-fresh-r2'].map((id) => sessions[id]), ['fresh', 'fresh', 'fresh']);
});

// A gate folder with the saved task and the groomed proposal of the fixture, copied per case.
function template() {
  const p = fixtures.tasks(1);
  const raw = fs.readFileSync(taskPath(p.project, 'DH-1'), 'utf8');
  const t = parseTask(raw);
  const proposal = renderTask(t.meta, { ...t.sections, description: 'A groomed description that differs from the original one.', questions: '' });
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'hb-settle-'));
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  const art = path.join(cwd, 'art');
  fs.mkdirSync(art);
  fs.writeFileSync(path.join(art, 'proposal.md'), proposal);
  writeJson(path.join(art, 'task.json'), { ...task(p.project, ['show', 'DH-1', '--json']), size: { budget: 20000 } });
  writeJson(path.join(art, 'provenance.json'), { run: RUN, task: 'Backlog task DH-1' });
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.name', 't'], ['config', 'user.email', 't@t'], ['add', '-A'], ['commit', '-qm', 'base']]) {
    execFileSync('git', a, { cwd, stdio: 'pipe', windowsHide: true });
  }
  return { p, cwd, proposal, raw };
}
let base;
function fresh() {
  base ??= template();
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'hb-settle-case-'));
  fs.cpSync(base.cwd, cwd, { recursive: true });
  return { ...base, cwd, art: path.join(cwd, 'art') };
}

test('the route chooses fresh after a refused round, and for the round after a fresh one; resume after a standard round', () => {
  const refused = fresh();
  fs.mkdirSync(path.join(refused.art, 'refusals'));
  fs.writeFileSync(path.join(refused.art, 'refusals/1.txt'), 'GATE FAILED: a NOTES section without its END marker\n');
  assert.equal(ok(gate(refused.cwd, ['resume-route', 'art', '2'], as('resume-route-r2'))), 'fresh\n');
  assert.deepEqual(readJson(path.join(refused.art, 'rounds/2/route.json')), { round: 2, choice: 'fresh' });
  // Round 2 was saved and ran fresh, so round 3 cannot resume its sessions either.
  assert.equal(ok(gate(refused.cwd, ['resume-route', 'art', '3'], as('resume-route-r3'))), 'fresh\n');

  const normal = fresh();
  // A standard round saved both reviews of its pair route (DH-2189).
  for (const r of ['1', '2']) {
    fs.mkdirSync(path.join(normal.art, 'rounds', r), { recursive: true });
    for (const g of ['grill-structure', 'grill-risk']) writeJson(path.join(normal.art, 'rounds', r, `${g}.json`), { findings: [] });
  }
  assert.equal(ok(gate(normal.cwd, ['resume-route', 'art', '2'], as('resume-route-r2'))), 'resume\n');
  assert.equal(ok(gate(normal.cwd, ['resume-route', 'art', '3'], as('resume-route-r3'))), 'resume\n');
  // A refusal of round 2 sends round 3 fresh even though round 1 ran normally.
  fs.mkdirSync(path.join(normal.art, 'refusals'));
  fs.writeFileSync(path.join(normal.art, 'refusals/2.txt'), 'GATE FAILED: x\n');
  assert.equal(ok(gate(normal.cwd, ['resume-route', 'art', '3'], as('resume-route-r3'))), 'fresh\n');
  // Round 1 has nothing to continue, and only the round's own node may ask.
  assert.match(gate(normal.cwd, ['resume-route', 'art', '1'], as('resume-route-r1')).stderr, /round 1 has no earlier round to continue/);
  assert.match(gate(normal.cwd, ['resume-route', 'art', '2'], as('save-grills-r2')).stderr, /caller: node save-grills-r2 is not resume-route-r2/);

  // The synthesis route carries the choice: a merge after a fresh round runs the fresh twin.
  const merge = fresh();
  fs.mkdirSync(path.join(merge.art, 'refusals'));
  fs.writeFileSync(path.join(merge.art, 'refusals/1.txt'), 'GATE FAILED: x\n');
  ok(gate(merge.cwd, ['proposal', 'art', '2'], as('check-proposal-r2')));
  assert.equal(ok(gate(merge.cwd, ['resume-route', 'art', '2'], as('resume-route-r2'))), 'fresh\n');
  ok(gate(merge.cwd, ['save-grill', 'art', 'grill-structure', '2'], as('save-grills-r2'), JSON.stringify({ findings: [{ id: 'S1', severity: 'blocker', text: 'defect', section: 'scope' }] })));
  ok(gate(merge.cwd, ['save-grill', 'art', 'grill-risk', '2'], as('save-grills-r2'), JSON.stringify({ findings: [] })));
  assert.equal(ok(gate(merge.cwd, ['synthesis-route', 'art', '2'], as('synthesis-route-r2'))), 'merge_fresh\n');
});

// --- questions ---

const QUESTION = { id: 'Q1', severity: 'blocker', kind: 'question', text: 'proposal.md Open Questions: may the groomed task read a database from another repository?', section: 'scope' };
function reviewed(findings = {}, budget) {
  const c = fresh();
  if (budget) writeJson(path.join(c.art, 'task.json'), { ...readJson(path.join(c.art, 'task.json')), size: { budget } });
  ok(gate(c.cwd, ['proposal', 'art', '1'], as('check-proposal-r1')));
  for (const g of ['grill-structure', 'grill-risk']) ok(gate(c.cwd, ['save-grill', 'art', g, '1'], as('save-grills-r1'), JSON.stringify({ findings: findings[g] ?? [] })));
  return c;
}
const settles = (c) => gate(c.cwd, ['settled', 'art']).status;
const synthesize = (c, input = '') => gate(c.cwd, ['save-synthesis', 'art', '1'], as('save-synthesis-r1'), input);

test('a round whose only open findings are questions settles, and a defect or a size breach still keeps it open', () => {
  const asked = reviewed({ 'grill-risk': [QUESTION] });
  // A question is saved as a should finding that keeps its kind, never a blocker, so the reviewer file carries no blocker.
  const saved = readJson(path.join(asked.art, 'rounds/1/grill-risk.json')).findings;
  assert.deepEqual(saved.map(({ id, severity, kind }) => [id, severity, kind]), [['Q1', 'should', 'question']]);
  assert.equal(ok(gate(asked.cwd, ['synthesis-route', 'art', '1'], as('synthesis-route-r1'))), 'quiet\n');
  ok(synthesize(asked));
  assert.equal(settles(asked), 0);
  assert.deepEqual(readJson(path.join(asked.art, 'rounds/1/questions.json')), { round: 1, questions: [{ id: 'Q1', text: QUESTION.text }] });

  // A question the model's synthesis marks, with a blocker severity, is saved as should too.
  const model = reviewed();
  ok(synthesize(model, JSON.stringify({ findings: [{ ...QUESTION }] })));
  assert.equal(readJson(path.join(model.art, 'rounds/1/synthesis.json')).findings[0].severity, 'should');
  assert.equal(settles(model), 0);

  // A blocker without kind: question keeps the round open, in a reviewer file and in the synthesis.
  const defect = { id: 'R1', severity: 'blocker', text: 'a defect', section: 'scope' };
  const inReviewer = reviewed({ 'grill-risk': [QUESTION, defect] });
  ok(synthesize(inReviewer, JSON.stringify({ findings: [{ id: 'M1', severity: 'should', kind: 'question', text: QUESTION.text }] })));
  assert.equal(settles(inReviewer), 1);
  const inSynthesis = reviewed({ 'grill-risk': [QUESTION] });
  ok(synthesize(inSynthesis, JSON.stringify({ findings: [{ id: 'M1', severity: 'blocker', text: 'a defect' }] })));
  assert.equal(settles(inSynthesis), 1);
  // A defect marked kind: defect is a defect.
  const marked = reviewed({ 'grill-risk': [{ ...defect, kind: 'defect' }] });
  ok(synthesize(marked, JSON.stringify({ findings: [{ id: 'M1', severity: 'blocker', kind: 'defect', text: 'a defect' }] })));
  assert.equal(settles(marked), 1);

  // A draft over its size budget keeps the round open even when every finding is a question.
  const over = reviewed({ 'grill-risk': [QUESTION] }, 100);
  assert.equal(ok(gate(over.cwd, ['synthesis-route', 'art', '1'], as('synthesis-route-r1'))), 'merge\n');
  ok(synthesize(over, JSON.stringify({ findings: [{ id: 'M1', severity: 'should', kind: 'question', text: QUESTION.text }] })));
  assert.equal(settles(over), 1);

  // An unknown kind is refused before anything is saved.
  const odd = fresh();
  ok(gate(odd.cwd, ['proposal', 'art', '1'], as('check-proposal-r1')));
  const refused = gate(odd.cwd, ['save-grill', 'art', 'grill-risk', '1'], as('save-grills-r1'), JSON.stringify({ findings: [{ ...QUESTION, kind: 'wish' }] }));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /finding "Q1" has kind "wish"; a kind is defect or question/);
});

test('repeated question findings produce one Open Questions line', () => {
  const proposal = renderTask({ id: 'DH-1', title: 'Test' }, {});
  const saved = withQuestions(proposal, [QUESTION, QUESTION]);
  assert.equal(saved.split(questionLine(QUESTION)).length - 1, 1);
  assert.equal(withQuestions(saved, [QUESTION, QUESTION]), saved);
});

test('hb run --check on a settled run with questions adds one material line per question to the saved task, once, and names them', () => {
  const asked = reviewed({ 'grill-structure': [QUESTION, { id: 'Q2', severity: 'should', kind: 'question', text: 'a second decision\nover two lines' }], 'grill-risk': [] });
  ok(gate(asked.cwd, ['synthesis-route', 'art', '1'], as('synthesis-route-r1')));
  const outputs = { 'save-synthesis-r1': ok(synthesize(asked)) };
  assert.equal(settles(asked), 0);
  const hashBefore = fs.readFileSync(path.join(asked.art, 'proposal.md'));

  // Archon's record of a settled run of one round: the model step and every later node were skipped.
  const loaded = readJson(path.join(asked.art, 'task.json'));
  const states = { provenance: 'completed', load: 'completed', 'baseline-check': 'completed', 'split-state': 'completed', 'draft-r1': 'completed', 'check-proposal-r1': 'completed' };
  outputs['check-proposal-r1'] = '';
  outputs.load = `DH-1 version ${loaded.version.slice(0, 12)} at ledger ${'c'.repeat(12)}`;
  const version = taskVersion(parseTask(fs.readFileSync(path.join(asked.art, 'proposal.md'), 'utf8')));
  const round = readJson(path.join(asked.art, 'rounds/1/round.json'));
  outputs['check-proposal-r1'] = `round 1: proposal version ${version} sha256 ${hash(path.join(asked.art, 'rounds/1/proposal.md'))}`;
  outputs['save-grills-r1'] = ['grill-structure', 'grill-risk'].map((g) => `${g} round 1 sha256 ${hash(path.join(asked.art, `rounds/1/${g}.json`))}`).join('\n');
  Object.assign(states, { 'grill-structure-r1': 'completed', 'grill-risk-r1': 'completed', 'save-grills-r1': 'completed', 'synthesis-route-r1': 'completed', 'synthesize-r1': 'skipped', 'save-synthesis-r1': 'completed', 'refine-cycle-check-r1': 'completed', 'refine-cycle': 'completed', integrity: 'completed', 'final-gate': 'completed' });
  assert.equal(round.version, version);
  const record = { run: RUN, workflow: 'hornbook-groom', status: 'completed', problems: [], provenance: { task: 'DH-1' }, nodes: states, outputs };
  const nodes = Object.entries(states).map(([nodeId, state]) => ({ nodeId, state, outputPreview: outputs[nodeId] ?? null }));
  assert.deepEqual(roundProblems(nodes, asked.art, 'completed'), []);

  const evidenceFile = path.join(asked.art, 'rounds/1/questions.json');
  const evidence = fs.readFileSync(evidenceFile, 'utf8');
  for (const damaged of [null, '{', JSON.stringify({ round: 1, questions: [] }), JSON.stringify({ round: 1, questions: [{ id: 'Q1', text: 'replacement' }] })]) {
    if (damaged === null) fs.unlinkSync(evidenceFile); else fs.writeFileSync(evidenceFile, damaged);
    assert.match(buildBatch(record, { actor: 'claude:coord', artifacts: asked.art, status: {} }).refusal, /question evidence/);
  }
  fs.writeFileSync(evidenceFile, evidence);

  const built = buildBatch(record, { actor: 'claude:coord', artifacts: asked.art, status: {} });
  assert.equal(built.refusal, undefined);
  const lines = [`- [ ] material: ${QUESTION.text} (Q1)`, '- [ ] material: a second decision over two lines (Q2)'];
  assert.deepEqual(built.questions.map(questionLine), lines, 'the summary names each question');
  // proposal.md and its hash stay as the round recorded them; the lines are only in the content the ledger saves.
  assert.ok(fs.readFileSync(path.join(asked.art, 'proposal.md')).equals(hashBefore));
  assert.equal(hash(path.join(asked.art, 'proposal.md')), hash(path.join(asked.art, 'rounds/1/proposal.md')));
  assert.equal(taskVersion(parseTask(built.batch.proposal.content)), version, 'Open Questions are not part of the task version');
  for (const line of lines) assert.ok(built.batch.proposal.content.includes(`${line}\n`), line);

  const record2 = () => task(asked.p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', built.batch), '--json'], { as: 'claude:coord' });
  record2();
  const saved = parseTask(fs.readFileSync(taskPath(asked.p.project, 'DH-1'), 'utf8'));
  assert.deepEqual(saved.sections.questions.split('\n').filter(Boolean), lines);
  assert.equal(taskVersion(saved), version);
  // Checking the run again saves no repeated line, also when the batch is built again.
  const again = buildBatch(record, { actor: 'claude:coord', artifacts: asked.art, status: {} });
  task(asked.p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', again.batch), '--json'], { as: 'claude:coord' });
  assert.deepEqual(parseTask(fs.readFileSync(taskPath(asked.p.project, 'DH-1'), 'utf8')).sections.questions.split('\n').filter(Boolean), lines);
});

test('the recorded proposal carries the card as the run loaded it', () => {
  const c = reviewed();
  const outputs = { 'save-synthesis-r1': ok(synthesize(c)) };
  const loaded = readJson(path.join(c.art, 'task.json'));
  outputs.load = `DH-1 version ${loaded.version.slice(0, 12)} at ledger ${'c'.repeat(12)}`;
  outputs['check-proposal-r1'] = `round 1: proposal version ${readJson(path.join(c.art, 'rounds/1/round.json')).version} sha256 ${hash(path.join(c.art, 'rounds/1/proposal.md'))}`;
  outputs['save-grills-r1'] = ['grill-structure', 'grill-risk'].map((g) => `${g} round 1 sha256 ${hash(path.join(c.art, `rounds/1/${g}.json`))}`).join('\n');
  const nodes = Object.fromEntries(['provenance', 'load', 'draft-r1', 'check-proposal-r1', 'grill-structure-r1', 'grill-risk-r1', 'save-grills-r1', 'synthesis-route-r1', 'save-synthesis-r1', 'refine-cycle', 'integrity', 'final-gate'].map((id) => [id, 'completed']));
  const built = buildBatch({ run: RUN, workflow: 'hornbook-groom', status: 'completed', problems: [], provenance: { task: 'DH-1' }, nodes, outputs }, { actor: 'claude:coord', artifacts: c.art, status: {} });
  assert.equal(built.refusal, undefined);
  assert.equal(built.batch.proposal.content, c.proposal);
  assert.ok(loaded.raw);
  assert.equal(built.batch.proposal.loaded, loaded.raw);
});

test('a run whose round 1 was refused and whose round 2 ran on fresh twins passes the host checks and applies its proposal', () => {
  const c = fresh();
  // Round 1: the draft was refused, so nothing after it ran and no round folder exists; refusals/1.txt is the evidence.
  fs.mkdirSync(path.join(c.art, 'refusals'));
  fs.writeFileSync(path.join(c.art, 'refusals/1.txt'), 'GATE FAILED: a NOTES section without its END marker\n');
  const outputs = { 'check-proposal-r1': 'round 1: proposal refused' };
  const checked = ok(gate(c.cwd, ['proposal', 'art', '2'], as('check-proposal-r2')));
  outputs['check-proposal-r2'] = checked.trim();
  outputs['resume-route-r2'] = ok(gate(c.cwd, ['resume-route', 'art', '2'], as('resume-route-r2'))).trim();
  assert.equal(outputs['resume-route-r2'], 'fresh');
  const saved = ['grill-structure', 'grill-risk'].map((g) => ok(gate(c.cwd, ['save-grill', 'art', g, '2'], as('save-grills-r2'), JSON.stringify({ findings: [{ id: 'N1', severity: 'nit', text: 'a wish' }] }))).trim());
  outputs['save-grills-r2'] = saved.join('\n');
  outputs['synthesis-route-r2'] = ok(gate(c.cwd, ['synthesis-route', 'art', '2'], as('synthesis-route-r2'))).trim();
  outputs['save-synthesis-r2'] = ok(gate(c.cwd, ['save-synthesis', 'art', '2'], as('save-synthesis-r2'))).trim();
  assert.equal(gate(c.cwd, ['settled', 'art']).status, 0, 'round 2 settles');

  // Archon's record: every node of the expanded graph, with the state the route gave it.
  const ran = new Set(['provenance', 'load', 'baseline-check', 'split-state', 'draft-r1', 'draft-r2', 'check-proposal-r2', 'resume-route-r2', 'grill-structure-fresh-r2', 'grill-risk-fresh-r2', 'save-grills-r2', 'synthesis-route-r2', 'save-synthesis-r2', 'refine-cycle-check-r1', 'refine-cycle-check-r2', 'refine-cycle-check-r3', 'refine-cycle', 'integrity', 'final-gate']);
  outputs['refine-cycle-check-r2'] = 'settled';
  const loaded = readJson(path.join(c.art, 'task.json'));
  outputs.load = `DH-1 version ${loaded.version.slice(0, 12)} at ledger ${'c'.repeat(12)}`;
  const sessions = checkSessionRules('hornbook-groom.yaml', BUILT);
  const states = Object.fromEntries([...graph.keys()].map((id) => [id, ran.has(id) ? 'completed' : id === 'check-proposal-r1' ? 'failed' : 'skipped']));
  states['refine-cycle-check-r1'] = 'completed';
  outputs['refine-cycle-check-r1'] = 'open';
  const nodes = Object.entries(states).map(([nodeId, state]) => ({
    nodeId, state, outputPreview: outputs[nodeId] ?? null, sessionIds: [`s-${nodeId}`],
    execution: { binding: { sessionOrigin: sessions[nodeId] === 'fresh' ? 'fresh' : sessions[nodeId] ? 'resumed' : 'unrecorded' } },
  }));
  assert.deepEqual(roundProblems(nodes, c.art, 'completed'), []);
  assert.deepEqual(sessionProblems(nodes, sessions), []);
  // The twin is what ran, so a twin that had resumed a session would be a mismatch.
  const resumed = structuredClone(nodes);
  resumed.find((n) => n.nodeId === 'grill-risk-fresh-r2').execution.binding.sessionOrigin = 'resumed';
  assert.deepEqual(sessionProblems(resumed, sessions), ['session mismatch: grill-risk-fresh-r2 was resumed, expected fresh']);

  const record = { run: RUN, workflow: 'hornbook-groom', status: 'completed', problems: [], provenance: { task: 'DH-1' }, nodes: states, outputs, bindings: { 'grill-structure-fresh-r2': { provider: 'claude', requestedModel: 'opus' } } };
  // An older pinned graph did not emit question evidence; its hash-bound findings contain no questions.
  const legacyRecord = structuredClone(record);
  for (const node of Object.keys(legacyRecord.nodes)) {
    if (node.startsWith('resume-route-') || node.includes('-fresh-r')) delete legacyRecord.nodes[node];
  }
  for (const node of ['grill-structure', 'grill-risk']) legacyRecord.nodes[`${node}-r2`] = 'completed';
  const questionFile = path.join(c.art, 'rounds/2/questions.json');
  const questionEvidence = fs.readFileSync(questionFile);
  fs.unlinkSync(questionFile);
  assert.equal(buildBatch(legacyRecord, { actor: 'claude:coord', artifacts: c.art, status: {} }).refusal, undefined);
  const grillFile = path.join(c.art, 'rounds/2/grill-risk.json');
  const grillBytes = fs.readFileSync(grillFile);
  const grill = JSON.parse(grillBytes);
  grill.findings = null;
  fs.writeFileSync(grillFile, JSON.stringify(grill));
  const malformed = structuredClone(legacyRecord);
  malformed.outputs['save-grills-r2'] = malformed.outputs['save-grills-r2'].replace(/(grill-risk round 2 sha256 )[0-9a-f]{32}/, `$1${hash(grillFile)}`);
  assert.match(buildBatch(malformed, { actor: 'claude:coord', artifacts: c.art, status: {} }).refusal, /question evidence/);
  fs.writeFileSync(grillFile, grillBytes);
  assert.match(buildBatch(record, { actor: 'claude:coord', artifacts: c.art, status: {} }).refusal, /question evidence/);
  fs.writeFileSync(questionFile, questionEvidence);
  const built = buildBatch(record, { actor: 'claude:coord', artifacts: c.art, status: {} });
  assert.equal(built.refusal, undefined);
  assert.equal(built.batch.proposal.content, c.proposal);
  assert.deepEqual(built.batch.receipts.map((r) => `${r.type}:${r.node}`), ['draft:draft-r2', 'grill:grill-structure-r2', 'grill:grill-risk-r2']);
  // The receipt keeps the node's own name; the model comes from the twin that ran.
  assert.equal(built.batch.receipts[1].actor.id, `archon:${RUN}:grill-structure-r2`);
  assert.equal(built.batch.receipts[1].actor.model, 'opus');
  task(c.p.project, ['record-batch', '--file', writeJsonFile(tmp(), 'batch.json', built.batch), '--json'], { as: 'claude:coord' });
  assert.equal(task(c.p.project, ['show', 'DH-1', '--json']).sections.description, 'A groomed description that differs from the original one.');
});

// --- the blocker-only settle rule and the combined grill (DH-1280) ---

test('a round whose reviewers and synthesis hold only should and nit findings settles; one blocker keeps it open', () => {
  const advice = { 'grill-structure': [{ id: 'S1', severity: 'should', text: 'advice', section: 'scope' }], 'grill-risk': [{ id: 'R1', severity: 'nit', text: 'a wish', section: 'plan' }] };
  const merged = JSON.stringify({ findings: [{ id: 'M1', severity: 'should', text: 'advice' }, { id: 'M2', severity: 'nit', text: 'a wish' }] });
  const quiet = reviewed(advice);
  ok(synthesize(quiet, merged));
  assert.equal(settles(quiet), 0);
  const blocked = reviewed({ ...advice, 'grill-risk': [...advice['grill-risk'], { id: 'R2', severity: 'blocker', text: 'a defect', section: 'scope' }] });
  ok(synthesize(blocked, merged));
  assert.notEqual(settles(blocked), 0);
});

// Round n's draft checked and saved, its measured size class set to cls; returns check-proposal's output.
function drafted(c, n, cls) {
  const out = ok(gate(c.cwd, ['proposal', 'art', String(n)], as(`check-proposal-r${n}`)));
  for (const f of ['round/round.json', `rounds/${n}/round.json`]) {
    const round = readJson(path.join(c.art, f));
    writeJson(path.join(c.art, f), { ...round, sizes: [{ ...round.sizes?.[0], class: cls }] });
  }
  return out.trim();
}
const route = (c, n, node = `grill-route-r${n}`) => gate(c.cwd, ['grill-route', 'art', String(n)], as(node));

test('grill-route takes the combined grill for an S draft and the pair for any other, and later rounds keep the first choice', () => {
  const small = fresh();
  drafted(small, 1, 'S');
  assert.equal(ok(route(small, 1)), 'combined\n');
  assert.deepEqual(readJson(path.join(small.art, 'rounds/1/grill-route.json')), { round: 1, route: 'combined' });
  drafted(small, 2, 'M');
  assert.equal(ok(route(small, 2)), 'combined\n');

  const medium = fresh();
  drafted(medium, 1, 'M');
  assert.equal(ok(route(medium, 1)), 'pair\n');
  drafted(medium, 2, 'S');
  assert.equal(ok(route(medium, 2)), 'pair\n');

  // After a refused round 1 there is no earlier choice, so round 2 decides from its own draft.
  const refused = fresh();
  fs.mkdirSync(path.join(refused.art, 'refusals'));
  fs.writeFileSync(path.join(refused.art, 'refusals/1.txt'), 'GATE FAILED: x\n');
  drafted(refused, 2, 'S');
  assert.equal(ok(route(refused, 2)), 'combined\n');
  // Only the round's own node may decide.
  assert.match(route(small, 2, 'save-grills-r2').stderr, /caller: node save-grills-r2 is not grill-route-r2/);
});

test('grill-risk and its fresh twin run only on the pair route, and grill-structure carries the risk review on the combined one', () => {
  for (const r of [1, 2, 3]) assert.deepEqual(graph.get(`grill-route-r${r}`).deps, [`check-proposal-r${r}`]);
  assert.equal(graph.get('grill-risk-r1').when, `"$grill-route-r1.output == 'pair'"`);
  for (const r of [2, 3]) {
    assert.equal(graph.get(`grill-risk-r${r}`).when, `"$grill-route-r${r}.output == 'pair' && $resume-route-r${r}.output == 'resume'"`);
    assert.equal(graph.get(`grill-risk-fresh-r${r}`).when, `"$grill-route-r${r}.output == 'pair' && $resume-route-r${r}.output == 'fresh'"`);
  }
  // A skipped grill-risk must not skip the save: round 1 has no twin, so the save carries the trigger rule itself.
  assert.equal(graph.get('save-grills-r1').rule, 'none_failed_min_one_success');
  for (const r of [1, 2, 3]) {
    const prompt = graph.get(`grill-structure-r${r}`).body;
    assert.ok(prompt.includes(`$ARTIFACTS_DIR/rounds/${r}/grill-route.json`), `grill-structure-r${r} reads its route`);
    for (const rule of ['`combined`', 'implementation_readiness.md', 'codebase_details.md', 'test-budget.json', 'claim-baseline task script', 'a missing statement or check is a should finding']) {
      assert.ok(prompt.includes(rule), `grill-structure-r${r} prompt names ${rule}`);
    }
  }
});

test('a combined round settles and passes the host checks with grill-structure.json alone; a pair round still needs grill-risk.json', () => {
  const c = fresh();
  const outputs = { 'check-proposal-r1': drafted(c, 1, 'S') };
  outputs['grill-route-r1'] = ok(route(c, 1)).trim();
  assert.equal(outputs['grill-route-r1'], 'combined');
  const structure = ok(gate(c.cwd, ['save-grill', 'art', 'grill-structure', '1'], as('save-grills-r1'), JSON.stringify({ findings: [{ id: 'N1', severity: 'nit', text: 'a wish' }] }))).trim();
  // The skipped reviewer's empty output saves nothing; an output from it would be refused.
  const risk = ok(gate(c.cwd, ['save-grill', 'art', 'grill-risk', '1'], as('save-grills-r1'), '')).trim();
  assert.equal(risk, 'grill-risk round 1: skipped on the combined grill route');
  assert.ok(!fs.existsSync(path.join(c.art, 'rounds/1/grill-risk.json')));
  assert.match(gate(c.cwd, ['save-grill', 'art', 'grill-risk', '1'], as('save-grills-r1'), '{"findings":[]}').stderr, /combined grill route, where grill-risk does not run/);
  outputs['save-grills-r1'] = `${structure}\n${risk}`;
  outputs['synthesis-route-r1'] = ok(gate(c.cwd, ['synthesis-route', 'art', '1'], as('synthesis-route-r1'))).trim();
  assert.equal(outputs['synthesis-route-r1'], 'quiet');
  outputs['save-synthesis-r1'] = ok(synthesize(c)).trim();
  assert.equal(settles(c), 0);

  const ran = new Set(['provenance', 'load', 'baseline-check', 'split-state', 'context-pack', 'draft-r1', 'check-proposal-r1', 'grill-route-r1', 'grill-structure-r1', 'save-grills-r1', 'synthesis-route-r1', 'save-synthesis-r1', 'refine-cycle-check-r1', 'refine-cycle-check-r2', 'refine-cycle-check-r3', 'refine-cycle', 'integrity', 'final-gate']);
  const nodes = [...graph.keys()].map((nodeId) => ({ nodeId, state: ran.has(nodeId) ? 'completed' : 'skipped', outputPreview: outputs[nodeId] ?? null }));
  assert.deepEqual(roundProblems(nodes, c.art, 'completed'), []);
  const pair = nodes.map((n) => (n.nodeId === 'grill-route-r1' ? { ...n, outputPreview: 'pair' } : n));
  assert.deepEqual(roundProblems(pair, c.art, 'completed').map((p) => p.problem), ['grill-risk.json is missing from the settled round']);
  // A record from before the route existed has no grill-route node, which is the pair.
  assert.deepEqual(roundProblems(nodes.filter((n) => n.nodeId !== 'grill-route-r1'), c.art, 'completed').map((p) => p.problem), ['grill-risk.json is missing from the settled round']);
});
