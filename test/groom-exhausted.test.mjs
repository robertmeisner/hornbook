import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { TEST_TMP } from './temp-root.mjs';
import path from 'node:path';
import test from 'node:test';
import { groomIdentity } from '../src/verdict-recording.mjs';
import { integrityProblems, limitOutcome, limitVerdict, releasedGroomWorkflow, verifyRun } from '../src/run-verify.mjs';
import { hashFile, readJson, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const FIXTURE = path.join(import.meta.dirname, 'fixtures/groom-6ae7aef1');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');
const RUN = '2f00d1e4-0000-4000-8000-000000000024';
const CYCLE = 'refine-cycle';
const hash32 = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex').slice(0, 32);
const tmp = (p) => fs.mkdtempSync(path.join(TEST_TMP, p));
const node = (nodes, id) => nodes.find((n) => n.nodeId === id);

// --- a failed groom run that used every round ---

const as = (id, run = RUN) => ({ WORKFLOW_ID: run, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: run, path: id }) });
function gate(cwd, args, caller = {}, input = '') {
  const env = { ...process.env };
  delete env.WORKFLOW_ID;
  delete env.ARCHON_NODE_EXECUTION;
  Object.assign(env, caller);
  return spawnSync(process.execPath, [GATE, ...args], { cwd, env, input, encoding: 'utf8', windowsHide: true });
}

// The round nodes from the expanded workflow, including the resume route and fresh twins from round 2, and the grill
// route of a release that has it (DH-1280).
function expectedFor(limit, grillRoute = false) {
  const ids = ['provenance', 'load'];
  for (let n = 1; n <= limit; n++) {
    ids.push(`draft-r${n}`, `check-proposal-r${n}`, ...(n > 1 ? [`resume-route-r${n}`] : []), ...(grillRoute ? [`grill-route-r${n}`] : []), `grill-structure-r${n}`, ...(n > 1 ? [`grill-structure-fresh-r${n}`] : []), `grill-risk-r${n}`, ...(n > 1 ? [`grill-risk-fresh-r${n}`] : []),
      `save-grills-r${n}`, `synthesis-route-r${n}`, `synthesize-r${n}`, ...(n > 1 ? [`synthesize-fresh-r${n}`] : []), `save-synthesis-r${n}`, `${CYCLE}-check-r${n}`);
  }
  ids.push(CYCLE, 'integrity', 'final-gate');
  return ids;
}

// Build each fixture once with the real gate. The rounds never settle, so the cycle and final-gate fail.
const bases = new Map();
function baseRun(limit = 2, combined = false) {
  if (bases.has(`${limit}:${combined}`)) return bases.get(`${limit}:${combined}`);
  const cwd = tmp('hb-exhausted-');
  fs.mkdirSync(path.join(cwd, '.harness/bin/lib'), { recursive: true });
  fs.copyFileSync(path.join(repoRoot, 'components/backlog/lib/format.mjs'), path.join(cwd, '.harness/bin/lib/format.mjs'));
  const art = path.join(cwd, 'art');
  fs.mkdirSync(art);
  for (const f of ['task.json', 'proposal.md']) fs.copyFileSync(path.join(FIXTURE, f), path.join(art, f));
  writeJson(path.join(art, 'task.json'), { ...readJson(path.join(art, 'task.json')), size: { budget: 20000 } });
  writeJson(path.join(art, 'provenance.json'), { run: RUN, task: 'Backlog task DH-33', release: 'test' });
  const task = readJson(path.join(art, 'task.json'));
  const nodes = [
    { nodeId: 'provenance', state: 'completed', outputPreview: null },
    { nodeId: 'load', state: 'completed', outputPreview: `DH-33 version ${task.version.slice(0, 12)} at ledger ${'a'.repeat(12)}` },
  ];
  const add = (nodeId, state, outputPreview = null) => nodes.push({ nodeId, state, outputPreview });
  for (let n = 1; n <= limit; n++) {
    const proposal = gate(cwd, ['proposal', 'art', String(n)], as(`check-proposal-r${n}`));
    assert.equal(proposal.status, 0, proposal.stderr);
    add(`draft-r${n}`, 'completed');
    add(`check-proposal-r${n}`, 'completed', proposal.stdout.trim());
    // Round 2 resumes its reviewers and synthesis, so the route skips their fresh twins.
    if (n > 1) { add(`resume-route-r${n}`, 'completed', 'resume'); for (const t of ['grill-structure', 'grill-risk', 'synthesize']) add(`${t}-fresh-r${n}`, 'skipped'); }
    // A combined run's round 1 draft is size class S, so grill-route runs grill-structure alone in every round.
    if (combined) {
      const file = path.join(art, 'round/round.json');
      if (n === 1) writeJson(file, { ...readJson(file), sizes: [{ ...readJson(file).sizes?.[0], class: 'S' }] });
      const route = gate(cwd, ['grill-route', 'art', String(n)], as(`grill-route-r${n}`));
      assert.equal(route.stdout, 'combined\n', route.stderr);
      add(`grill-route-r${n}`, 'completed', 'combined');
    }
    const saved = [];
    for (const g of ['grill-structure', 'grill-risk']) {
      const skip = combined && g === 'grill-risk';
      const r = gate(cwd, ['save-grill', 'art', g, String(n)], as(`save-grills-r${n}`), skip ? '' : JSON.stringify({ findings: [] }));
      assert.equal(r.status, 0, r.stderr);
      saved.push(r.stdout.trim());
      add(`${g}-r${n}`, skip ? 'skipped' : 'completed');
    }
    add(`save-grills-r${n}`, 'completed', saved.join('\n'));
    add(`synthesis-route-r${n}`, 'completed', 'merge');
    add(`synthesize-r${n}`, 'completed');
    const synth = gate(cwd, ['save-synthesis', 'art', String(n)], as(`save-synthesis-r${n}`), JSON.stringify({ findings: [{ id: 'S1', severity: 'should', text: 'still open' }] }));
    assert.equal(synth.status, 0, synth.stderr);
    add(`save-synthesis-r${n}`, 'completed', synth.stdout.trim());
    add(`${CYCLE}-check-r${n}`, 'completed', 'open');
  }
  add(CYCLE, 'failed', `${CYCLE} reached its limit of ${limit} rounds without settling`);
  add('integrity', 'completed');
  add('final-gate', 'failed');
  const run = { art, nodes, limit };
  bases.set(`${limit}:${combined}`, run);
  return run;
}

// A copy a case may damage: its own artifact tree and a deep copy of the node record.
function copyOf(rounds, combined) {
  const { art, nodes, limit } = baseRun(rounds, combined);
  const dir = tmp('hb-exhausted-case-');
  fs.cpSync(art, path.join(dir, 'art'), { recursive: true });
  return { art: path.join(dir, 'art'), nodes: structuredClone(nodes), limit };
}

const outcomeOf = (run, patch = {}) => limitOutcome(run.nodes, run.art, {
  run: RUN, status: 'failed', cycle: CYCLE, limit: run.limit, expected: expectedFor(run.limit), ...patch,
});

function refuseRound(run, n) {
  const refusal = 'GATE FAILED: proposal.md refused: text outside any section';
  writeFile(path.join(run.art, 'refusals', `${n}.txt`), `${refusal}\n`);
  fs.rmSync(path.join(run.art, 'rounds', String(n)), { recursive: true });
  Object.assign(node(run.nodes, `check-proposal-r${n}`), {
    state: 'failed', outputPreview: null, error: `Bash node 'check-proposal-r${n}' failed [exit 1]: ${refusal}`,
  });
  for (const step of run.nodes) {
    if (!step.nodeId.endsWith(`-r${n}`) || [`draft-r${n}`, `check-proposal-r${n}`, `${CYCLE}-check-r${n}`].includes(step.nodeId)) continue;
    Object.assign(step, { state: 'skipped', outputPreview: null });
  }
  // After a refusal the remaining reviewers and synthesis use their fresh twins.
  for (let next = n + 1; next <= run.limit; next++) {
    node(run.nodes, `resume-route-r${next}`).outputPreview = 'fresh';
    for (const step of ['grill-structure', 'grill-risk', 'synthesize']) {
      node(run.nodes, `${step}-r${next}`).state = 'skipped';
      node(run.nodes, `${step}-fresh-r${next}`).state = 'completed';
    }
  }
  if (n === run.limit) {
    for (const file of ['proposal.md', 'synthesis.json']) {
      fs.copyFileSync(path.join(run.art, 'rounds', String(n - 1), file), path.join(run.art, file));
    }
  }
}

test('a limit run keeps its final proposal after an earlier format refusal', () => {
  const run = copyOf(3);
  refuseRound(run, 1);
  const outcome = outcomeOf(run);
  assert.deepEqual(outcome, { limit: 3, problems: [] }, outcome.problems.join('\n'));
  assert.deepEqual(limitVerdict(['gate final-gate is failed'], outcome), { limit: 3 });

  node(run.nodes, 'save-grills-r1').state = 'failed';
  assert.ok(outcomeOf(run).problems.includes('limit outcome: save-grills-r1 is failed, expected skipped'));
  node(run.nodes, 'save-grills-r1').state = 'skipped';
  writeFile(path.join(run.art, 'refusals/1.txt'), 'no format refusal\n');
  assert.ok(outcomeOf(run).problems.includes('limit outcome: round 1 is missing'));
});

test('a limit run with its last round refused keeps no proposal', () => {
  const run = copyOf(3);
  refuseRound(run, 3);
  const outcome = outcomeOf(run);
  assert.ok(outcome.problems.includes('limit outcome: round 3 is missing'));
  assert.deepEqual(limitVerdict(['gate final-gate is failed'], outcome), { problems: outcome.problems });
});

// Rewrite a rounding synthesis the way the gate does: both copies are the same bytes.
function setSynthesis(run, n, data) {
  const file = path.join(run.art, 'rounds', String(n), 'synthesis.json');
  const full = { ...readJson(file), ...data };
  writeJson(file, full);
  writeJson(path.join(run.art, 'synthesis.json'), full);
  return full;
}
const setSynthesisHash = (run, n) => {
  node(run.nodes, `save-synthesis-r${n}`).outputPreview =
    `round ${n}: 1 material finding(s)\nsave-synthesis round ${n} sha256 ${hash32(path.join(run.art, 'rounds', String(n), 'synthesis.json'))}`;
};

test('a run that used every round and kept every round\'s evidence reports the limit, not a problem', () => {
  const run = copyOf();
  assert.deepEqual(outcomeOf(run), { limit: 2, problems: [] });
  // A cycle that did not stop at its limit is not a limit run at all, so nothing here applies.
  const settled = copyOf();
  Object.assign(node(settled.nodes, CYCLE), { state: 'completed', outputPreview: `${CYCLE} settled` });
  assert.equal(outcomeOf(settled), null);
  const stillRunning = copyOf();
  Object.assign(node(stillRunning.nodes, CYCLE), { state: 'running' });
  assert.equal(outcomeOf(stillRunning), null);
  // Archon 0.14 records a failed exec node with an error and no output preview; the limit is read from that error.
  const archon14 = copyOf();
  for (const [id, line] of [[CYCLE, `${CYCLE} reached its limit of 2 rounds without settling`], ['final-gate', 'no diagnostic output']]) {
    const n = node(archon14.nodes, id);
    delete n.outputPreview;
    n.error = `Bash node '${id}' failed [exit 1]: ${line}`;
  }
  assert.deepEqual(outcomeOf(archon14), { limit: 2, problems: [] });
  // A cycle that failed for another reason is still not a limit run.
  const otherFailure = copyOf();
  const failed = node(otherFailure.nodes, CYCLE);
  delete failed.outputPreview;
  failed.error = `Bash node '${CYCLE}' failed [exit 1]: something else`;
  assert.equal(outcomeOf(otherFailure), null);
});

test('a limit run on the combined grill route accounts for every round with grill-structure alone', () => {
  const run = copyOf(2, true);
  const expected = expectedFor(2, true);
  assert.deepEqual(outcomeOf(run, { expected }), { limit: 2, problems: [] });
  // The same record with grill-route printing the pair misses the risk reviewer in every round.
  for (const n of [1, 2]) node(run.nodes, `grill-route-r${n}`).outputPreview = 'pair';
  const { problems } = outcomeOf(run, { expected });
  for (const want of ['grill-risk-r1 is skipped, expected completed', 'grill-risk.json is not the file save-grills-r1 saved']) assert.ok(problems.includes(`limit outcome: ${want}`), want);
});

test('every gap between the run\'s record and its round files names the gap and refuses the proposal', () => {
  const cases = [
    ['cancelled', (r) => ({ status: 'cancelled' }), 'the run is cancelled, not failed'],
    ['paused', (r) => ({ status: 'paused' }), 'the run is paused, not failed'],
    ['extra node', (r) => { r.nodes.push({ nodeId: 'stray', state: 'completed' }); }, 'unexpected node stray'],
    ['missing node', (r) => { r.nodes = r.nodes.filter((n) => n.nodeId !== 'draft-r1'); }, 'node draft-r1 is missing'],
    ['failed node', (r) => { node(r.nodes, 'synthesize-r2').state = 'failed'; }, 'synthesize-r2 is failed, expected completed'],
    ['skipped node', (r) => { node(r.nodes, 'draft-r2').state = 'skipped'; }, 'draft-r2 is skipped, expected completed'],
    ['node and its fresh twin both skipped', (r) => { node(r.nodes, 'grill-risk-r2').state = 'skipped'; }, 'grill-risk-r2 is skipped, expected completed'],
    ['round folder beyond the limit', (r) => { fs.cpSync(path.join(r.art, 'rounds/2'), path.join(r.art, 'rounds/3'), { recursive: true }); }, 'rounds/3 is beyond the limit of 2'],
    ['folder that is not a round', (r) => { fs.mkdirSync(path.join(r.art, 'rounds/x')); }, 'folder rounds/x is not a round number'],
    ['missing round folder', (r) => { fs.rmSync(path.join(r.art, 'rounds/1'), { recursive: true }); }, 'round 1 is missing'],
    ['missing round.json', (r) => { fs.rmSync(path.join(r.art, 'rounds/2/round.json')); }, 'round 2 has no readable round.json'],
    ['round number', (r) => { const f = path.join(r.art, 'rounds/1/round.json'); writeJson(f, { ...readJson(f), n: 2 }); }, "round 1's round.json says round 2"],
    ['round version', (r) => {
      const f = path.join(r.art, 'rounds/1/round.json');
      const round = readJson(f);
      writeJson(f, { ...round, version: `${round.version.slice(0, 12)}${round.version[12] === '0' ? '1' : '0'}${round.version.slice(13)}` });
    }, "round 1's round.json version"],
    ['grill round', (r) => {
      const f = path.join(r.art, 'rounds/1/grill-structure.json');
      writeJson(f, { ...readJson(f), round: 2 });
    }, 'grill-structure.json is not round 1 at version'],
    ['grill hash', (r) => { fs.appendFileSync(path.join(r.art, 'rounds/1/grill-risk.json'), '\n'); }, 'grill-risk.json is not the file save-grills-r1 saved'],
    ['missing proposal', (r) => { fs.rmSync(path.join(r.art, 'rounds/1/proposal.md')); }, "round 1's proposal.md is not a task file"],
    ['synthesis round', (r) => { setSynthesis(r, 2, { round: 1 }); }, "round 2's synthesis.json says round 1"],
    ['synthesis version', (r) => { setSynthesis(r, 2, { version: 'f'.repeat(64) }); }, "round 2's synthesis.json is version"],
    ['synthesis findings list', (r) => { setSynthesis(r, 2, { findings: {} }); }, "round 2's synthesis.json has no findings list"],
    ['synthesis hash with the same count', (r) => { setSynthesis(r, 2, { findings: [{ id: 'S1', severity: 'should', text: 'changed' }] }); }, 'does not match the hash save-synthesis-r2 printed'],
    ['no save-synthesis hash', (r) => { node(r.nodes, 'save-synthesis-r2').outputPreview = 'round 2: 1 material finding(s)'; }, 'save-synthesis-r2 did not print the hash'],
    ['no material finding', (r) => { setSynthesis(r, 2, { findings: [{ id: 'N1', severity: 'nit', text: 'not material' }] }); setSynthesisHash(r, 2); }, "round 2's synthesis has no blocker or should finding"],
    ['final cycle check settled', (r) => { node(r.nodes, `${CYCLE}-check-r2`).outputPreview = 'settled'; }, `${CYCLE}-check-r2 printed "settled", not "open"`],
    ['top-level proposal differs', (r) => { fs.appendFileSync(path.join(r.art, 'proposal.md'), '\nchanged\n'); }, "the top-level proposal.md is not round 2's copy"],
    ['top-level synthesis differs', (r) => {
      writeJson(path.join(r.art, 'synthesis.json'), { ...readJson(path.join(r.art, 'synthesis.json')), findings: [] });
    }, "the top-level synthesis.json is not round 2's copy"],
    ['provenance names another run', (r) => {
      writeJson(path.join(r.art, 'provenance.json'), { run: 'other-run', task: 'Backlog task DH-33' });
    }, 'provenance.json does not name this run'],
    ['provenance missing', (r) => { fs.rmSync(path.join(r.art, 'provenance.json')); }, 'provenance.json does not name this run'],
  ];
  for (const [name, mutate, want] of cases) {
    const run = copyOf();
    const patch = mutate(run) ?? {};
    const outcome = outcomeOf(run, patch);
    assert.ok(outcome && outcome.problems.length, name);
    assert.ok(outcome.problems.some((p) => p.startsWith('limit outcome: ')), name);
    assert.ok(outcome.problems.some((p) => p.includes(want)), `${name}: want ${want}\n${outcome.problems.join('\n')}`);
  }
  // The release copy names a different limit than the run's own message: both facts are reported.
  const run = copyOf();
  const outcome = outcomeOf(run, { limit: 3, expected: expectedFor(3) });
  assert.ok(outcome.problems.includes('limit outcome: the cycle names a limit of 2, but the release copy names 3'), outcome.problems.join('\n'));
  assert.ok(outcome.problems.includes('limit outcome: round 3 is missing'), outcome.problems.join('\n'));
});

test('only a clean limit outcome keeps the proposal; every other recorded problem stays a plain failure', () => {
  const clean = { limit: 2, problems: [] };
  assert.deepEqual(limitVerdict(['gate final-gate is failed'], clean), { limit: 2 });
  assert.deepEqual(limitVerdict(['gate final-gate is failed'], clean, ['limit outcome: an uncommitted file']), { problems: ['limit outcome: an uncommitted file'] });
  assert.deepEqual(limitVerdict(['gate final-gate is failed'], { limit: 2, problems: ['limit outcome: round 2 is missing'] }), { problems: ['limit outcome: round 2 is missing'] });
  // Another recorded problem leaves the run a plain failure: limitVerdict adds nothing, and the run's own problem names it.
  for (const problem of ['spend limit: run limit $31 of $30 reached', 'session mismatch: draft-r1 was unrecorded, expected fresh',
    'release test named in provenance.json does not match its content hash; not verified against another release',
    'round mismatch: round 1: proposal.md does not match the hash check-proposal-r1 printed', 'reused skill .claude/skills/hb-guide changed']) {
    assert.deepEqual(limitVerdict([problem, 'gate final-gate is failed'], clean), { problems: [] }, problem);
    assert.deepEqual(limitVerdict(['gate final-gate is failed', problem], clean), { problems: [] }, problem);
  }
  assert.equal(limitVerdict(['gate final-gate is failed'], null), null);
});

// --- host integrity checks in the run's worktree ---

function gitRepo() {
  const dir = tmp('hb-uncommitted-');
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
    { cwd: dir, encoding: 'utf8', windowsHide: true });
  const sh = (...args) => { const r = git(...args); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  writeFile(path.join(dir, 'backlog/DH-33/task.md'), 'text\n');
  sh('init', '-q', '-b', 'main');
  sh('add', '-A');
  sh('commit', '-qm', 'base');
  return { dir, sh, base: sh('rev-parse', 'HEAD') };
}

test('the host takes the untouched baseline from Archon\'s record, never from provenance, and re-checks the worktree', () => {
  {
    const { dir, base } = gitRepo();
    assert.deepEqual(integrityProblems({ baseline: base }, { checkout_baseline: { commit: base }, working_path: dir }), []);
    assert.deepEqual(integrityProblems({}, { checkout_baseline: { commit: base }, working_path: dir }), []);
  }
  {
    const { dir, base } = gitRepo();
    assert.deepEqual(integrityProblems({}, { working_path: dir }), ['limit outcome: Archon recorded no checkout baseline for this run']);
    assert.deepEqual(integrityProblems({ baseline: 'f'.repeat(40) }, { checkout_baseline: { commit: base }, working_path: dir }),
      [`limit outcome: provenance.json names baseline ffffffffffff, but Archon recorded ${base.slice(0, 12)}`]);
  }
  {
    const { dir, base } = gitRepo();
    const gone = path.join(dir, 'gone');
    assert.deepEqual(integrityProblems({}, { checkout_baseline: { commit: base }, working_path: gone }),
      [`limit outcome: worktree ${gone} is gone; backlog/ and uncommitted files are not verified`]);
  }
  {
    const { dir, base, sh } = gitRepo();
    writeFile(path.join(dir, 'backlog/DH-33/task.md'), 'changed\n');
    sh('commit', '-qam', 'move the backlog');
    assert.deepEqual(integrityProblems({}, { checkout_baseline: { commit: base }, working_path: dir }),
      [`limit outcome: backlog/ changed since the run's baseline ${base.slice(0, 12)}`]);
  }
  {
    const { dir, base } = gitRepo();
    writeFile(path.join(dir, 'scratch.txt'), 'x\n');
    assert.deepEqual(integrityProblems({}, { checkout_baseline: { commit: base }, working_path: dir }),
      ['limit outcome: the run\'s worktree has uncommitted files: ?? scratch.txt']);
    for (let i = 1; i <= 6; i++) writeFile(path.join(dir, `scratch-${i}.txt`), 'x\n');
    const many = integrityProblems({}, { checkout_baseline: { commit: base }, working_path: dir })[0];
    assert.match(many, /and 2 more$/);
  }
  {
    const { dir, base } = gitRepo();
    const problems = integrityProblems({}, { checkout_baseline: { commit: '9'.repeat(40) }, working_path: dir });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^limit outcome: cannot compare backlog\/ with the run's baseline 999999999999: /);
    assert.equal(integrityProblems({}, { checkout_baseline: { commit: base }, working_path: dir }).length, 0);
  }
});

// --- the release copy and the task's identity ---

function releaseYaml(limit) {
  const lines = ['name: hornbook-groom', 'nodes:'];
  for (const id of expectedFor(limit)) {
    lines.push(`  - id: ${id}`);
    if (id === CYCLE) lines.push('    bash: |', `      if true; then echo "${CYCLE} reached its limit of ${limit} rounds without settling"; exit 1; fi`);
  }
  return `${lines.join('\n')}\n`;
}

test('the release copy names the cycle, its limit and every node the run should hold', () => {
  const root = tmp('hb-release-');
  const write = (text, id) => {
    writeFile(path.join(root, '.harness/releases', id, 'archon/hornbook/hornbook-groom/hornbook-groom.yaml'), text);
    return id;
  };
  const id = write(releaseYaml(3), 'rel');
  assert.deepEqual(releasedGroomWorkflow(root, id), { cycle: CYCLE, limit: 3, nodes: expectedFor(3) });
  assert.equal(releasedGroomWorkflow(root, 'missing'), null);
  assert.equal(releasedGroomWorkflow(root, write('name: x\nnodes:\n  - id: a\n', 'no-limit')), null);
});

test('a groomed proposal applies only when the message, load line, provenance, task.json and proposal name one task', () => {
  const run = copyOf();
  const task = readJson(path.join(run.art, 'task.json'));
  const record = { outputs: { load: `DH-33 version ${task.version.slice(0, 12)} at ledger ${'b'.repeat(12)}` } };
  assert.equal(groomIdentity(record, run.art, 'DH-33'), null);
  assert.match(groomIdentity(record, run.art, ''), /cannot apply the groomed proposal: the message names no task/);
  assert.match(groomIdentity({ outputs: {} }, run.art, 'DH-33'), /the load node printed no task line/);

  const refusal = (mutate, want) => {
    const r = copyOf();
    mutate(r.art);
    const text = groomIdentity(record, r.art, 'DH-33');
    assert.ok(text, want);
    assert.ok(text.includes(want), `${want}\n${text}`);
  };
  refusal((art) => writeJson(path.join(art, 'provenance.json'), { task: 'Backlog task DH-34', run: RUN }), 'provenance.json names DH-34');
  refusal((art) => writeJson(path.join(art, 'task.json'), { ...readJson(path.join(art, 'task.json')), id: 'DH-34' }), 'task.json names DH-34');
  refusal((art) => {
    const f = path.join(art, 'proposal.md');
    fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^id: DH-33$/m, 'id: DH-34'));
  }, 'proposal.md names DH-34');
  refusal((art) => {
    const f = path.join(art, 'task.json');
    writeJson(f, { ...readJson(f), version: 'c'.repeat(64) });
  }, `task.json's version ${'c'.repeat(64)} does not begin with the load line's ${task.version.slice(0, 12)}`);
  refusal((art) => fs.rmSync(path.join(art, 'provenance.json')), 'provenance.json is missing or unreadable');
  refusal((art) => fs.rmSync(path.join(art, 'task.json')), 'task.json is missing or unreadable');
  refusal((art) => fs.rmSync(path.join(art, 'proposal.md')), 'proposal.md is missing or is not a task file');

  // Two tasks sharing a version: the version alone cannot tell them apart, so every record's id must agree.
  const other = copyOf();
  writeJson(path.join(other.art, 'task.json'), { ...task, id: 'DH-34' });
  writeJson(path.join(other.art, 'provenance.json'), { task: 'Backlog task DH-34', run: RUN });
  const f = path.join(other.art, 'proposal.md');
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/^id: DH-33$/m, 'id: DH-34'));
  assert.match(groomIdentity(record, other.art, 'DH-33'), /provenance.json names DH-34, task.json names DH-34, proposal.md names DH-34/);
  const otherRecord = { outputs: { load: `DH-34 version ${task.version.slice(0, 12)} at ledger ${'b'.repeat(12)}` } };
  assert.equal(groomIdentity(otherRecord, other.art, 'DH-34'), null);
});

// --- verifyRun ---

test('verifyRun records a limit reached only when the host\'s own checks pass, and refuses the proposal otherwise', () => {
  const root = tmp('hb-exhausted-verify-');
  const previous = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS };
  process.env.HB_HOME = path.join(root, 'home');
  try {
    const p = path.join(root, 'p');
    const run = baseRun();
    const yamlRel = 'archon/hornbook/hornbook-groom/hornbook-groom.yaml';
    const relDir = path.join(p, '.harness/releases/test');
    const yamlText = releaseYaml(run.limit);
    writeFile(path.join(relDir, yamlRel), yamlText);
    const release = { id: 'test', gates: { 'hornbook-groom': ['provenance', 'integrity', 'final-gate'] }, skills: {},
      tools: { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } } };
    const active = (extra = {}) => writeJson(path.join(relDir, 'release.json'),
      { ...release, ...extra, content: treeHash(relDir, walk(relDir).filter((x) => x !== 'release.json')) });
    active();
    writeJson(path.join(p, '.harness/active.json'), { release: 'test' });
    // The baseline commit the run started on: the ledger activation recorded names the release's harness file.
    writeFile(path.join(p, '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml'), yamlText);
    writeFile(path.join(p, 'backlog/DH-33/task.md'), 'text\n');
    writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', preexisting: {}, reused: {},
      files: { '.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml': hashFile(path.join(relDir, yamlRel)) } });
    const sh = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: p, encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    sh('init', '-q', '-b', 'main');
    sh('add', '-A');
    sh('commit', '-qm', 'baseline');
    const baseline = sh('rev-parse', 'HEAD');
    const wt = path.join(root, 'wt');
    sh('worktree', 'add', '-q', wt, baseline);
    // A fake Archon: the linked node binary prints the run detail and exits before running anything.
    const tool = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
    fs.mkdirSync(path.dirname(tool), { recursive: true });
    placeStandIn(tool);
    const detailFile = path.join(root, 'detail.json');
    const shim = path.join(root, 'archon-fixture.cjs');
    writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
    const runWith = (runId, { provenance = {}, detail = {}, nodes = run.nodes } = {}) => {
      const art = path.join(root, 'artifacts/runs', runId);
      fs.cpSync(run.art, art, { recursive: true });
      const base = readJson(path.join(art, 'provenance.json'));
      writeJson(path.join(art, 'provenance.json'), { ...base, run: runId, ...provenance });
      writeJson(detailFile, { status: 'failed', working_path: wt, transcript_path: path.join(root, 'logs', `${runId}.jsonl`),
        nodes: structuredClone(nodes), checkout_baseline: { commit: baseline }, ...detail });
      return verifyRun(p, runId, 'hornbook-groom');
    };
    const count = (problems, want) => problems.some((x) => x.includes(want));

    const kept = runWith('clean-limit');
    assert.equal(kept.outcome, 'limit-reached');
    assert.equal(kept.limit, run.limit);
    assert.equal(kept.verdict, 'blocked', 'the run stays failed at its limit');
    assert.deepEqual(kept.problems, ['gate final-gate is failed']);

    // Provenance that names another baseline is refused, and both commits are named.
    const named = runWith('wrong-baseline', { provenance: { baseline: 'f'.repeat(40) } });
    assert.equal(named.outcome, undefined);
    assert.ok(count(named.problems, `limit outcome: provenance.json names baseline ffffffffffff, but Archon recorded ${baseline.slice(0, 12)}`), named.problems.join('\n'));
    assert.equal(named.verdict, 'blocked');

    // An uncommitted file in the run's worktree stops the proposal even though Archon's record looks complete.
    writeFile(path.join(wt, 'scratch.txt'), 'x\n');
    const dirty = runWith('dirty-worktree');
    assert.equal(dirty.outcome, undefined);
    assert.ok(count(dirty.problems, 'the run\'s worktree has uncommitted files: ?? scratch.txt'), dirty.problems.join('\n'));
    fs.rmSync(path.join(wt, 'scratch.txt'));

    // Another recorded problem leaves the run a plain failure that names it; the proposal is not kept.
    active({ sessions: { 'hornbook-groom': { 'draft-r1': 'fresh' } } });
    const session = runWith('session-problem');
    assert.equal(session.outcome, undefined);
    assert.ok(session.problems.includes('session mismatch: draft-r1 was unrecorded, expected fresh'), session.problems.join('\n'));
    active();

    // A moved backlog in the worktree is caught by the host, not by the run's own nodes.
    writeFile(path.join(wt, 'backlog/DH-33/task.md'), 'changed\n');
    const movedGit = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd: wt, encoding: 'utf8', windowsHide: true });
    assert.equal(movedGit('commit', '-qam', 'move the backlog').status, 0);
    const moved = runWith('moved-backlog');
    assert.equal(moved.outcome, undefined);
    assert.ok(count(moved.problems, `limit outcome: backlog/ changed since the run's baseline ${baseline.slice(0, 12)}`), moved.problems.join('\n'));

    // A release that no longer matches its content hash is not trusted, so no limit outcome is recorded at all.
    fs.appendFileSync(path.join(relDir, yamlRel), '\n# changed\n');
    const untrusted = runWith('untrusted-release');
    assert.equal(untrusted.outcome, undefined);
    assert.ok(count(untrusted.problems, 'release test named in provenance.json does not match its content hash'), untrusted.problems.join('\n'));
  } finally {
    for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});
