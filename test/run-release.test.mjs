import { GROOM_SURFACE_PROOF_COMMAND, GROOM_SURFACE_PROOF_BOOTSTRAP, GROOM_SURFACE_PROOF_LEGACY_COMMANDS, GROOM_SURFACE_PROOF_PREVIOUS_COMMAND, GROOM_SURFACE_PROOF_RECENT_COMMAND } from '../src/groom-proof-command.mjs';
import { builderIdentity, builderRoot } from '../src/identity.mjs';
import { hostPath, importHost } from '../src/host.mjs';
// A run is checked against the release it started on (its provenance.json), not the active one.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { OLD_WORKFLOW_LAYOUT, WORKFLOW_LAYOUT, WORKFLOW_RENAMES, workflowFile, workflowLayout } from '../src/names.mjs';
import { checksKey, verifyRun } from '../src/run-verify.mjs';
import { activate, install, releasePath } from '../src/project.mjs';
import { hashFile, readJson, storeDir, treeHash, walk, writeFile, writeJson } from '../src/util.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const A = 'rel-a-1.0.0';
const B = 'rel-b-1.0.0';
const tool = { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };
const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const optionsA = { gates: ['done'], rule: 'rule a\n', checks: 'npm test', model: { provider: 'claude', model: 'opus' } };
const OTHER_COMMAND = `echo "groom surface proof ${'0'.repeat(64)}"`;
let base;
let baseline;
let previous; // a baseline whose active release ends its groom final gate with the previous proof command (same content as A otherwise)
let recent;
let cutoverBaseline;
let other; // the same with a command the recorder does not trust
let n = 0;

function makeRelease(id, { gates, rule, checks, model, groomCommand = GROOM_SURFACE_PROOF_COMMAND }) {
  const dir = path.join(TEST_TMP, 'src', id);
  const layout = GROOM_SURFACE_PROOF_LEGACY_COMMANDS.includes(groomCommand)
    ? OLD_WORKFLOW_LAYOUT : WORKFLOW_LAYOUT;
  const groom = layout === OLD_WORKFLOW_LAYOUT ? Object.keys(WORKFLOW_RENAMES).find((name) => WORKFLOW_RENAMES[name] === 'hornbook-groom') : 'hornbook-groom';
  const files = {
    'claude/hb-x/SKILL.md': 'hb-x\n',
    [`${layout.release}/flow.yaml`]: 'flow\n',
    [`${layout.release}/${groom}/${groom}.yaml`]: `  - id: final-gate\n    bash: |\n      ${groomCommand}\n`,
    [`${layout.release}/.shared/checks.json`]: JSON.stringify({ commands: [checks] }),
    'bin/task.mjs': 'task\n',
    'rules/r/rule.md': rule,
    'skills/shared/SKILL.md': 'shared skill\n',
    'skills/copied/SKILL.md': 'copied skill\n',
  };
  for (const [f, text] of Object.entries(files)) writeFile(path.join(dir, f), text);
  const skill = { surfaces: ['agents'], reuse: true };
  writeJson(path.join(dir, 'release.json'), {
    id, builder: builderIdentity(), content: treeHash(dir), agents: ['claude'], tools: { archon: tool }, skills: { shared: skill, copied: skill },
    gates: { gated: gates, 'hornbook-conflict': gates, [groom]: ['done', 'final-gate'] }, archon: { models: { gated: { done: model } } },
  });
  return dir;
}

// The user's own skills: shared matches the release (reused), copied does not (copied into the project).
function userSkills(copied = 'my copied\n') {
  const root = path.join(process.env.HB_HOME, '.agents/skills');
  fs.rmSync(root, { recursive: true, force: true });
  writeFile(path.join(root, 'shared/SKILL.md'), 'shared skill\n');
  writeFile(path.join(root, 'copied/SKILL.md'), copied);
}

before(() => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  importHost(builderRoot, builderIdentity());
  const srcA = makeRelease(A, optionsA);
  const srcB = makeRelease(B, { gates: ['done', 'other'], rule: 'rule b\n', checks: 'npm run all', model: { provider: 'codex', model: 'x' } });
  userSkills();
  base = path.join(TEST_TMP, 'base');
  fs.mkdirSync(base, { recursive: true });
  sh(base, 'init', '-q', '-b', 'main');
  writeFile(path.join(base, '.harness/bin/task.mjs'), 'task\n');
  install(base, srcA, { activateNow: false });
  install(base, srcB, { activateNow: false });
  activate(base, A);
  sh(base, 'add', '-A');
  sh(base, 'commit', '-qm', 'activate A');
  baseline = sh(base, 'rev-parse', 'HEAD');
  activate(base, B);
  // Each variant is a copy of base with a release of its own installed, activated and committed as its baseline: the
  // recorder reaches its command check only when the run's baseline ledger holds the release the run started on.
  const variant = (id, groomCommand) => {
    const dir = path.join(TEST_TMP, `base-${id}`);
    fs.cpSync(base, dir, { recursive: true });
    install(dir, makeRelease(id, { ...optionsA, groomCommand }), { activateNow: false });
    activate(dir, id);
    sh(dir, 'add', '-A');
    sh(dir, 'commit', '-qm', `activate ${id}`);
    const commit = sh(dir, 'rev-parse', 'HEAD');
    activate(dir, B);
    return { base: dir, baseline: commit, release: id };
  };
  previous = variant('rel-previous-1.0.0', GROOM_SURFACE_PROOF_PREVIOUS_COMMAND);
  recent = variant('rel-recent-1.0.0', GROOM_SURFACE_PROOF_RECENT_COMMAND);
  cutoverBaseline = variant('rel-last-old-layout-1.0.0', GROOM_SURFACE_PROOF_LEGACY_COMMANDS[0]);
  other = variant('rel-other-1.0.0', OTHER_COMMAND);
  // The stand-in Archon comes after the fixture's activations: it answers no run list, and an activation beside an
  // installed Archon asks it for the runs in progress (DH-663).
  const bin = path.join(storeDir(), 'tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
});

// A copy of the base project (A committed as the baseline, B active), a run worktree at the baseline and a fake Archon.
// `on` is a variant (see before) whose release is the committed baseline instead of A.
function world({ on = { base, baseline, release: A }, provenance = { release: on.release } } = {}) {
  const root = path.join(TEST_TMP, `w${++n}`);
  const p = path.join(root, 'project');
  fs.cpSync(on.base, p, { recursive: true });
  userSkills();
  const wt = path.join(root, 'wt');
  sh(p, 'worktree', 'add', '-q', '--detach', wt, on.baseline);
  const runId = `run-${n}`;
  const artifacts = path.join(root, 'artifacts/runs', runId);
  fs.mkdirSync(artifacts, { recursive: true });
  if (provenance) writeJson(path.join(artifacts, 'provenance.json'), provenance);
  const detailFile = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
  const detail = {
    working_path: wt, transcript_path: path.join(root, 'logs/run.jsonl'), checkout_baseline: { commit: on.baseline },
    status: 'completed', completed_at: 'now', nodes: [done],
  };
  const verify = (change = {}, workflow = 'gated') => {
    writeJson(detailFile, { ...detail, ...change });
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
    try { return verifyRun(p, runId, workflow); } finally {
      if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
    }
  };
  const lastRun = () => JSON.parse(fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').at(-1));
  return { root, p, wt, artifacts, verify, lastRun, runId, baseline: on.baseline, release: on.release };
}

const bound = (provider, model) => ({ nodeId: 'done', state: 'completed', execution: { binding: { provider, model: { requested: model } } } });
const done = bound('claude', 'opus');
const reusedChecks = (w, key) => writeJson(path.join(w.artifacts, 'checks.json'), [{ reused: true, key }]);
const verifyNode = (key) => ({ nodeId: 'verify', state: 'completed', outputPreview: `checks key ${key}` });
const keyFor = (w, id) => checksKey(sh(w.wt, 'rev-parse', 'HEAD^{tree}'), readJson(path.join(releasePath(w.p, id), 'archon/hornbook/.shared/checks.json')), id);

test('a run that started on A passes against A after B is activated', () => {
  const w = world();
  assert.ok(JSON.parse(sh(w.p, 'show', `${baseline}:.harness/ledger.json`)).preexisting['.harness/bin/task.mjs']);
  const r = w.verify();
  assert.deepEqual(r.problems, []);
  assert.equal(r.verdict, 'passed');
  assert.deepEqual(r.gates, { done: 'completed' });
  assert.equal(w.lastRun().release, A);
});

test('edits to A surfaces, preexisting files and copied skills are still caught', () => {
  const w = world();
  // The user's copy of copied now matches A's; the run must still be checked against the copy A made.
  userSkills('copied skill\n');
  const files = ['.harness/rules/r/rule.md', '.harness/bin/task.mjs', '.agents/skills/copied/SKILL.md'];
  for (const file of files) writeFile(path.join(w.wt, file), 'tampered\n');
  const r = w.verify();
  assert.deepEqual(r.problems.toSorted(), files.map((file) => `surface changed in run: ${file}`).toSorted());
  assert.equal(r.verdict, 'blocked');
});

// A hornbook-conflict run merges `theirs` (conflict.json) into the task branch; a newer release there changes surfaces (DH-1385).
// theirs edits an owned file, deletes another and adds an unowned one; the worktree holds theirs's surfaces, or the baseline's.
function conflictWorld({ merged = true } = {}) {
  const w = world();
  writeFile(path.join(w.wt, '.harness/rules/r/rule.md'), 'rule of a newer release\n');
  writeFile(path.join(w.wt, '.harness/rules/r/new.md'), 'new rule\n');
  fs.rmSync(path.join(w.wt, '.agents/skills/copied/SKILL.md'));
  sh(w.wt, 'add', '-A');
  sh(w.wt, 'commit', '-qm', 'theirs');
  const theirs = sh(w.wt, 'rev-parse', 'HEAD');
  sh(w.wt, 'reset', '-q', merged ? '--soft' : '--hard', w.baseline);
  writeJson(path.join(w.artifacts, 'conflict.json'), { task: 'DH-1', head: w.baseline, integration: 'main', ref: 'origin/main', theirs, state: 'clean', conflicted: [] });
  return w;
}

test('a hornbook-conflict run whose surfaces equal the merged integration commit is not blocked', () => {
  const r = conflictWorld().verify({}, 'hornbook-conflict');
  assert.ok(!r.problems.some((x) => x.startsWith('surface changed in run')), r.problems.join('\n'));
  assert.notEqual(r.verdict, 'blocked');
});

test('a hornbook-conflict run that changes a surface file beyond the merge is still blocked', () => {
  const w = conflictWorld({ merged: false });
  writeFile(path.join(w.wt, '.harness/rules/r/rule.md'), 'changed by the run\n');
  const r = w.verify({}, 'hornbook-conflict');
  assert.deepEqual(r.problems.filter((x) => x.startsWith('surface changed in run')), ['surface changed in run: .harness/rules/r/rule.md']);
  assert.equal(r.verdict, 'blocked');
});

// A hornbook-conflict run that handed off: its gate reset the worktree to the task head, whose older release edits an owned
// file and deletes another, while theirs holds the ledger's surfaces; conflict-handoff.json names the reason (DH-1814).
const HANDOFF_REASON = 'check test failed on the merged tree; see conflict-check-test.log';
const HEAD_FILES = ['.agents/skills/copied/SKILL.md', '.harness/rules/r/rule.md'];
function handoffWorld({ start } = {}) {
  const w = world();
  writeFile(path.join(w.wt, '.harness/rules/r/rule.md'), 'rule of an older release\n');
  fs.rmSync(path.join(w.wt, '.agents/skills/copied/SKILL.md'));
  sh(w.wt, 'add', '-A');
  sh(w.wt, 'commit', '-qm', 'head');
  const head = sh(w.wt, 'rev-parse', 'HEAD');
  writeJson(path.join(w.artifacts, 'conflict.json'), { task: 'DH-1', head, integration: 'main', ref: 'origin/main', theirs: w.baseline, state: 'conflicted', conflicted: [] });
  writeJson(path.join(w.artifacts, 'conflict-handoff.json'), { reason: HANDOFF_REASON });
  return { ...w, verify: () => w.verify({ checkout_baseline: { commit: start ?? head } }, 'hornbook-conflict') };
}
const surfaceLines = (r) => r.problems.filter((x) => x.startsWith('surface changed in run')).toSorted();

test('a handed-off hornbook-conflict run leads with its reason and does not report the task head\'s surfaces', () => {
  const r = handoffWorld().verify();
  assert.deepEqual(surfaceLines(r), [], r.problems.join('\n'));
  assert.equal(r.problems[0], `conflict hand-off: ${HANDOFF_REASON}`);
});

test('a handed-off hornbook-conflict run still reports a surface it changed beyond the task head and theirs', () => {
  const w = handoffWorld();
  writeFile(path.join(w.wt, '.archon/workflows/hornbook/flow.yaml'), 'changed by the run\n');
  assert.deepEqual(surfaceLines(w.verify()), ['surface changed in run: .archon/workflows/hornbook/flow.yaml']);
});

test('a hand-off whose conflict.json head is not Archon\'s start commit earns no exemption and no hand-off line', () => {
  const w = handoffWorld({ start: baseline });
  const r = w.verify();
  assert.deepEqual(surfaceLines(r), HEAD_FILES.map((f) => `surface changed in run: ${f}`));
  assert.ok(!r.problems.some((x) => x.startsWith('conflict hand-off:')), r.problems.join('\n'));
});

test('a reused skill changed after activation is reported as reused, not as a surface', () => {
  const w = world();
  writeFile(path.join(process.env.HB_HOME, '.agents/skills/shared/SKILL.md'), 'changed\n');
  const r = w.verify();
  assert.ok(r.problems.includes('reused skill .agents/skills/shared: your own copy changed or is missing; run hb apply'));
  assert.ok(!r.problems.some((x) => x.startsWith('surface changed in run: .agents/skills/shared')));
});

// One world for both, since each verify starts several processes.
test("model bindings and reused checks are checked against the run's release", () => {
  const w = world();
  const keyA = keyFor(w, A);
  const keyB = keyFor(w, B);
  reusedChecks(w, keyA);
  const ok = w.verify({ nodes: [done, verifyNode(keyA)] }).problems;
  assert.ok(!ok.some((x) => x.includes(' ran on ') || x.startsWith('checks mismatch')), ok.join('\n'));
  reusedChecks(w, keyB);
  const bad = w.verify({ nodes: [bound('codex', 'x'), verifyNode(keyB)] }).problems;
  assert.ok(bad.includes('node done ran on codex/x; the release maps it to claude/opus'));
  assert.ok(bad.includes(`checks mismatch: the reused checks are for key ${keyB}, but the final commit's key is ${keyA}`));
});

test('a release that is not installed blocks the run and skips release checks', () => {
  const ghost = 'ghost-1.0.0';
  const w = world({ provenance: { release: ghost } });
  writeFile(path.join(w.wt, '.harness/rules/r/rule.md'), 'tampered\n');
  reusedChecks(w, 'k');
  const r = w.verify({ nodes: [done, verifyNode('k')] });
  assert.ok(r.problems.includes(`release ${ghost} named in provenance.json is not installed in .harness/releases; not verified against another release`));
  assert.deepEqual(r.gates, {});
  assert.equal(r.verdict, 'blocked');
  assert.ok(!r.problems.some((x) => x.startsWith('surface changed') || x.startsWith('gate ') || x.startsWith('workflow has no declared gates')));
  assert.ok(r.problems.includes("checks mismatch: the reused checks are for key k, but the final commit's key is none"));
  assert.equal(w.lastRun().release, ghost);
});

test('a release whose folder content was altered blocks the run', () => {
  const w = world();
  fs.appendFileSync(path.join(releasePath(w.p, A), 'rules/r/rule.md'), 'x');
  reusedChecks(w, 'k');
  const r = w.verify({ nodes: [done, verifyNode('k')] });
  assert.ok(r.problems.includes(`release ${A} named in provenance.json does not match its content hash; not verified against another release`));
  assert.equal(r.verdict, 'blocked');
  assert.ok(r.problems.includes("checks mismatch: the reused checks are for key k, but the final commit's key is none"));
});

test("a baseline ledger that does not belong to the run's release blocks the run", () => {
  const commit = (w, edit) => {
    edit?.();
    sh(w.p, 'add', '-A');
    sh(w.p, 'commit', '-qm', 'baseline');
    return sh(w.p, 'rev-parse', 'HEAD');
  };
  const check = (r, line) => {
    assert.ok(r.problems.includes(line), r.problems.join('\n'));
    assert.equal(r.verdict, 'blocked');
  };
  const w = world();
  const holdsB = commit(w);
  check(w.verify({ checkout_baseline: { commit: holdsB } }), `provenance.json names release ${A} but the run's baseline ${holdsB.slice(0, 12)} holds ${B}`);
  check(w.verify({ checkout_baseline: undefined }), `release ${A} named in provenance.json has no readable ledger at the run's baseline; not verified against another release`);
  // A changed files hash, also when the same path holds the right hash under preexisting.
  for (const [rel, where] of [['.harness/rules/r/rule.md', 'files'], ['.harness/bin/task.mjs', 'both']]) {
    const ledger = JSON.parse(sh(w.p, 'show', `${baseline}:.harness/ledger.json`));
    ledger.files[rel] = 'f'.repeat(64);
    if (where === 'both') assert.ok(ledger.preexisting[rel]);
    const wrong = commit(w, () => writeJson(path.join(w.p, '.harness/ledger.json'), ledger));
    check(w.verify({ checkout_baseline: { commit: wrong } }), `the run's baseline ledger does not match release ${A}: ${rel}`);
  }
});

test('a run with no provenance.json is checked against the active release', () => {
  const w = world({ provenance: null });
  const r = w.verify();
  assert.deepEqual(r.gates, { done: 'completed', other: 'absent' });
  assert.equal(w.lastRun().release, B);
});

const digest = (s) => createHash('sha256').update(s).digest('hex');

// Archon writes its own version into the manifest it archives a groom's workflow source with; the fixture releases pin `tool`.
function groomArchive(w, engine = tool.version) {
  const root = path.join(w.root, 'workflow-source/runs', w.runId);
  const dir = releasePath(w.p, w.release);
  const layout = workflowLayout(dir);
  const file = workflowFile(dir, 'hornbook-groom');
  const name = path.basename(file, '.yaml');
  const rel = `project/${layout.installed}/${name}/${name}.yaml`;
  const yaml = fs.readFileSync(file);
  writeFile(path.join(root, rel), yaml);
  const meta = { version: 1, root, origin: w.p, captured_at: 'now', digest: digest(rel + '\0' + digest(yaml) + '\n'),
    file_count: 1, byte_count: yaml.length, source_config: { load_default_workflows: true, load_default_commands: true } };
  writeJson(path.join(root, 'manifest.json'), { ...meta, engine_version: engine, workflow_name: name });
  return { workflow_source: meta, dispatch: { source: 'project', pack: layout.pack } };
}
function groomNode(w, output) {
  return { nodeId: 'final-gate', state: 'completed', outputPreview: output, execution: { runId: w.runId,
    path: 'final-gate', invocation: { checkoutStart: { kind: 'git', commit: w.baseline,
      tree: sh(w.p, 'rev-parse', `${w.baseline}^{tree}`), worktree: { status: 'clean' } } } } };
}

function missingGroom(on) {
  const w = world({ on });
  const { baseline, release } = w;
  const name = path.basename(workflowFile(releasePath(w.p, release), 'hornbook-groom'), '.yaml');
  const provenance = { run: w.runId, workflow: name, release, baseline };
  const provenancePath = path.join(w.artifacts, 'provenance.json');
  writeJson(provenancePath, provenance);
  const ledger = JSON.parse(sh(w.p, 'show', `${baseline}:.harness/ledger.json`));
  const proof = { schema: 1, run: w.runId, workflow: name, release,
    baseline, head: baseline, tree: sh(w.p, 'rev-parse', `${baseline}^{tree}`),
    ledgerSha256: digest(JSON.stringify(ledger)), provenanceSha256: digest(fs.readFileSync(provenancePath)) };
  const file = path.join(w.artifacts, 'groom-surface-proof.json');
  writeJson(file, proof);
  const metadata = groomArchive(w);
  const node = () => groomNode(w, `groom surface proof ${digest(fs.readFileSync(file))}`);
  const check = (overrides = {}) => w.verify({ id: w.runId, workflow_name: name, metadata, ...overrides, nodes: overrides.nodes ?? [done, node()] }, name);
  sh(w.p, 'worktree', 'remove', w.wt);
  return { ...w, proof, file, node, check };
}

test('a completed groom with a bound clean surface proof can be recorded after its checkout disappears', () => {
  const w = missingGroom();
  const r = w.check();
  assert.equal(r.verdict, 'passed', r.problems.join('\n'));
});

test('a missing-worktree groom is refused when its archive was captured by another Archon version than the release pins', () => {
  assert.notEqual(tool.version, '0.14.0');
  const same = missingGroom().check();
  assert.equal(same.verdict, 'passed', same.problems.join('\n'));
  const w = missingGroom(); // a fresh run: a passed run record would excuse the missing worktree (passedBefore)
  const r = w.check({ metadata: groomArchive(w, '0.14.0') });
  assert.equal(r.verdict, 'blocked');
  assert.ok(r.problems.includes(`worktree ${w.wt} is gone; surfaces not verified`), r.problems.join('\n'));
});

// The release hornbook-0.12.163 ended its groom final gate with this command: pinned here, because the recorder must go on
// trusting that text however the bootstrap is built later (a change of STATE_DIRS changes the built text, not this hash).
test('the recorder trusts the current and exact historical proof commands', () => {
  assert.equal(digest(GROOM_SURFACE_PROOF_PREVIOUS_COMMAND), 'd8ecda9f186bceedd6f708616b146917c335247c16f2effeef6c17d94954ac05');
  assert.equal(digest(GROOM_SURFACE_PROOF_RECENT_COMMAND), '97b1ec2df603b18daeff9f57c47cb8a6f57649e59635fc495941b272d21e52b0');
  assert.notEqual(GROOM_SURFACE_PROOF_COMMAND, GROOM_SURFACE_PROOF_PREVIOUS_COMMAND);
  assert.equal(digest(GROOM_SURFACE_PROOF_LEGACY_COMMANDS[0]), 'ca05d724123a8f8cd78370ef28220476d0e16de392a7e6125ca25a9a3b5600d1');
  assert.deepEqual(GROOM_SURFACE_PROOF_LEGACY_COMMANDS.slice(1), [GROOM_SURFACE_PROOF_RECENT_COMMAND, GROOM_SURFACE_PROOF_PREVIOUS_COMMAND]);
});

test('a groom started on the release with the previous proof command is recorded after its checkout disappears', () => {
  for (const old of [previous, recent, cutoverBaseline]) {
    const w = missingGroom(old);
    const r = w.check();
    assert.equal(r.verdict, 'passed', r.problems.join('\n'));
    assert.equal(w.lastRun().release, old.release);
  }
});

test('missing groom checkout fails closed for tampered or untrusted surface proof', () => {
  for (const defect of ['tampered', 'wrong-run', 'wrong-tree', 'wrong-ledger', 'wrong-baseline', 'partial-path', 'wrong-provenance', 'missing-proof', 'missing-node', 'failed-node', 'bad-release', 'other-command']) {
    const w = missingGroom(defect === 'other-command' ? other : undefined);
    const original = w.node();
    if (defect === 'tampered') fs.appendFileSync(w.file, ' ');
    if (['wrong-run', 'wrong-tree', 'wrong-ledger', 'wrong-baseline', 'partial-path'].includes(defect)) {
      const data = readJson(w.file);
      if (defect === 'wrong-run') data.run = 'some-other-run';
      if (defect === 'wrong-tree') data.tree = '0'.repeat(40);
      if (defect === 'wrong-ledger') data.ledgerSha256 = '0'.repeat(64);
      if (defect === 'wrong-baseline') data.baseline = '0'.repeat(40);
      if (defect === 'partial-path') data.files = [];
      writeJson(w.file, data);
    }
    if (defect === 'bad-release') fs.appendFileSync(path.join(releasePath(w.p, w.release), 'rules/r/rule.md'), 'tampered');
    if (defect === 'wrong-provenance') fs.appendFileSync(path.join(w.artifacts, 'provenance.json'), ' ');
    if (defect === 'missing-proof') fs.rmSync(w.file);
    const nodes = defect === 'missing-node' ? [done] : [done, defect === 'failed-node' ? { ...w.node(), state: 'failed' } : ['tampered', 'missing-proof'].includes(defect) ? original : w.node()];
    const r = w.check({ nodes });
    assert.equal(r.verdict, 'blocked', defect);
  }
});

test('missing groom refuses altered native workflow capture and execution identity', () => {
  for (const defect of ['archive-bytes', 'launch-graph', 'missing-source', 'wrong-run', 'wrong-tree', 'dirty-sample']) {
    const w = missingGroom();
    const metadata = groomArchive(w);
    const archive = path.join(metadata.workflow_source.root, 'project/.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml');
    const node = w.node();
    if (defect === 'archive-bytes' || defect === 'launch-graph') {
      fs.appendFileSync(archive, '# modified before launch\n');
      if (defect === 'launch-graph') {
        const bytes = fs.readFileSync(archive);
        const rel = 'project/.archon/workflows/hornbook/hornbook-groom/hornbook-groom.yaml';
        metadata.workflow_source.digest = digest(rel + '\0' + digest(bytes) + '\n');
        metadata.workflow_source.byte_count = bytes.length;
        const manifest = path.join(metadata.workflow_source.root, 'manifest.json');
        writeJson(manifest, { ...readJson(manifest), digest: metadata.workflow_source.digest, byte_count: bytes.length });
      }
    }
    if (defect === 'wrong-run') node.execution.runId = 'another-run';
    if (defect === 'wrong-tree') node.execution.invocation.checkoutStart.tree = '0'.repeat(40);
    if (defect === 'dirty-sample') node.execution.invocation.checkoutStart.worktree.status = 'dirty';
    assert.equal(w.check({ metadata: defect === 'missing-source' ? {} : metadata, nodes: [done, node] }).verdict, 'blocked', defect);
  }
});

test('trusted producer detects tracked managed-byte changes hidden from Git status', () => {
  const w = world();
  const rel = '.harness/rules/r/rule.md';
  sh(w.wt, 'update-index', '--assume-unchanged', rel);
  fs.appendFileSync(path.join(w.wt, rel), 'hidden drift');
  assert.equal(sh(w.wt, 'status', '--porcelain'), '');
  const capture = captureGroom(w);
  assert.notEqual(capture.status, 0);
  assert.match(capture.stderr, /harness surfaces drifted/);
  assert.equal(fs.existsSync(path.join(w.artifacts, 'groom-surface-proof.json')), false);
});

// Exercise the real producer and recorder together; the missing checkout is removed only after the node proof is written.
function captureGroom(w, overrides = {}) {
  const provenance = { run: w.runId, workflow: 'hornbook-groom', release: A, baseline };
  writeJson(path.join(w.artifacts, 'provenance.json'), provenance);
  return spawnSync(process.execPath, ['--input-type=module', '-e', GROOM_SURFACE_PROOF_BOOTSTRAP, w.artifacts, w.runId], {
    cwd: w.wt, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, ARTIFACTS_DIR: w.artifacts, HB_CLI: path.join(hostPath(builderIdentity()), 'bin/hb.mjs'),
      WORKFLOW_ID: w.runId, ARCHON_NODE_EXECUTION: JSON.stringify({ runId: w.runId, path: 'final-gate' }), ...overrides },
  });
}

test('bootstrap selects the legacy host alone and the current host when both exist', () => {
  const source = hostPath(builderIdentity());
  for (const both of [false, true]) {
    const home = path.join(TEST_TMP, both ? 'proof-both' : 'proof-legacy');
    const legacy = path.join(home, '.dev-harness', 'hosts', path.basename(source));
    fs.mkdirSync(path.dirname(legacy), { recursive: true });
    fs.cpSync(source, legacy, { recursive: true });
    const selected = both ? path.join(home, '.hornbook', 'hosts', path.basename(source)) : legacy;
    if (both) {
      fs.mkdirSync(path.dirname(selected), { recursive: true });
      fs.cpSync(source, selected, { recursive: true });
    }
    const w = world();
    const capture = captureGroom(w, { HB_HOME: home, HB_CLI: path.join(selected, 'bin/hb.mjs') });
    assert.equal(capture.status, 0, capture.stderr);
    assert.equal(fs.existsSync(path.join(home, '.hornbook')), both);
    assert.equal(fs.existsSync(legacy), true);
  }
});

test('bootstrap refuses a redirected CLI and changed host bytes before loading producer code', () => {
  const wrong = world();
  const redirect = captureGroom(wrong, { HB_CLI: process.execPath });
  assert.notEqual(redirect.status, 0);
  assert.match(redirect.stderr, /HB_CLI differs/);
  const w = world();
  const file = path.join(hostPath(builderIdentity()), 'src/groom-surface-proof.mjs');
  const bytes = fs.readFileSync(file), mode = fs.statSync(file).mode;
  try {
    fs.chmodSync(file, 0o644);
    fs.appendFileSync(file, '\nthrow Error("must not execute");\n');
    const capture = captureGroom(w);
    assert.notEqual(capture.status, 0);
    assert.match(capture.stderr, /host fingerprint mismatch/);
    assert.doesNotMatch(capture.stderr, /must not execute/);
    assert.equal(fs.existsSync(path.join(w.artifacts, 'groom-surface-proof.json')), false);
  } finally { fs.writeFileSync(file, bytes); fs.chmodSync(file, mode); }
});

test('real final gate captures surfaces and the missing-worktree groom recorder verifies its proof', () => {
  const w = world();
  const capture = captureGroom(w);
  assert.equal(capture.status, 0, capture.stderr);
  assert.equal(capture.stderr, '');
  assert.match(capture.stdout, /^groom surface proof [0-9a-f]{64}\n$/);
  sh(w.p, 'worktree', 'remove', w.wt);
  const r = w.verify({ id: w.runId, workflow_name: 'hornbook-groom', metadata: groomArchive(w), nodes: [done, groomNode(w, capture.stdout.trim())] }, 'hornbook-groom');
  assert.equal(r.verdict, 'passed', r.problems.join('\n'));
});

test("a git failure in the bootstrap, now that its stderr is piped, still stops it with git's own message", () => {
  const w = world();
  const capture = captureGroom(w, { GIT_DIR: path.join(w.root, 'no-git-dir') });
  assert.notEqual(capture.status, 0);
  assert.match(capture.stderr, /not a git repository/);
});

test('surface capture refuses a modified or extra managed surface before writing evidence', () => {
  for (const defect of ['modified', 'extra']) {
    const w = world();
    if (defect === 'modified') fs.appendFileSync(path.join(w.wt, '.harness/rules/r/rule.md'), 'bad');
    else writeFile(path.join(w.wt, '.claude/skills/hb-extra/SKILL.md'), 'unexpected');
    const capture = captureGroom(w);
    assert.notEqual(capture.status, 0, defect);
    assert.match(capture.stderr, /harness surfaces drifted|checkout is not clean/, defect);
    assert.equal(fs.existsSync(path.join(w.artifacts, 'groom-surface-proof.json')), false);
  }
});

test('missing-checkout groom still verifies all four split drafts and rejects a changed draft', () => {
  const w = missingGroom();
  const round = path.join(w.artifacts, 'rounds/1');
  const version = 'a'.repeat(64);
  writeJson(path.join(round, 'round.json'), { n: 1, version });
  writeFile(path.join(round, 'proposal.md'), 'parent proposal\n');
  writeFile(path.join(w.artifacts, 'proposal.md'), 'parent proposal\n');
  const hash32 = (f) => digest(fs.readFileSync(f)).slice(0, 32);
  const names = ['1.md', '2.md', '3.md', '4.md'];
  for (const name of names) writeFile(path.join(round, 'split', name), `draft ${name}\n`);
  const split = digest(names.map((name) => `${name}\0${hash32(path.join(round, 'split', name))}\n`).join('')).slice(0, 32);
  const proposal = hash32(path.join(round, 'proposal.md'));
  const saves = [];
  for (const grill of ['grill-structure', 'grill-risk']) {
    const file = path.join(round, `${grill}.json`);
    writeJson(file, { round: 1, version, findings: [] });
    saves.push(`${grill} round 1 sha256 ${hash32(file)}`);
  }
  const nodes = [done, w.node(),
    { nodeId: 'check-proposal-r1', state: 'completed', outputPreview: `round 1: proposal version ${version} sha256 ${proposal}\nround 1: split 4 sha256 ${split}` },
    { nodeId: 'grill-structure-r1', state: 'completed' }, { nodeId: 'grill-risk-r1', state: 'completed' },
    { nodeId: 'save-grills-r1', state: 'completed', outputPreview: saves.join('\n') }];
  const good = w.check({ nodes });
  assert.equal(good.verdict, 'passed', good.problems.join('\n'));
  fs.appendFileSync(path.join(round, 'split/4.md'), 'changed\n');
  const bad = w.check({ nodes });
  assert.equal(bad.verdict, 'blocked');
  assert.ok(bad.problems.some((x) => x.includes('split/ does not match')));
});
