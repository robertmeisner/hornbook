// DH-1645: a project can turn measured step caps off with limits.deriveStepCaps false, and the caps: line of a profiled
// run names its provider profile's recorded caps, at the preflight, the launch and hb run --check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, describe, test } from 'node:test';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { buildRelease, builderIdentity } from '../src/build.mjs';
import { DEFAULT_LIMITS, LIMITS_FILE, resolveLimits } from '../src/limits.mjs';
import { parseNodes } from '../src/models.mjs';
import { statePath } from '../src/names.mjs';
import { variantFile } from '../src/provider-profiles.mjs';
import { hashFile, readJson, writeFile, writeJson } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { installWorkflows, ledgerFiles, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const local = (c) => path.join(ROOT, 'components', c);

test('limits accept deriveStepCaps', () => {
  assert.equal(resolveLimits({ deriveStepCaps: false }).deriveStepCaps, false);
  assert.equal(resolveLimits().deriveStepCaps, true);
  assert.throws(() => resolveLimits({ deriveStepCaps: 'no' }), /limits\.deriveStepCaps must be true or false/);
});

// --- the build: a project with measured runs far below stepUsd and one provider profile ---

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
`;

const capOf = (text, id) => {
  const { lines, nodes } = parseNodes(text);
  const key = nodes.find((n) => n.id === id)?.keys.find((k) => k.name === 'maxBudgetUsd');
  return key ? lines[key.line].trim() : null;
};

function passedRun(dir, id, usd) {
  const artifacts = path.join(dir, 'runs', id);
  writeJson(path.join(artifacts, 'run-record.json'), {
    workflow: 'demo', verdict: 'passed',
    steps: { draft: { provider: 'claude', model: 'm', state: 'completed' } },
    bindings: { draft: { provider: 'claude', requestedModel: 'm', effort: 'high' } },
    spend: { nodes: { draft: { usd, tokens: 10 } } },
  });
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ run: id, workflow: 'demo', verdict: 'passed', artifacts })}\n`);
}

test('deriveStepCaps false keeps the configured caps', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'caps-off-'));
  writeFile(path.join(dir, 'flows/demo/demo.yaml'), WORKFLOW);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'capsoff', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'high' },
    limits: { stepUsd: 10, deriveStepCaps: false },
    providerProfiles: { profiles: { sub: { mapping: { default: 'claude/m high' }, accounts: { claude: { claudeConfigDir: path.join(dir, 'claude-sub') } } } }, allowed: ['sub'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'flows' } },
    },
  });
  // Ten measured runs at $0.20 would derive a $0.40 cap with the switch on.
  for (let i = 0; i < 10; i++) passedRun(dir, `r${i}`, 0.2);
  const { dir: out } = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const configured = { demo: { draft: { usd: 10, samples: 0 } } };
  const limits = readJson(path.join(out, LIMITS_FILE));
  assert.equal(limits.deriveStepCaps, false, 'the release carries the switch');
  assert.deepEqual(limits.stepCaps, configured);
  assert.equal(capOf(fs.readFileSync(path.join(out, 'archon/hornbook/demo/demo.yaml'), 'utf8'), 'draft'), 'maxBudgetUsd: 10');
  const roster = readJson(path.join(out, 'provider-profiles.json'));
  assert.deepEqual(roster.profiles.map((p) => [p.id, p.stepCaps]), [['sub', configured]]);
  assert.equal(capOf(fs.readFileSync(variantFile(out, 'sub', 'demo'), 'utf8'), 'draft'), 'maxBudgetUsd: 10');
});

// --- hb run: the preflight, the launch and the check of a profiled and an unprofiled run, with a stand-in Archon ---

const plat = `${process.platform}-${process.arch}`;
const NODE = path.basename(process.execPath);
const root = fs.mkdtempSync(path.join(TEST_TMP, 'caps-line-'));
const home = path.join(root, 'home');
const STATE = path.join(root, 'state');
fs.mkdirSync(STATE, { recursive: true });
const bin = path.join(home, '.hornbook/tools/archon/test', NODE);
fs.mkdirSync(path.dirname(bin), { recursive: true });
placeStandIn(bin);
// The stand-in Archon answers `runs` with an empty listing and `get <id>` with the detail this test wrote for that run.
const SHIM = `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
  const fs = require('fs'), path = require('path');
  const file = path.join(${JSON.stringify(STATE)}, 'details.json');
  const out = (o) => { fs.writeSync(1, JSON.stringify(o)); process.exit(0); };
  const [sub, id] = process.argv.slice(2);
  if (path.basename(process.argv[1] ?? '') === 'project') out({ projects: [] });
  if (sub === 'status' || sub === 'runs') out({ runs: [] });
  if (sub === 'get') out((fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {})[id] ?? {});
  process.exit(0);
}
`;
fs.writeFileSync(path.join(root, 'shim.cjs'), SHIM);
const runEnv = { HB_HOME: home, NODE_OPTIONS: `--require="${path.join(root, 'shim.cjs').replaceAll('\\', '/')}"`, DH1645_KEY: 'synthetic-key' };
const previous = Object.fromEntries(Object.keys(runEnv).map((k) => [k, process.env[k]]));
Object.assign(process.env, runEnv);
after(() => { for (const [k, v] of Object.entries(previous)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
const hb = (args, cwd) => spawnSync(process.execPath, [HB, ...args], { cwd, encoding: 'utf8', env: { ...process.env, HB_ACTOR: '' }, windowsHide: true });

const CONVENTIONAL = { demo: { draft: { usd: 10, samples: 0 } } };
const PROFILE_CAPS = { demo: { draft: { usd: 0.46, samples: 7 } } };
const withCap = (usd) => WORKFLOW.replace('    prompt: write it', `    maxBudgetUsd: ${usd}\n    prompt: write it`);

// A hand-made project on release 'test' whose conventional record caps draft at $10 and, when profiled, whose one
// profile 'sub' records and renders $0.46 for it.
function runProject(name, profiled) {
  const p = path.join(root, name);
  const rel = path.join(p, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  spawnSync('git', ['init', '-q', '-b', 'main', p], { windowsHide: true });
  const tools = { archon: { version: 'test', bin: { [plat]: NODE } } };
  const facts = writeWorkflows(rel, { demo: ['gate'] }, { demo: withCap(10) });
  const lockFingerprint = writeLock(rel, tools);
  writeJson(path.join(rel, LIMITS_FILE), { ...DEFAULT_LIMITS, stepUsd: 10, stepCaps: CONVENTIONAL });
  const release = { id: 'test', gates: facts.gates, sessions: facts.sessions, skills: {}, tools, lockFingerprint, stepCaps: CONVENTIONAL };
  let variant = null;
  if (profiled) {
    writeFile(variantFile(rel, 'sub', 'demo'), withCap(0.46));
    variant = hashFile(variantFile(rel, 'sub', 'demo'));
    const roster = { runtime: 'profile-selection', failover: false, profiles: [{
      id: 'sub', modelClass: 'sub', providers: ['claude'], efforts: { demo: {} }, models: { demo: {} },
      accounts: { claude: { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: 'DH1645_KEY' } } } },
      gates: facts.gates, sessions: facts.sessions, variants: { demo: variant }, stepCaps: PROFILE_CAPS,
    }] };
    writeJson(path.join(rel, 'provider-profiles.json'), roster);
    release.providerProfiles = roster;
  }
  release.content = releaseContent(rel);
  writeJson(path.join(rel, 'release.json'), release);
  const builder = builderIdentity();
  installWorkflows(p, rel);
  writeJson(path.join(p, '.harness/ledger.json'), { release: 'test', files: ledgerFiles(rel), preexisting: {}, reused: {} });
  writeJson(path.join(p, '.harness/active.json'), { release: 'test', content: release.content, lockFingerprint, builder, stepCaps: CONVENTIONAL });
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: p, encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'release fixture');
  return { p, baseline: git('rev-parse', 'HEAD'), lockFingerprint, builder, variant };
}

// The run as Archon reports it, its provenance and its check through the CLI; returns the caps: lines and its record.
function checkRun(fixture, run) {
  const wt = path.join(root, `wt-${run}`);
  installWorkflows(wt, path.join(fixture.p, '.harness/releases/test'));
  const artifacts = path.join(root, 'artifacts/runs', run);
  writeJson(path.join(artifacts, 'provenance.json'), {
    release: 'test', lockFingerprint: fixture.lockFingerprint, builder: fixture.builder, baseline: fixture.baseline,
    ...(fixture.variant && { profile: { id: 'sub', variant: fixture.variant } }),
  });
  const file = path.join(STATE, 'details.json');
  writeJson(file, { ...readJson(file, {}), [run]: {
    checkout_baseline: { commit: fixture.baseline }, id: run, workflow_name: 'demo', status: 'completed',
    transcript_path: path.join(root, 'logs', `${run}.jsonl`), working_path: wt, metadata: {},
    started_at: '2026-12-08T10:00:00.000Z', completed_at: '2026-12-08T10:05:00.000Z',
    nodes: [
      { nodeId: 'draft', state: 'completed', startedAt: '2026-12-08T10:00:00.000Z', durationMs: 1000, execution: { node: { id: 'draft', kind: 'agent' }, binding: { provider: 'claude', sessionOrigin: 'fresh' }, spend: { costUsd: { source: 'provider', value: 0.3 }, tokens: { source: 'provider', value: { input: 90, output: 10 } } } } },
      { nodeId: 'gate', state: 'completed', startedAt: '2026-12-08T10:01:00.000Z', durationMs: 10, execution: { node: { id: 'gate', kind: 'exec' } } },
    ],
  } });
  const checked = hb(['run', '--check', run, '--as', 'test:me', '--project', fixture.p], fixture.p);
  const summary = JSON.parse(checked.stdout || '{}');
  assert.equal(summary.verdict, 'passed', JSON.stringify(summary.problems ?? checked.stderr));
  return { caps: checked.stderr.split('\n').filter((l) => l.startsWith('caps:')), record: readJson(path.join(artifacts, 'run-record.json')) };
}

// The caps: lines a launch preparation prints, removing the per-run workflow source a profiled launch writes.
function launchCaps(t, p) {
  const errors = [];
  t.mock.method(console, 'error', (m) => errors.push(String(m)));
  let prep;
  try { prep = prepareRun(p, 'demo', 'x', { noWorktree: true }); } finally { t.mock.restoreAll(); }
  const source = prep.where.indexOf('--workflow-source');
  if (source >= 0) removeFolder(prep.where[source + 1]);
  return errors.filter((e) => e.startsWith('caps:'));
}

describe('the caps: line of a profiled run', { concurrency: false }, () => {
  test("a profiled run's caps line names its profile's caps", (t) => {
    const profiled = runProject('profiled', true);
    const line = 'caps: draft $0.46 (from 7 measured runs)';
    const report = preflightReport(profiled.p, 'demo', { noWorktree: true, auth: () => ({ claude: true }) });
    assert.ok(report.lines.some((l) => l.startsWith('profile: sub (')), report.lines.join('\n'));
    assert.deepEqual(report.lines.filter((l) => l.startsWith('caps:')), [line]);
    assert.deepEqual(launchCaps(t, profiled.p), [line]);
    const run = checkRun(profiled, '1645a001-2345-4789-abcd-ef0123456789');
    assert.deepEqual(run.caps, [line]);
    // The run record names the caps the run really had.
    assert.deepEqual(run.record.limits.stepCaps, PROFILE_CAPS);

    // An unprofiled run on a release without profiles still prints the conventional line.
    const plain = runProject('plain', false);
    const conventional = 'caps: draft $10.00 (configured)';
    const plainReport = preflightReport(plain.p, 'demo', { noWorktree: true, auth: () => ({ claude: true }) });
    assert.deepEqual(plainReport.lines.filter((l) => l.startsWith('caps:')), [conventional]);
    assert.deepEqual(launchCaps(t, plain.p), [conventional]);
    const plainRun = checkRun(plain, '1645b001-2345-4789-abcd-ef0123456789');
    assert.deepEqual(plainRun.caps, [conventional]);
    assert.deepEqual(plainRun.record.limits.stepCaps, CONVENTIONAL);
  });
});
