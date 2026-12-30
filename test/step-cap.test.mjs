// DH-1051: a step's spend cap follows what that step has cost in this project's newest passed runs. The derivation from
// run records, the release's record and the rendered maxBudgetUsd, the caps: line of the preflight, the launch and the
// check summary, and a recovery rebuild that keeps the caps the release was built with.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { checkRun } from '../src/verdict-recording.mjs';
import { buildRelease, builderIdentity, recoverRelease } from '../src/build.mjs';
import { DEFAULT_LIMITS, LIMITS_FILE, capsLine, measuredCap, recordSamples, stepCaps } from '../src/limits.mjs';
import { parseNodes } from '../src/models.mjs';
import { install } from '../src/project.mjs';
import { statePath } from '../src/names.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn, requireShim } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const local = (c) => path.join(ROOT, 'components', c);
const ten = [0.5, 0.8, 1.0, 1.1, 1.2, 1.3, 1.4, 1.45, 1.5, 2.0];

// --- limits.mjs: the derivation, pure ---

const step = (node = 'draft', extra = {}) => ({ node, provider: 'claude', model: 'm', effort: 'high', ...extra });
const sample = (usd, extra = {}) => ({ provider: 'claude', model: 'm', effort: 'high', usd, ...extra });
const samples = (usds, extra = {}) => usds.map((usd) => sample(usd, extra));

test('AC1: the ten newest measured runs give min(stepUsd, 2 x p90, largest) rounded up to the cent', () => {
  // Nearest-rank p90 of ten samples is the 9th ascending value, $1.50 here; twice it is $3, above the $2 largest.
  assert.deepEqual(stepCaps([step()], { draft: samples(ten) }, 10), { draft: { usd: 3, samples: 10 } });
  assert.equal(measuredCap(samples(ten), 10), 3);
  // A p90 whose doubling is not a whole cent rounds up: 2 x 1.0001 is 2.0002, recorded as 2.01.
  assert.deepEqual(stepCaps([step()], { draft: samples([1.0001, 1.0001, 1.0001, 1.0001, 1.0001, 1.0001, 1.0001, 1.0001, 1.0001, 2]) }, 10), { draft: { usd: 2.01, samples: 10 } });
});

test('AC2: a largest cost above twice p90 is the cap, never below a measured normal cost', () => {
  // p90 of [eight $1, $2, $5] is $2, so twice it is $4; the largest measured cost, $5, is the cap.
  assert.deepEqual(stepCaps([step()], { draft: samples([1, 1, 1, 1, 1, 1, 1, 1, 2, 5]) }, 10), { draft: { usd: 5, samples: 10 } });
  // stepUsd stays the ceiling.
  assert.deepEqual(stepCaps([step()], { draft: samples(ten.map((u) => u * 20)) }, 10), { draft: { usd: 10, samples: 10 } });
});

test('AC3: fewer than five runs, no provider-reported USD or another binding keeps stepUsd with no sample', () => {
  assert.deepEqual(stepCaps([step()], { draft: samples(ten.slice(0, 4)) }, 10), { draft: { usd: 10, samples: 0 } });
  assert.deepEqual(stepCaps([step()], {}, 10), { draft: { usd: 10, samples: 0 } });
  assert.deepEqual(stepCaps([step()], { draft: samples(ten, { provider: 'codex' }) }, 10), { draft: { usd: 10, samples: 0 } }, 'another provider');
  assert.deepEqual(stepCaps([step()], { draft: samples(ten, { model: 'other' }) }, 10), { draft: { usd: 10, samples: 0 } }, 'another model');
  assert.deepEqual(stepCaps([step()], { draft: samples(ten, { effort: 'low' }) }, 10), { draft: { usd: 10, samples: 0 } }, 'another effort');
  assert.deepEqual(stepCaps([step()], { draft: samples(ten.map(() => 0)) }, 10), { draft: { usd: 10, samples: 0 } }, 'no USD');
  // An effort the record does not name is not compared: a release without a model mapping records only the run's own.
  assert.deepEqual(stepCaps([step('draft', { effort: null })], { draft: samples(ten, { effort: null }) }, 10), { draft: { usd: 3, samples: 10 } });
});

test('the workflow’s own lower cap is never raised, and only the newest 20 samples count', () => {
  const five = samples(ten.slice(0, 5));
  assert.deepEqual(stepCaps([step('draft', { capUsd: 2 })], { draft: five }, 10), { draft: { usd: 2, samples: 5 } });
  assert.deepEqual(stepCaps([step('draft', { capUsd: 50 })], { draft: five }, 10), { draft: { usd: 2.4, samples: 5 } });
  // Newest first: a 21st, older sample at $100 is past the 20 the derivation reads.
  assert.deepEqual(stepCaps([step()], { draft: samples([...Array(20).fill(1), 100]) }, 10), { draft: { usd: 2, samples: 20 } });
});

test('a run record gives a sample only for a node whose provider-reported USD is positive and whose binding it names', () => {
  const record = {
    spend: { nodes: { draft: { usd: 2.5, tokens: 10 }, quiet: { usd: 0, tokens: 5 }, unknown: {} } },
    steps: { draft: { provider: 'claude', model: 'm' }, quiet: { provider: 'claude', model: 'm' }, unknown: { provider: 'claude', model: 'm' } },
    bindings: { draft: { provider: 'claude', requestedModel: 'm', effort: 'high' } },
  };
  assert.deepEqual(recordSamples(record), { draft: { provider: 'claude', model: 'm', effort: 'high', usd: 2.5 } });
  assert.deepEqual(recordSamples(null), {});
});

test('AC4: the caps: line names each capped step with its cap and source, or is absent without a record', () => {
  assert.equal(capsLine('w', { w: { draft: { usd: 3, samples: 10 }, review: { usd: 10, samples: 0 } } }), 'caps: draft $3.00 (from 10 measured runs), review $10.00 (configured)');
  assert.equal(capsLine('w', { w: { draft: { usd: 2, samples: 5 } } }), 'caps: draft $2.00 (from 5 measured runs)');
  assert.equal(capsLine('w', undefined), null, 'a release built before derived caps');
  assert.equal(capsLine('other', { w: { draft: { usd: 3, samples: 10 } } }), null);
});

// --- the build: the release record and the rendered cap ---

const WORKFLOW = `name: demo
description: demo workflow
provider: claude
model: m
effort: high
nodes:
  - id: gate # hb:gate
    bash: echo ok
  - id: draft
    depends_on: [gate]
    context: fresh
    prompt: write it
  - id: judge
    depends_on: [draft]
    context: fresh
    prompt: judge it
`;

function project({ workflows = true, stepUsd = 10 } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'cap-'));
  writeFile(path.join(dir, 'flows/demo/demo.yaml'), WORKFLOW);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'cap', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'high' },
    limits: { stepUsd },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      ...(workflows && { workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } } }),
    },
  });
  return dir;
}

// One journal line and its run record, as a finished run writes them. This test writes the newest line itself when a run
// must count twice, so the run id is given.
function passedRun(dir, id, nodes, { workflow = 'demo', verdict = 'passed', binding = {} } = {}) {
  const artifacts = path.join(dir, 'runs', id);
  fs.mkdirSync(artifacts, { recursive: true });
  const names = Object.keys(nodes);
  writeJson(path.join(artifacts, 'run-record.json'), {
    workflow, verdict,
    steps: Object.fromEntries(names.map((node) => [node, { provider: 'claude', model: 'm', state: 'completed' }])),
    bindings: Object.fromEntries(names.map((node) => [node, { provider: 'claude', requestedModel: 'm', effort: 'high', ...(binding[node] ?? {}) }])),
    spend: { nodes: Object.fromEntries(names.map((node) => [node, { usd: nodes[node], tokens: 10 }])) },
  });
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ run: id, workflow, verdict, artifacts, at: new Date(Date.UTC(2026, 10, 22, 10, 0, 0)).toISOString() })}\n`);
}

const capOf = (text, id) => {
  const { lines, nodes } = parseNodes(text);
  const node = nodes.find((n) => n.id === id);
  const key = node?.keys.find((k) => k.name === 'maxBudgetUsd');
  return key ? lines[key.line].trim() : null;
};
const builtText = (dir, out) => fs.readFileSync(path.join(out, 'archon/hornbook/demo/demo.yaml'), 'utf8');
const build = async (dir) => { const { dir: out } = await buildRelease(dir, { outDir: path.join(dir, 'out') }); return out; };

test('AC1: the built release records the measured cap and renders it on the step', async () => {
  const dir = project();
  ten.forEach((usd, i) => passedRun(dir, `r${i}`, { draft: usd }));
  const out = await build(dir);
  const record = { demo: { draft: { usd: 3, samples: 10 }, judge: { usd: 10, samples: 0 } } };
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, record);
  assert.equal(capOf(builtText(dir, out), 'draft'), 'maxBudgetUsd: 3');
  // The step the runs did not measure keeps the configured cap.
  assert.equal(capOf(builtText(dir, out), 'judge'), 'maxBudgetUsd: 10');
  // Derived caps are release content: a rebuild of the same version after new measured runs refuses.
  passedRun(dir, 'later', { draft: 9 });
  await assert.rejects(buildRelease(dir, { outDir: path.join(dir, 'out') }), /already exists with different content; bump the version/);
});

test('AC2: a measured tail above twice p90 becomes the step cap', async () => {
  const dir = project();
  [1, 1, 1, 1, 1, 1, 1, 1, 2, 5].forEach((usd, i) => passedRun(dir, `r${i}`, { draft: usd }));
  const out = await build(dir);
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: { draft: { usd: 5, samples: 10 }, judge: { usd: 10, samples: 0 } } });
  assert.equal(capOf(builtText(dir, out), 'draft'), 'maxBudgetUsd: 5');
});

test('AC3: too few runs, no reported USD or another binding records samples 0 and the configured cap', async () => {
  const fewer = project();
  ten.slice(0, 4).forEach((usd, i) => passedRun(fewer, `r${i}`, { draft: usd }));
  let out = await build(fewer);
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: { draft: { usd: 10, samples: 0 }, judge: { usd: 10, samples: 0 } } });
  assert.equal(capOf(builtText(fewer, out), 'draft'), 'maxBudgetUsd: 10');

  const other = project();
  ten.forEach((usd, i) => passedRun(other, `r${i}`, { draft: usd }, { binding: { draft: { provider: 'codex', requestedModel: 'g' } } }));
  out = await build(other);
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: { draft: { usd: 10, samples: 0 }, judge: { usd: 10, samples: 0 } } }, 'another provider');

  const noUsd = project();
  ten.forEach((_, i) => passedRun(noUsd, `r${i}`, { draft: 0 }));
  out = await build(noUsd);
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: { draft: { usd: 10, samples: 0 }, judge: { usd: 10, samples: 0 } } }, 'no USD');
});

test('the newest 20 passed runs measure a step, and an older one does not', async () => {
  const dir = project();
  passedRun(dir, 'old', { draft: 100 });
  for (let i = 0; i < 20; i++) passedRun(dir, `r${i}`, { draft: 1 });
  const out = await build(dir);
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: { draft: { usd: 2, samples: 20 }, judge: { usd: 10, samples: 0 } } });
});

test('only passed runs and cap stops of the same workflow count, a run counts once, and a missing record never fails the build', async () => {
  const dir = project();
  ten.forEach((usd, i) => passedRun(dir, `r${i}`, { draft: usd }, { workflow: 'other' }));
  // A run blocked for another reason adds no sample; only a run whose newest line reports a step cap stop counts beside
  // the passed runs (test/step-cap-samples.test.mjs).
  passedRun(dir, 'blocked', { draft: 1 }, { verdict: 'blocked' });
  // A run logged twice: its older line passed, its newest line blocked, so it is not a passed run.
  passedRun(dir, 'twice', { draft: 1 });
  passedRun(dir, 'twice', { draft: 1 }, { verdict: 'blocked' });
  // A journal line whose record is gone, and one whose record is not JSON.
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: 'gone', workflow: 'demo', verdict: 'passed', artifacts: path.join(dir, 'runs/missing') })}\n`, { flag: 'a' });
  fs.writeFileSync(statePath(dir, 'runs.jsonl'), `${JSON.stringify({ run: 'bad', workflow: 'demo', verdict: 'passed', artifacts: path.join(dir, 'runs/bad') })}\n`, { flag: 'a' });
  fs.mkdirSync(path.join(dir, 'runs/bad'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'runs/bad/run-record.json'), 'not json');
  const out = await build(dir);
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: { draft: { usd: 10, samples: 0 }, judge: { usd: 10, samples: 0 } } });
});

test('a build with no workflows component records no stepCaps key', async () => {
  const dir = project({ workflows: false });
  const out = await build(dir);
  assert.equal(readJson(path.join(out, LIMITS_FILE)).stepCaps, undefined);
});

test('DH-1186: a DeepSeek step gets no maxBudgetUsd, no stepCaps entry and no caps: line', async () => {
  const dir = project();
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: claude/deepseek-flash\n');
  const out = await build(dir);
  const text = builtText(dir, out);
  assert.ok(!text.includes('maxBudgetUsd'), 'no rendered step carries a cap');
  assert.equal(capOf(text, 'draft'), null);
  assert.equal(capOf(text, 'judge'), null);
  const stepCaps = readJson(path.join(out, LIMITS_FILE)).stepCaps;
  assert.deepEqual(stepCaps, { demo: {} });
  assert.equal(capsLine('demo', stepCaps), null);
});

test('DH-1186: a maxBudgetUsd the workflow sets on a DeepSeek step stays', async () => {
  const dir = project();
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: claude/deepseek-flash\n');
  writeFile(path.join(dir, 'flows/demo/demo.yaml'), WORKFLOW.replace('    prompt: write it', '    maxBudgetUsd: 50\n    prompt: write it'));
  const out = await build(dir);
  const text = builtText(dir, out);
  assert.equal(capOf(text, 'draft'), 'maxBudgetUsd: 50', 'the workflow’s own cap is left in place');
  assert.equal(capOf(text, 'judge'), null, 'hb writes none on another DeepSeek step');
  assert.deepEqual(readJson(path.join(out, LIMITS_FILE)).stepCaps, { demo: {} });
});

test('AC5: a recovery rebuild keeps the caps the release recorded after the project gains runs', async () => {
  const dir = project();
  ten.forEach((usd, i) => passedRun(dir, `r${i}`, { draft: usd }));
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  install(dir, built.dir);
  const active = readJson(statePath(dir, 'active.json'));
  assert.deepEqual(active.stepCaps, { demo: { draft: { usd: 3, samples: 10 }, judge: { usd: 10, samples: 0 } } });
  // The active release folder goes missing, and the project gains runs that would derive another cap.
  fs.rmSync(statePath(dir, 'releases', built.id), { recursive: true, force: true });
  for (let i = 0; i < 6; i++) passedRun(dir, `new${i}`, { draft: 9 });
  assert.equal(await recoverRelease(dir), true);
  const recovered = readJson(statePath(dir, 'releases', built.id, 'release.json'));
  assert.equal(recovered.content, active.content);
  assert.deepEqual(recovered.stepCaps, { demo: { draft: { usd: 3, samples: 10 }, judge: { usd: 10, samples: 0 } } });
  assert.equal(capOf(fs.readFileSync(path.join(statePath(dir, 'releases', built.id), 'archon/hornbook/demo/demo.yaml'), 'utf8'), 'draft'), 'maxBudgetUsd: 3');
});

test('AC5: a release built before derived caps recovers to its content without a stepCaps record', async () => {
  const dir = project();
  // A normal build writes the project's lock; its output is not the release under test.
  await buildRelease(dir, { outDir: path.join(dir, 'first') });
  // The content a release built before this change has: the configured limits and no record.
  const old = await buildRelease(dir, { outDir: path.join(dir, 'old'), recovery: true, stepCaps: null });
  assert.equal(readJson(path.join(old.dir, LIMITS_FILE)).stepCaps, undefined);
  install(dir, old.dir);
  const active = readJson(statePath(dir, 'active.json'));
  assert.equal(active.stepCaps, undefined);
  fs.rmSync(statePath(dir, 'releases', old.id), { recursive: true, force: true });
  ten.forEach((usd, i) => passedRun(dir, `r${i}`, { draft: usd }));
  assert.equal(await recoverRelease(dir), true);
  const recovered = readJson(statePath(dir, 'releases', old.id, 'release.json'));
  assert.equal(recovered.content, active.content);
  assert.equal(recovered.stepCaps, undefined);
  assert.equal(capOf(fs.readFileSync(path.join(statePath(dir, 'releases', old.id), 'archon/hornbook/demo/demo.yaml'), 'utf8'), 'draft'), 'maxBudgetUsd: 10');
});

test('AC5: the five documents named in Scope state the rule, the sample and the caps line', () => {
  const doc = (f) => fs.readFileSync(path.join(ROOT, 'docs', f), 'utf8');
  for (const f of ['guide/models.md', 'guide/runs.md', 'readme-reference.md', 'capabilities.md', 'workflows.md']) {
    const text = doc(f);
    assert.match(text, /caps:/, `${f} states the caps: line`);
    assert.match(text, /measured/, `${f} states the sample`);
    assert.match(text, /stepUsd/, `${f} states the configured ceiling`);
  }
});

// --- hb run: the preflight, the launch summary and the check summary, with a stand-in Archon ---

const RUN = 'abcdef01-2345-4789-abcd-ef0123456789';
const plat = `${process.platform}-${process.arch}`;
const NODE = path.basename(process.execPath);
const root = fs.mkdtempSync(path.join(TEST_TMP, 'cap-run-'));
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
fs.mkdirSync(STATE, { recursive: true });
const bin = path.join(home, '.hornbook/tools/archon/test', NODE);
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);

// The stand-in Archon: the linked node binary runs as `node <subcommand> ...`, so args after the two program names are
// the subcommand; `runs` answers the listing and `get` the detail the test wrote.
const SHIM = `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const f = (n) => path.join(${JSON.stringify(STATE)}, n), has = (n) => fs.existsSync(f(n));
  const json = (n, d) => (has(n) ? JSON.parse(fs.readFileSync(f(n), 'utf8')) : d);
  const out = (o) => { fs.writeSync(1, JSON.stringify(o)); process.exit(0); };
  const args = process.argv.slice(2);
  const [sub, id] = args;
  if (path.basename(process.argv[1] ?? '') === 'project') out({ projects: [] });
  if (sub === 'status') out({ runs: [] });
  if (sub === 'runs') out(json('listing.json', { runs: [] }));
  if (sub === 'get' && id !== ${JSON.stringify(RUN)}) out(json('details.json', {})[id] ?? {});
  if (sub === 'get') out(json('final.json', {}));
  process.exit(0);
}
`;
fs.writeFileSync(path.join(root, 'shim.cjs'), SHIM);
const runEnv = { HB_HOME: home, NODE_OPTIONS: requireShim(path.join(root, 'shim.cjs')) };
const previous = Object.fromEntries(Object.keys(runEnv).map((k) => [k, process.env[k]]));
Object.assign(process.env, runEnv);
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
const put = (name, value) => writeJson(path.join(STATE, name), value);
const hb = (args, cwd) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });

describe('the caps: line of hb run', { concurrency: false }, () => {
  // A hand-made project on release 'test', with one capped Claude step and the release's step-caps record.
  const p = path.join(root, 'project');
  const wt = path.join(root, 'wt');
  const ARTIFACTS = path.join(root, 'artifacts/runs', RUN);
  const REL = path.join(p, '.harness/releases/test');
  const STEP_CAPS = { demo: { draft: { usd: 3, samples: 10 }, judge: { usd: 10, samples: 0 } } };
  fs.mkdirSync(wt, { recursive: true });
  fs.mkdirSync(REL, { recursive: true });
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
  const tools = { archon: { version: 'test', bin: { [plat]: NODE } } };
  // The installed workflow as the build renders it: the caps the release's record names on its steps.
  const installed = WORKFLOW.replace('    prompt: write it', '    maxBudgetUsd: 3\n    prompt: write it').replace('    prompt: judge it', '    maxBudgetUsd: 10\n    prompt: judge it');
  const facts = writeWorkflows(REL, { demo: ['gate'] }, { demo: installed });
  const lockFingerprint = writeLock(REL, tools);
  writeJson(path.join(REL, LIMITS_FILE), { ...DEFAULT_LIMITS, stepUsd: 10, stepCaps: STEP_CAPS });
  const builder = builderIdentity();
  const release = { id: 'test', gates: facts.gates, sessions: facts.sessions, skills: {}, tools, lockFingerprint, stepCaps: STEP_CAPS };
  release.content = releaseContent(REL);
  writeJson(path.join(REL, 'release.json'), release);
  const files = ledgerFiles(REL);
  installWorkflows(p, REL);
  installWorkflows(wt, REL);
  writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files, preexisting: {}, reused: {} });
  writeJson(path.join(p, '.harness/active.json'), { release: 'test', content: release.content, lockFingerprint, builder, stepCaps: STEP_CAPS });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: p, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release fixture');
  const baseline = git('rev-parse', 'HEAD');
  writeJson(path.join(ARTIFACTS, 'provenance.json'), { release: 'test', lockFingerprint, builder, baseline });

  test('the preflight prints one caps: line naming each capped step and its source', () => {
    const report = preflightReport(p, 'demo', { noWorktree: true, auth: () => ({ claude: true }) });
    assert.deepEqual(report.lines.filter((l) => l.startsWith('caps:')), ['caps: draft $3.00 (from 10 measured runs), judge $10.00 (configured)']);
    const cli = hb(['run', 'demo', '--preflight', '--no-worktree', '--project', p], p);
    assert.ok(cli.stdout.split('\n').includes('caps: draft $3.00 (from 10 measured runs), judge $10.00 (configured)'), cli.stdout + cli.stderr);
  });

  test('the launch summary and the check summary print it, and run-record.json carries it under limits.stepCaps', async (t) => {
    // The launch: hb run prepares the run through prepareRun, which prints the caps before any Archon process starts.
    const errors = [];
    t.mock.method(console, 'error', (m) => errors.push(String(m)));
    const prep = prepareRun(p, 'demo', 'x', { noWorktree: true });
    t.mock.restoreAll();
    assert.ok(prep.message === 'x', 'the run was prepared and not started');
    assert.ok(errors.includes('caps: draft $3.00 (from 10 measured runs), judge $10.00 (configured)'), errors.join('\n'));
    assert.equal(errors.filter((e) => e.startsWith('caps:')).length, 1, 'one line');

    // The run as Archon would report it: one completed step, then the gate.
    put('final.json', {
      checkout_baseline: { commit: baseline }, id: RUN, workflow_name: 'demo', status: 'completed',
      transcript_path: path.join(root, 'logs', `${RUN}.jsonl`), working_path: wt, metadata: {},
      started_at: '2026-11-22T10:00:00.000Z', completed_at: '2026-11-22T10:05:00.000Z',
      nodes: [
        { nodeId: 'draft', state: 'completed', startedAt: '2026-11-22T10:00:00.000Z', durationMs: 1000, execution: { node: { id: 'draft', kind: 'agent' }, binding: { provider: 'claude', sessionOrigin: 'fresh' }, spend: { costUsd: { source: 'provider', value: 2.5 }, tokens: { source: 'provider', value: { input: 90, output: 10 } } } } },
        { nodeId: 'gate', state: 'completed', startedAt: '2026-11-22T10:01:00.000Z', durationMs: 10, execution: { node: { id: 'gate', kind: 'exec' } } },
      ],
    });
    const checked = hb(['run', '--check', RUN, '--as', 'test:me', '--project', p], p);
    const summary = JSON.parse(checked.stdout || '{}');
    assert.equal(summary.verdict, 'passed', JSON.stringify(summary.problems ?? checked.stderr));
    assert.equal(checked.status, 0, checked.stderr);
    assert.deepEqual(checked.stderr.split('\n').filter((l) => l.startsWith('caps:')), ['caps: draft $3.00 (from 10 measured runs), judge $10.00 (configured)']);
    assert.deepEqual(readJson(path.join(ARTIFACTS, 'run-record.json')).limits.stepCaps, STEP_CAPS);
  });
});

