import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { resumeDecision, crossRunResume } from '../src/run-resume.mjs';
import { sessionProblems, fastLaneSessionProblems } from '../src/run-verify.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

// --- sessionProblems ---

const node = (nodeId, sessionOrigin, sessionIds = [], state = 'completed') => ({ nodeId, state, sessionIds, ...(sessionOrigin && { execution: { binding: { sessionOrigin } } }) });
const SESSIONS = { 'review-r1': 'fresh', 'review-r2': { resume: 'review-r1' } };

test('sessionProblems: a run that started each session as declared has no problem', () => {
  assert.deepEqual(sessionProblems([node('review-r1', 'fresh', ['a']), node('review-r2', 'resumed', ['b'])], SESSIONS), []);
});

test('sessionProblems: a fresh node that resumed, a continued node that started fresh, and a reused session are mismatches', () => {
  assert.deepEqual(sessionProblems([node('review-r1', 'resumed', ['a']), node('review-r2', 'fresh', ['b'])], SESSIONS), [
    'session mismatch: review-r1 was resumed, expected fresh',
    'session mismatch: review-r2 was fresh, expected resumed from review-r1',
  ]);
  assert.deepEqual(sessionProblems([node('review-r1', 'fresh', ['a']), node('review-r2', 'resumed', ['a'])], SESSIONS), ['session mismatch: review-r2 reused the session of review-r1']);
  assert.deepEqual(sessionProblems([node('review-r1', 'fresh'), node('review-r2', 'resume-failed-cold')], SESSIONS), ['session mismatch: review-r2 was resume-failed-cold, expected resumed from review-r1']);
});

test('sessionProblems: a missing origin is unrecorded; nodes that did not complete or are not declared are ignored', () => {
  assert.deepEqual(sessionProblems([node('review-r1')], SESSIONS), ['session mismatch: review-r1 was unrecorded, expected fresh']);
  assert.deepEqual(sessionProblems([node('review-r1', 'resumed', [], 'failed'), node('review-r2', 'fresh', [], 'skipped'), node('plan', 'resumed')], SESSIONS), []);
  assert.deepEqual(sessionProblems([node('review-r1', 'resumed')], {}), []);
});

// --- resumeDecision ---

const TASK = 'DH-9';
const VERSION = 'a'.repeat(64);
const SUPPORTED = { supported: true, reason: 'test mechanism' };
const at = (run, iso) => iso;
// A runs.jsonl line hb wrote for a finished run, and the managed delivery launch line that attributed it to the task.
const line = (run, iso, extra = {}) => ({ run, workflow: 'hornbook-task', at: at(run, iso), artifacts: `/art/${run}`, verdict: 'blocked', ...extra });
const launch = (run, iso, deliveryLaunch = { task: TASK, branch: `hb/hornbook-task-${run}`, taskBranch: 'hb/task/DH-9' }) => ({ run, workflow: 'hornbook-task', at: iso, deliveryLaunch });
const rec = (run, over = {}) => ({
  run, workflow: 'hornbook-task', status: 'failed', verdict: 'blocked', artifacts: `/art/${run}`, workingPath: `/wt/${run}`,
  provenance: {
    criteriaSnapshot: { id: TASK, version: VERSION.slice(0, 12) }, task: `Backlog task ${TASK} (version ${VERSION}): x`,
    requestedModel: 'opus',
  },
  bindings: { implement: { provider: 'claude', requestedModel: 'opus' } },
  steps: { implement: { provider: 'claude', state: 'completed', sessionIds: ['s1', 's2'], origin: 'fresh', resumeFrom: null } },
  ...over,
});
const runOf = (a) => String(a ?? '').split('/').pop();
// A prior world: lines, records and the per-run diagnostic/context files the decision reads, injected so no project is needed.
const prior = ({ runs = [], records = [], diagnostics = {}, contexts = {}, malformed = 0 } = {}) => {
  const byRun = (list) => Object.fromEntries(list.map((r) => [r.run, r]));
  const recordsByRun = byRun(records);
  const diagnosticsByRun = diagnostics;
  return {
    lines: runs, malformed,
    readRecord: (a) => recordsByRun[runOf(a)] ?? null,
    readDiagnostic: (a) => diagnosticsByRun[runOf(a)] ?? null,
    readContext: (a) => contexts[runOf(a)] ?? null,
  };
};
const decide = (world, opts = {}) => resumeDecision({
  task: TASK, version: VERSION, branch: 'hb/task/DH-9', provider: 'claude', model: 'opus',
  lines: world.lines, malformed: world.malformed,
  readRecord: world.readRecord, readDiagnostic: world.readDiagnostic, readContext: world.readContext,
  mechanism: SUPPORTED, ...opts,
});

test('resumeDecision: the latest unfinished run of the same task and task branch is resumed from its last session', () => {
  const world = prior({
    runs: [launch('r1', '2026-01-01T00:00:00.000Z'), line('r1', '2026-01-01T00:00:10.000Z'), launch('r2', '2026-01-02T00:00:00.000Z'), line('r2', '2026-01-02T00:00:10.000Z')],
    records: [rec('r1', { status: 'completed' }), rec('r2', { stopped: 'spend limit: run tokens' })],
  });
  const d = decide(world);
  assert.equal(d.action, 'resume');
  assert.equal(d.code, 'resume');
  assert.equal(d.source.run, 'r2');
  assert.equal(d.source.sessionId, 's2');
  assert.deepEqual(d.source.sessionIds, ['s1', 's2']);
  assert.equal(d.source.workingPath, '/wt/r2');
  assert.equal(d.source.branch, 'hb/task/DH-9');
  assert.equal(d.source.provider, 'claude');
  assert.equal(d.source.model, 'opus');
  assert.equal(d.source.ended, 'failed');
  assert.equal(d.source.kind, 'stopped');
  // The provider and model may also come from the step and provenance records alone.
  const bare = prior({ runs: [launch('r1', '2026-01-01T00:00:00.000Z'), line('r1', '2026-01-01T00:00:10.000Z')], records: [rec('r1', { bindings: undefined })] });
  assert.equal(decide(bare).action, 'resume');
});

test('resumeDecision: only the latest prior run is considered, never an older resumable one', () => {
  const world = prior({
    runs: [launch('r1', '2026-01-01T00:00:00.000Z'), line('r1', '2026-01-01T00:00:10.000Z'), launch('r2', '2026-01-02T00:00:00.000Z'), line('r2', '2026-01-02T00:00:10.000Z')],
    records: [rec('r1'), rec('r2', { status: 'completed' })],
  });
  const d = decide(world);
  assert.equal(d.action, 'fresh');
  assert.equal(d.code, 'prior-completed');
  assert.equal(d.source.run, 'r2');
});

test('resumeDecision: completed, paused, live, missing and unorderable evidence all start fresh for a recorded reason', () => {
  const both = () => [launch('r1', '2026-01-01T00:00:00.000Z'), line('r1', '2026-01-01T00:00:10.000Z')];
  const cases = [
    ['prior-completed', { status: 'completed' }],
    ['prior-paused', { status: 'paused' }],
    ['prior-active', { status: 'running' }],
    ['evidence-unavailable', { status: 'weird' }],
    ['session-unavailable', { steps: { implement: { provider: 'claude', state: 'completed', sessionIds: [], origin: 'fresh' } } }],
    ['binding-unavailable', { bindings: undefined, provenance: { criteriaSnapshot: { id: TASK, version: VERSION.slice(0, 12) }, requestedModel: null } }],
  ];
  for (const [code, over] of cases) {
    assert.equal(decide(prior({ runs: both(), records: [rec('r1', over)] })).code, code, code);
  }
  // No record at all, a pending launch with no run id, a malformed line and an unreadable time each make the latest
  // prior run unknowable, so none of them may fall through to an older run.
  assert.equal(decide(prior({ runs: both(), records: [] })).code, 'evidence-unavailable');
  for (const world of [prior({ runs: [{ workflow: 'hornbook-task', deliveryLaunch: { task: TASK, branch: 'hb/hornbook-task-9' } }] }),
    prior({ runs: both(), records: [rec('r1')], malformed: 1 })]) {
    const decision = decide(world);
    assert.equal(decision.code, 'evidence-unavailable');
    assert.equal(decision.action, 'blocked');
  }
  assert.equal(decide(prior({ runs: [launch('r1', undefined), line('r1', undefined)], records: [rec('r1')] })).code, 'evidence-unavailable');
  // A run for another task is not a candidate at all.
  assert.equal(decide(prior({ runs: [line('r1', '2026-01-01T00:00:10.000Z')], records: [rec('r1', { provenance: { criteriaSnapshot: { id: 'DH-10', version: VERSION.slice(0, 12) } } })] })).code, 'no-prior-run');
  // A managed launch whose record names another task is the latest run for this task and unusable, not skipped.
  assert.equal(decide(prior({ runs: both(), records: [rec('r1', { provenance: { criteriaSnapshot: { id: 'DH-10', version: VERSION.slice(0, 12) } } })] })).code, 'evidence-unavailable');
});

test('resumeDecision: a changed provider, model or task version starts fresh; so does another task branch', () => {
  const both = (deliveryLaunch) => [launch('r1', '2026-01-01T00:00:00.000Z', deliveryLaunch), line('r1', '2026-01-01T00:00:10.000Z')];
  const recOf = (over) => [rec('r1', over)];
  assert.equal(decide(prior({ runs: both(), records: recOf({ bindings: { implement: { provider: 'codex', requestedModel: 'opus' } } }) })).code, 'provider-changed');
  assert.equal(decide(prior({ runs: both(), records: recOf({ bindings: { implement: { provider: 'claude', requestedModel: 'sonnet' } }, provenance: { criteriaSnapshot: { id: TASK, version: VERSION.slice(0, 12) }, requestedModel: 'sonnet' } }) })).code, 'model-changed');
  assert.equal(decide(prior({ runs: both(), records: recOf({ provenance: { criteriaSnapshot: { id: TASK, version: 'b'.repeat(12) }, requestedModel: 'opus' } }) })).code, 'task-version-changed');
  assert.equal(decide(prior({ runs: both({ task: TASK, branch: 'hb/hornbook-task-1', taskBranch: 'hb/task/DH-8' }), records: recOf({}) })).code, 'branch-changed');
  // A run with no managed launch line (an explicit branch or --no-worktree run) proves no task branch.
  assert.equal(decide(prior({ runs: [line('r1', '2026-01-01T00:00:10.000Z')], records: recOf({}) })).code, 'branch-unavailable');
});

test('resumeDecision: an unanswered coordinator stop blocks; the run message or a changed task context answers it', () => {
  const world = (opts = {}) => prior({
    runs: [launch('r1', '2026-01-01T00:00:00.000Z'), line('r1', '2026-01-01T00:00:10.000Z')],
    records: [rec('r1')],
    diagnostics: { r1: { ok: false, blocked: true, message: 'coordinator-owned work stops retries; decide the API shape' } },
    contexts: { r1: 'digest-a' }, ...opts,
  });
  const blocked = decide(world(), { contextDigest: 'digest-a' });
  assert.equal(blocked.action, 'blocked');
  assert.equal(blocked.code, 'stop-unanswered');
  assert.match(blocked.reason, /decide the API shape/);
  assert.equal(blocked.source.run, 'r1');
  const byMessage = decide(world(), { contextDigest: 'digest-a', runInput: 'use the flat shape' });
  assert.equal(byMessage.action, 'resume');
  assert.equal(byMessage.source.kind, 'coordinator-stop');
  const byContext = decide(world(), { contextDigest: 'digest-b' });
  assert.equal(byContext.action, 'resume');
  assert.equal(byContext.source.kind, 'coordinator-stop');
  // A blocked marker is what stops retries; an unblocked diagnostic leaves the run an ordinary unfinished one.
  const ordinary = decide(world({ diagnostics: { r1: { ok: false, blocked: false } } }), { contextDigest: 'digest-a' });
  assert.equal(ordinary.action, 'resume');
  assert.equal(ordinary.source.kind, 'incomplete');
});

test('resumeDecision: the pinned Archon starts fresh with the unsupported mechanism recorded, and the source it would have used', () => {
  const worldOf = (over) => prior({ runs: [launch('r1', '2026-01-01T00:00:00.000Z'), line('r1', '2026-01-01T00:00:10.000Z')], records: [rec('r1', over)] });
  const world = worldOf();
  const mechanism = crossRunResume({ tools: { archon: { version: '0.14.0' } } });
  const d = decide(world, { mechanism });
  assert.equal(d.action, 'fresh');
  assert.equal(d.code, 'unsupported');
  assert.match(d.reason, /Archon 0\.14\.0/);
  assert.equal(d.source.run, 'r1');
  assert.equal(d.source.sessionId, 's2');
  // What the prior run ran on, or left unrecorded, is not the reason: the record keeps the facts it has.
  const criteriaSnapshot = { id: TASK, version: VERSION.slice(0, 12) };
  for (const [name, over, facts] of [
    ['another model', { bindings: { implement: { provider: 'claude', requestedModel: 'sonnet' } } }, { provider: 'claude', model: 'sonnet', sessionId: 's2' }],
    ['no recorded provider and model', { bindings: undefined, provenance: { criteriaSnapshot }, steps: { implement: { state: 'failed', sessionIds: ['s1'] } } }, { provider: null, model: null, sessionId: 's1' }],
    ['no recorded session', { steps: { implement: { provider: 'claude', state: 'failed', sessionIds: [] } } }, { provider: 'claude', model: 'opus', sessionId: null }],
  ]) {
    const { code, source } = decide(worldOf(over), { mechanism });
    assert.equal(code, 'unsupported', name);
    assert.deepEqual({ run: source.run, provider: source.provider, model: source.model, sessionId: source.sessionId }, { run: 'r1', ...facts }, name);
  }
  // A supported mechanism (a future Archon) would resume the same source.
  assert.equal(decide(world).action, 'resume');
});

// --- model-mapping fallback ---

// A project building the real workflows in the include list, with an optional workflow-models.yaml.
function project(models, include = ['.shared', 'hornbook-task']) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'sessions-'));
  const components = (c) => path.join(REPO, 'components', c);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: components('backlog') } },
      skills: skillsComponent(path.join(dir, 'skills')),
      workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include },
    },
  });
  if (models) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const fixContexts = (rel) => {
  const yaml = fs.readFileSync(path.join(rel, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  return [1, 2, 3].map((r) => yaml.match(new RegExp(`^  - id: fix-r${r}\\n[^]*?^    context: (.*)$`, 'm'))[1]);
};

test('a fix mapped to another provider, model or effort than implement starts fresh and is reported; a matching one resumes', async () => {
  for (const fix of ['codex/gpt-6.1-sol high', 'claude/sonnet high', 'claude/opus low']) {
    const built = await buildRelease(project(`default: claude/opus high\nhornbook-task.fix: ${fix}\n`), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
    assert.deepEqual(fixContexts(built.dir), ['fresh', 'fresh', 'fresh'], fix);
    const fallbacks = { 'hornbook-task': [{ node: 'fix', source: 'implement' }] };
    assert.deepEqual(built.sessionFallbacks, fallbacks, fix);
    assert.deepEqual(readJson(path.join(built.dir, 'release.json')).sessionFallbacks, fallbacks, fix);
    assert.equal(readJson(path.join(built.dir, 'release.json')).sessions['hornbook-task']['fix-r1'], 'fresh');
  }
  for (const models of ['default: claude/opus high\nhornbook-task.fix: claude/opus high\n', undefined]) {
    const built = await buildRelease(project(models), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
    assert.deepEqual(fixContexts(built.dir), Array(3).fill('{ resume: implement }'), String(models));
    assert.deepEqual(built.sessionFallbacks, {});
    assert.deepEqual(readJson(path.join(built.dir, 'release.json')).sessionFallbacks, {});
  }
});

test('groom reviewers keep their mapped provider and model in every round and continue their own previous round', async () => {
  const models = 'default: claude/opus high\nhornbook-groom.grill-structure: codex/gpt-6.1-sol medium\nhornbook-groom.grill-risk: codex/gpt-6.1-sol high\n';
  const built = await buildRelease(project(models, ['.shared', 'hornbook-groom']), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'o-')) });
  const yaml = fs.readFileSync(path.join(built.dir, 'archon/hornbook/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  const node = (id) => yaml.match(new RegExp(`^  - id: ${id}\\n[^]*?(?=^  - id: |^  # )`, 'm'))?.[0] ?? '';
  const picks = (block) => ({ provider: block.match(/^    provider: (.*)$/m)?.[1], model: JSON.parse(block.match(/^    model: (.*)$/m)[1]), effort: block.match(/^    effort: (.*)$/m)?.[1] });
  const codex = (effort) => ({ provider: 'codex', model: 'gpt-6.1-sol', effort });
  const claude = { provider: 'claude', model: 'opus', effort: 'high' };
  for (const r of [1, 2, 3]) {
    assert.deepEqual(picks(node(`grill-structure-r${r}`)), codex('medium'), `grill-structure-r${r}`);
    assert.deepEqual(picks(node(`grill-risk-r${r}`)), codex('high'), `grill-risk-r${r}`);
    assert.deepEqual(picks(node(`draft-r${r}`)), claude, `draft-r${r}`);
    assert.deepEqual(picks(node(`synthesize-r${r}`)), claude, `synthesize-r${r}`);
  }
  const release = readJson(path.join(built.dir, 'release.json'));
  const sessions = release.sessions['hornbook-groom'];
  for (const id of ['grill-structure', 'grill-risk', 'synthesize']) {
    assert.equal(sessions[`${id}-r1`], 'fresh');
    for (const r of [2, 3]) assert.deepEqual(sessions[`${id}-r${r}`], { resume: `${id}-r${r - 1}` }, `${id}-r${r}`);
  }
  assert.equal(release.sessionFallbacks['hornbook-groom'], undefined);
  assert.deepEqual(built.sessionFallbacks, {});
});

test('hb build prints the session fallbacks, also when the build is unchanged', () => {
  const dir = project('default: claude/opus high\nhornbook-task.fix: codex/gpt-6.1-sol high\n');
  const env = { ...process.env, HB_HOME: process.env.HB_HOME };
  for (const unchanged of [false, true]) {
    const r = spawnSync(process.execPath, [path.join(REPO, 'bin/hb.mjs'), 'build', '--project', dir], { encoding: 'utf8', env, windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.unchanged, unchanged);
    assert.deepEqual(out.sessionFallbacks, { 'hornbook-task': [{ node: 'fix', source: 'implement' }] });
  }
});


test('fast lane requires a recorded reviewer session distinct from the implementer', () => {
  assert.deepEqual(fastLaneSessionProblems([node('implement', 'fresh', ['a']), node('review-r1', 'fresh', ['b'])]), []);
  assert.match(fastLaneSessionProblems([node('implement', 'fresh', ['a']), node('review-r1', 'fresh', ['a'])]).join(), /session/);
  assert.match(fastLaneSessionProblems([node('implement', 'fresh', []), node('review-r1', 'fresh', ['b'])]).join(), /session/);
});

test('fast lane requires recorded repair review sessions independent of every builder', () => {
  const builders = ['implement', 'implement-continue', 'fix-r1'];
  const nodes = [...builders, 'review-r1', 'review-r2'].map((id) => node(id, 'fresh', [id]));
  assert.deepEqual(fastLaneSessionProblems(nodes), []);
  for (const id of builders) {
    const shared = nodes.with(-1, node('review-r2', 'fresh', ['other', id]));
    assert.match(fastLaneSessionProblems(shared).join(), /session/, id);
  }
  for (const id of [...builders, 'review-r2']) {
    assert.match(fastLaneSessionProblems(nodes.map((n) => n.nodeId === id ? node(id) : n)).join(), /session/, id);
  }
  assert.deepEqual(fastLaneSessionProblems(nodes.with(1, node('implement-continue', null, [], 'skipped'))), []);
});
