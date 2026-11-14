// A run is checked against the release it started on (its provenance.json), not the active one.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { checksKey, verifyRun } from '../src/archon.mjs';
import { activate, install, releasePath } from '../src/project.mjs';
import { readJson, treeHash, writeFile, writeJson } from '../src/util.mjs';

const A = 'rel-a-1.0.0';
const B = 'rel-b-1.0.0';
const tool = { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } };
const sh = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
let base;
let baseline;
let n = 0;

function makeRelease(id, { gates, rule, checks, model }) {
  const dir = path.join(TEST_TMP, 'src', id);
  const files = {
    'claude/hb-x/SKILL.md': 'hb-x\n',
    'archon/harness/flow.yaml': 'flow\n',
    'archon/harness/.shared/checks.json': JSON.stringify({ commands: [checks] }),
    'bin/task.mjs': 'task\n',
    'rules/r/rule.md': rule,
    'skills/shared/SKILL.md': 'shared skill\n',
    'skills/copied/SKILL.md': 'copied skill\n',
  };
  for (const [f, text] of Object.entries(files)) writeFile(path.join(dir, f), text);
  const skill = { surfaces: ['agents'], reuse: true };
  writeJson(path.join(dir, 'release.json'), {
    id, content: treeHash(dir), agents: ['claude'], tools: { archon: tool }, skills: { shared: skill, copied: skill },
    gates: { gated: gates }, archon: { models: { gated: { done: model } } },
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
  const srcA = makeRelease(A, { gates: ['done'], rule: 'rule a\n', checks: 'npm test', model: { provider: 'claude', model: 'opus' } });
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
  // The stand-in Archon comes after the fixture's activations: it answers no run list, and an activation beside an
  // installed Archon asks it for the runs in progress (DH-663).
  const bin = path.join(process.env.HB_HOME, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  try { fs.linkSync(process.execPath, bin); } catch { fs.copyFileSync(process.execPath, bin); }
});

// A copy of the base project (A committed as the baseline, B active), a run worktree at the baseline and a fake Archon.
function world({ provenance = { release: A } } = {}) {
  const root = path.join(TEST_TMP, `w${++n}`);
  const p = path.join(root, 'project');
  fs.cpSync(base, p, { recursive: true });
  userSkills();
  const wt = path.join(root, 'wt');
  sh(p, 'worktree', 'add', '-q', '--detach', wt, baseline);
  const runId = `run-${n}`;
  const artifacts = path.join(root, 'artifacts/runs', runId);
  fs.mkdirSync(artifacts, { recursive: true });
  if (provenance) writeJson(path.join(artifacts, 'provenance.json'), provenance);
  const detailFile = path.join(root, 'detail.json');
  const shim = path.join(root, 'archon.cjs');
  writeFile(shim, `if (require('path').basename(process.argv[1] ?? '') === 'project') { process.stdout.write('{"projects":[]}'); process.exit(0); } process.stdout.write(require('fs').readFileSync(${JSON.stringify(detailFile)}, 'utf8')); process.exit(0);`);
  const detail = {
    working_path: wt, transcript_path: path.join(root, 'logs/run.jsonl'), checkout_baseline: { commit: baseline },
    status: 'completed', completed_at: 'now', nodes: [done],
  };
  const verify = (change = {}) => {
    writeJson(detailFile, { ...detail, ...change });
    const previous = process.env.NODE_OPTIONS;
    process.env.NODE_OPTIONS = `--require="${shim.replaceAll('\\', '/')}"`;
    try { return verifyRun(p, runId, 'gated'); } finally {
      if (previous === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = previous;
    }
  };
  const lastRun = () => JSON.parse(fs.readFileSync(path.join(p, '.harness/runs.jsonl'), 'utf8').trim().split('\n').at(-1));
  return { p, wt, artifacts, verify, lastRun };
}

const bound = (provider, model) => ({ nodeId: 'done', state: 'completed', execution: { binding: { provider, model: { requested: model } } } });
const done = bound('claude', 'opus');
const reusedChecks = (w, key) => writeJson(path.join(w.artifacts, 'checks.json'), [{ reused: true, key }]);
const verifyNode = (key) => ({ nodeId: 'verify', state: 'completed', outputPreview: `checks key ${key}` });
const keyFor = (w, id) => checksKey(sh(w.wt, 'rev-parse', 'HEAD^{tree}'), readJson(path.join(releasePath(w.p, id), 'archon/harness/.shared/checks.json')), id);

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
