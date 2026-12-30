// DH-32: the retrospective helpers: setting, detectors, local stores, filing, upstream drafts and refusals.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmp } from './backlog-helpers.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, recoverRelease } from '../src/build.mjs';
import { preflightRun } from '../src/run-preflight.mjs';
import {
  DEFAULT_IMPROVEMENT, REVIEW_ROUNDS, STEP_NAMES, afterRun as afterRunOnly, appendFriction, detect, fileImprovements, groups, history, improvementConfig, normalizeCause, processStart,
  readFriction, recordRefusal, recordSteps, safeCause, underRecordLockSync,
} from '../src/retrospect.mjs';
import { LEASE_MARGIN_MS, judgeCause, judgementPath, leasePath } from '../components/backlog/lib/jev.mjs';
import { JEV_MARKER, SETTINGS_FILE, readRelease, releaseJev } from '../src/project.mjs';
import { treeHash, walk, writeFile, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
// The real path writes a run's step rows under its record lock, inside the verdict, and then calls afterRun (verdict-recording.mjs
// verifyAndRecord). These cases mirror that order; afterRunOnly is the bare call.
const afterRun = (p, opts) => { underRecordLockSync(opts.record.run, () => recordSteps(p, opts.record)); return afterRunOnly(p, opts); };
const MIN = 60_000;

const project = () => {
  const p = fs.mkdtempSync(path.join(TEST_TMP, 'retro-'));
  fs.mkdirSync(path.join(p, '.harness'));
  return p;
};
const lines = (p, f) => (fs.existsSync(path.join(p, '.harness', f)) ? fs.readFileSync(path.join(p, '.harness', f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// A finished run record as verifyRun returns it; artifacts is a real folder unless null.
function record(p, run, { verdict = 'blocked', status = 'completed', nodes = {}, outputs = {}, stepUsage = {}, workflow = 'hornbook-task', mode = 'always', jev = false, file_to = 'project', startedAt = '2026-11-05T10:00:00.000Z', artifacts = true } = {}) {
  const dir = artifacts ? path.join(p, 'artifacts', run) : null;
  if (dir) fs.mkdirSync(dir, { recursive: true });
  return { run, workflow, status, verdict, nodes, outputs, stepUsage, artifacts: dir, startedAt, completedAt: startedAt, settings: { improvement: { retrospective: mode, file_to }, jev } };
}
const gateFailed = (p, run, extra = {}) => record(p, run, { nodes: { 'final-gate': 'failed' }, outputs: { 'final-gate': 'checks failed: npm test\nmore' }, ...extra });

// A task runner stand-in: records each call and answers like hb task improvement --json.
function runner(answer = (n) => ({ filed: true, task: `DH-${100 + n}` })) {
  const calls = [];
  const fn = (args) => { calls.push(args); return answer(calls.length, args); };
  fn.calls = calls;
  return fn;
}

test('improvementConfig gives the defaults for a missing or unknown setting', () => {
  assert.deepEqual(DEFAULT_IMPROVEMENT, { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({}), { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig(null), { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({ improvement: { retrospective: 'sometimes', file_to: 'both' } }), { retrospective: 'blocked-only', file_to: 'both', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({ improvement: { retrospective: 'always' } }), { retrospective: 'always', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({ improvement: { suggestions: null } }), { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({ improvement: { suggestions: 'sometimes' } }), { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({ improvement: { suggestions: 'keep' } }), { retrospective: 'blocked-only', file_to: 'split', suggestions: 'keep' });
  assert.deepEqual(improvementConfig({ improvement: { suggestions: 'file' } }), { retrospective: 'blocked-only', file_to: 'split', suggestions: 'file' });
});

function fixture(improvement, jev) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'retro-build-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'retro-fixture', version: '1.0.0', agents: ['claude'], ...(improvement && { improvement }), ...(jev !== undefined && { jev }),
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'ds-ship', 'ds-before-ship', 'hb-project-shape'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: path.join(repoRoot, 'components/policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(repoRoot, 'components/workflows') } },
      // The stand-in skills, as jev-build.test.mjs has them: the real ponytail comes from a git snapshot the tests may not reach.
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  return dir;
}

test('hb build refuses an unknown improvement value and a release carries improvement and jev', async () => {
  const sometimes = fixture({ retrospective: 'sometimes' });
  await assert.rejects(buildRelease(sometimes, { outDir: path.join(sometimes, 'out') }), { message: 'harness.json: improvement.retrospective must be off, blocked-only or always' });
  const github = fixture({ file_to: 'github' });
  await assert.rejects(buildRelease(github, { outDir: path.join(github, 'out') }), { message: 'harness.json: improvement.file_to must be project, upstream, both or split' });
  const oddSuggestions = fixture({ suggestions: 'sometimes' });
  await assert.rejects(buildRelease(oddSuggestions, { outDir: path.join(oddSuggestions, 'out') }), { message: 'harness.json: improvement.suggestions must be file or keep' });
  const ok = fixture({ retrospective: 'always', file_to: 'both' }, true);
  const built = await buildRelease(ok, { outDir: path.join(ok, 'out') });
  const release = JSON.parse(fs.readFileSync(path.join(built.dir, 'release.json'), 'utf8'));
  assert.deepEqual(release.improvement, { retrospective: 'always', file_to: 'both' });
  assert.equal(release.jev, true);
  const plain = fixture();
  const none = JSON.parse(fs.readFileSync(path.join((await buildRelease(plain, { outDir: path.join(plain, 'out') })).dir, 'release.json'), 'utf8'));
  assert.equal(none.improvement, null);
  assert.equal(none.jev, false);
});

test('a rebuild of the same version with another improvement setting is refused, and the built release keeps its setting', async () => {
  const dir = fixture({ retrospective: 'always' });
  const out = path.join(dir, 'out');
  const first = await buildRelease(dir, { outDir: out });
  assert.equal(first.unchanged, false);
  assert.equal((await buildRelease(dir, { outDir: out })).unchanged, true, 'the same setting rebuilds as unchanged');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'));
  writeJson(path.join(dir, 'harness.json'), { ...manifest, improvement: { retrospective: 'off', file_to: 'project' } });
  await assert.rejects(buildRelease(dir, { outDir: out }), { message: /already exists with a different improvement or jev setting; bump the version/ });
  const kept = JSON.parse(fs.readFileSync(path.join(first.dir, 'release.json'), 'utf8'));
  assert.equal(kept.improvement.retrospective, 'always');
});

test('a release that differs only by its improvement setting has another content hash, so upgrade and recovery see the change', async () => {
  const dir = fixture({ retrospective: 'always' });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'));
  const content = (r) => JSON.parse(fs.readFileSync(path.join(r.dir, 'release.json'), 'utf8')).content;
  // Recovery builds with recovery: true, as upgrade's up-to-date probe and recoverRelease do; each compares content only.
  const always = await buildRelease(dir, { outDir: path.join(dir, 'always'), recovery: true });
  writeJson(path.join(dir, 'harness.json'), { ...manifest, improvement: { retrospective: 'off', file_to: 'project' } });
  const off = await buildRelease(dir, { outDir: path.join(dir, 'off'), recovery: true });
  assert.notEqual(content(off), content(always));
  // The setting itself is in the release's hashed files, where the content hash reads it.
  assert.equal(JSON.parse(fs.readFileSync(path.join(off.dir, 'harness-settings.json'), 'utf8')).improvement.retrospective, 'off');
});

test('causes are normalized and safe as file names', () => {
  assert.equal(normalizeCause('Request too large (2 MB)!'), 'request-too-large-n-mb');
  assert.equal(normalizeCause('review-r12'), 'review-rnn');
  assert.equal(normalizeCause('x'.repeat(200)).length, 120);
  assert.equal(safeCause('slow-step:hornbook-task:implement'), 'slow-step-hornbook-task-implement');
});

test('the final-gate detector fires only for a failed final gate', () => {
  const p = project();
  const found = detect(gateFailed(p, 'r1'));
  assert.deepEqual(found.map((f) => [f.cause, f.detail]), [['final-gate-failed', 'checks failed: npm test']]);
  for (const state of ['completed', 'skipped']) assert.deepEqual(detect(record(p, 'r2', { nodes: { 'final-gate': state } })), []);
});

test('a failed node error naming a provider limit, rate limit, content filter or cost cap is filed instead of the final gate', () => {
  const p = project();
  for (const [cls, error] of [
    ['provider-limit', "Node 'review-r1' failed: provider reported unknown: usage or credit limit reached"],
    ['rate-limit', "Node 'review-r1' failed: provider reported unknown: 429 Too Many Requests"],
    ['content-filter', "Node 'review-r1' failed: provider reported unknown: API Error: 400 Content Exists Risk"],
    ['cost-cap', "Node 'review-r1' exceeded cost cap of $15.00."],
  ]) {
    const found = detect({ ...gateFailed(p, `p-${cls}`), nodeErrors: { 'review-r1': error } });
    assert.deepEqual(found.map((f) => f.cause), [`provider-error:${cls}`]);
    assert.equal(found[0].detector, 'provider-error');
  }
  // A failed final gate with no provider error in a failed node keeps its own cause.
  assert.deepEqual(detect({ ...gateFailed(p, 'genuine'), nodeErrors: { 'review-r1': "Node 'review-r1' failed: a harness problem" } }).map((f) => f.cause), ['final-gate-failed']);
  assert.deepEqual(detect(gateFailed(p, 'no-errors')).map((f) => f.cause), ['final-gate-failed']);
});

test('the review-cycle detector fires only when every configured round completed and the cycle then failed', () => {
  const p = project();
  const rounds = Object.fromEntries(Array.from({ length: REVIEW_ROUNDS }, (_, i) => [`review-r${i + 1}`, 'completed']));
  const cycle = { ...rounds, 'review-cycle': 'failed' };
  assert.deepEqual(detect(record(p, 'r1', { nodes: cycle })).map((f) => f.cause), ['review-cycle-limit']);
  assert.deepEqual(detect(record(p, 'r2', { nodes: { ...cycle, 'review-cycle': 'completed' } })), []);
  // A failed cycle without every round completed failed for another reason: a missing, failed or skipped round.
  const last = `review-r${REVIEW_ROUNDS}`;
  const missing = Object.fromEntries(Object.entries(cycle).filter(([node]) => node !== last));
  for (const nodes of [missing, { ...cycle, [last]: 'failed' }, { ...cycle, 'review-r1': 'skipped' }]) {
    assert.deepEqual(detect(record(p, 'r3', { nodes })), []);
  }
  assert.deepEqual(detect(record(p, 'r4', { workflow: 'hornbook-groom', nodes: cycle })), []);
});

test('REVIEW_ROUNDS is the review cycle limit in the hornbook-task workflow source', () => {
  const source = fs.readFileSync(path.join(repoRoot, 'components/workflows/hornbook-task/hornbook-task.yaml'), 'utf8');
  assert.equal(Number(source.match(/id: review-cycle[\s\S]*?hb_rounds:\s*\n\s*max:\s*(\d+)/)?.[1]), REVIEW_ROUNDS);
});

test('the Jev fallback detector reads jev/route.json by cause', () => {
  const p = project();
  const route = (run, text) => {
    const r = record(p, run);
    if (text !== undefined) { fs.mkdirSync(path.join(r.artifacts, 'jev')); fs.writeFileSync(path.join(r.artifacts, 'jev/route.json'), text); }
    return detect(r).map((f) => f.cause);
  };
  assert.deepEqual(route('a', JSON.stringify({ route: 'agent', cause: 'request too large' })), ['jev-fallback:request-too-large']);
  assert.deepEqual(route('b', JSON.stringify({ route: 'jev', model: 'jev-1' })), []);
  assert.deepEqual(route('c'), []);
  assert.deepEqual(route('d', '{not json'), []);
});

function stepHistory(p, nodes, { past = 3, durationMs = 10 * MIN, inputTokens = 200_000 } = {}) {
  const rows = nodes.flatMap((node) => Array.from({ length: past }, (_, i) => ({
    run: `old-${i}`, workflow: 'hornbook-task', node, durationMs, inputTokens, at: `2026-11-0${i + 1}T00:00:00.000Z`,
  })));
  fs.writeFileSync(path.join(p, '.harness/steps.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

const reported = (node, input, cacheRead) => ({ node, state: 'completed', use: 'reported', input, cacheRead, nonCached: input - cacheRead, output: 10 });

function slow(steps, options) {
  const p = project();
  stepHistory(p, ['implement'], options);
  const r = record(p, 'now', { verdict: 'passed', stepUsage: { implement: { ...steps, at: '2026-11-05T00:00:00.000Z' } } });
  const out = afterRun(p, { record: r, runTask: runner() });
  return out.findings.map((f) => f.cause);
}

test('the slow-step detector compares duration with the median of earlier steps, with a 15-minute floor', () => {
  const cause = 'slow-step:hornbook-task:implement';
  assert.deepEqual(slow({ durationMs: 40 * MIN, inputTokens: 200_000 }), [cause]);
  assert.deepEqual(slow({ durationMs: 20 * MIN, inputTokens: 200_000 }), []);
  assert.deepEqual(slow({ durationMs: 40 * MIN, inputTokens: 200_000 }, { past: 2 }), []);
  assert.deepEqual(slow({ durationMs: 10 * MIN, inputTokens: 200_000 }, { durationMs: 2 * MIN }), []);
});

test('the slow-step detector compares input tokens with a 1,000,000-token floor', () => {
  assert.deepEqual(slow({ durationMs: 10 * MIN, inputTokens: 3_000_000 }), ['slow-step:hornbook-task:implement']);
  assert.deepEqual(slow({ durationMs: 10 * MIN, inputTokens: 900_000 }), []);
  const node = 'review-r2';
  const detail = (extra = {}) => {
    const [finding] = detect({ workflow: 'hornbook-task', run: 'now', stepUsage: { [node]: { inputTokens: 3_000_000 } }, ...extra }, {
      history(workflow, step) {
        assert.deepEqual([workflow, step], ['hornbook-task', node]);
        return [100_000, 200_000, 300_000].map((inputTokens) => ({ inputTokens }));
      },
    });
    assert.equal(finding.cause, 'slow-step:hornbook-task:review-rn');
    assert.match(finding.detail, /review-r2.*3000000 input tokens against a median of 200000/);
    return finding.detail;
  };
  const failed = { node, state: 'failed', attempt: 'first', durationMs: MIN };
  const done = { node, state: 'completed', startedAt: '2026-11-05T10:00:00Z', durationMs: 0 };
  const stepTimings = [failed, { ...failed, durationMs: 2 * MIN }, done, { ...done }, { ...done, node: 'review-r1' },
    { ...failed, attempt: 'invalid', durationMs: -1 }, { node, durationMs: MIN }];
  const row = reported(node, 3_000_000, 2_900_000);
  const fresh = reported(node, 3_000_000, 0);
  const tokens = (...nodes) => ({ run: { input: 3_000_000, cacheRead: 123 }, nodes: [{ ...row, node: 'review-r1' }, ...nodes] });
  assert.match(detail({ tokens: tokens(row), stepTimings }), /Cached 2900000, uncached 100000\. Recorded attempts 2\./);
  assert.match(detail({ tokens: tokens(fresh) }), /Cached 0, uncached 3000000\./);
  assert.match(detail(), /Cached unknown, uncached unknown\. Recorded attempts unknown\. Requested unknown, resolved unknown, effort unknown\./);
  for (const partial of [tokens(), tokens(row, fresh), tokens({ ...row, use: 'unknown' }), tokens({ ...row, state: 'failed' }),
    tokens({ ...row, cacheRead: null }), tokens(reported(node, 4_000_000, 1)), tokens(reported(node, 3_000_000, 3_000_001))]) {
    assert.match(detail({ tokens: partial, bindings: { [node]: { requestedModel: 'alias', effort: 'low' } } }),
      /Cached unknown, uncached unknown\. Recorded attempts unknown\. Requested alias, resolved unknown, effort low\./);
  }
  assert.doesNotMatch(detail({ run: 'invalid;command' }), /archon workflow get|invalid/);
  assert.doesNotMatch(detail({ run: 'invalid/run:1' }), /archon workflow get|invalid/);
  const unsafe = { provider: 'pi', requestedModel: 'openai/../private-file', resolvedModel: 'openai/token:private-key' };
  assert.match(detail({ bindings: { [node]: unsafe } }), /Requested unknown, resolved unknown/);
});

// The title of the slow-step finding of one step whose three earlier runs all had the usual figures.
function slowTitle(step, usage, usual, workflow = 'hornbook-task') {
  const [finding] = detect({ workflow, run: 'now', stepUsage: { [step]: usage } }, { history: () => [usual, usual, usual] });
  return finding.title;
}

test('the title of a slow step says whether time or reading grew, how many times and against what', () => {
  const usual = { durationMs: 10 * MIN, inputTokens: 1_000_000 };
  const title = (usage, before = usual) => slowTitle('implement', usage, before);
  const rows = [
    // Slow, heavy, and both: the larger factor is named, and the time when the two are equal.
    [{ durationMs: 40 * MIN, inputTokens: 1_000_000 }, usual, 'Building a task took 4 times as long as usual (40 min, usually 10)'],
    [{ durationMs: 10 * MIN, inputTokens: 3_000_000 }, usual, 'Building a task read 3 times as many tokens as usual (3 million, usually 1 million)'],
    [{ durationMs: 40 * MIN, inputTokens: 5_500_000 }, usual, 'Building a task read 5.5 times as many tokens as usual (5.5 million, usually 1 million)'],
    [{ durationMs: 60 * MIN, inputTokens: 5_500_000 }, usual, 'Building a task took 6 times as long as usual (60 min, usually 10)'],
    [{ durationMs: 40 * MIN, inputTokens: 4_000_000 }, usual, 'Building a task took 4 times as long as usual (40 min, usually 10)'],
    // A whole number from 10 on and one decimal below; a usual figure that is very small still reads as a figure.
    [{ durationMs: 31 * MIN }, { durationMs: 2.5 * MIN }, 'Building a task took 12 times as long as usual (31 min, usually 2.5)'],
    [{ durationMs: 15 * MIN }, { durationMs: 2000 }, 'Building a task took 450 times as long as usual (15 min, usually under 0.1)'],
    [{ inputTokens: 1_500_000 }, { inputTokens: 200_000 }, 'Building a task read 7.5 times as many tokens as usual (1.5 million, usually 200,000)'],
  ];
  assert.deepEqual(rows.map(([usage, before]) => title(usage, before)), rows.map(([, , expected]) => expected));
  assert.doesNotMatch(title({ inputTokens: 1_500_000 }, { inputTokens: 0 }), /Infinity|NaN/);
});

test('no two steps share a title, and a step without a plain name shows its technical one', () => {
  // The same step under the old workflow name, in another workflow and in two rounds: each is a step of its own.
  const steps = [...Object.keys(STEP_NAMES), 'harness-task/implement', 'hornbook-recheck/review', 'hornbook-task/review-r1', 'hornbook-task/review-r2'];
  const titles = Object.fromEntries(steps.map((key) => {
    const [workflow, step] = key.split('/');
    return [key, slowTitle(step, { durationMs: 40 * MIN }, { durationMs: 10 * MIN }, workflow)];
  }));
  assert.equal(new Set(Object.values(titles)).size, steps.length, JSON.stringify(titles, null, 2));
  const grew = 'took 4 times as long as usual (40 min, usually 10)';
  for (const [key, name] of Object.entries(STEP_NAMES)) assert.equal(titles[key], `${name} ${grew}`);
  assert.equal(titles['hornbook-recheck/review'], `Step review of hornbook-recheck ${grew}`);
  assert.equal(titles['hornbook-task/review-r2'], `Reviewing a task in round 2 ${grew}`);
  // A renamed step would lose its plain name without a word, so every name belongs to a step of a shipped workflow.
  for (const key of Object.keys(STEP_NAMES)) {
    const [workflow, step] = key.split('/');
    assert.match(fs.readFileSync(path.join(repoRoot, `components/workflows/${workflow}/${workflow}.yaml`), 'utf8'), new RegExp(`^\\s*- id: ${step}$`, 'm'), key);
  }
});

test('a median needs three earlier measurements of its own kind: a row missing a measure does not count toward the other', () => {
  const sparse = (rows, steps) => {
    const p = project();
    fs.writeFileSync(path.join(p, '.harness/steps.jsonl'), rows.map((r, i) => `${JSON.stringify({ run: `old-${i}`, workflow: 'hornbook-task', node: 'implement', at: `2026-11-0${i + 1}T00:00:00.000Z`, ...r })}\n`).join(''));
    const r = record(p, 'now', { verdict: 'passed', stepUsage: { implement: { ...steps, at: '2026-11-05T00:00:00.000Z' } } });
    return afterRun(p, { record: r, runTask: runner() }).findings.map((f) => f.cause);
  };
  // One earlier duration is no median, so a 15-minute step is not slow.
  assert.deepEqual(sparse([{ durationMs: MIN, inputTokens: 200_000 }, { durationMs: null, inputTokens: 200_000 }, { durationMs: null, inputTokens: 200_000 }],
    { durationMs: 900_000, inputTokens: 200_000 }), []);
  // One earlier token count is no median, so a 3,000,000-token step is not heavy.
  assert.deepEqual(sparse([{ durationMs: 10 * MIN, inputTokens: 200_000 }, { durationMs: 10 * MIN, inputTokens: null }, { durationMs: 10 * MIN, inputTokens: null }],
    { durationMs: 10 * MIN, inputTokens: 3_000_000 }), []);
});

test('history excludes the run itself and steps that started after it, whatever order they were indexed in', () => {
  const p = project();
  const row = (run, at, durationMs = 10 * MIN) => ({ run, workflow: 'hornbook-task', node: 'implement', durationMs, inputTokens: 1, at });
  // A newer run was checked first; the older run checked later must not count it.
  const rows = [row('newer', '2026-11-04T00:00:00.000Z', 100 * MIN), row('a', '2026-11-01T00:00:00.000Z'), row('old', '2026-11-03T00:00:00.000Z', 40 * MIN), row('b', '2026-11-02T00:00:00.000Z')];
  fs.writeFileSync(path.join(p, '.harness/steps.jsonl'), rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
  assert.deepEqual(history(p, 'hornbook-task', 'implement', 'old').map((e) => e.run), ['a', 'b']);
  assert.deepEqual(history(p, 'hornbook-task', 'implement', 'newer').map((e) => e.run), ['a', 'b', 'old']);
  assert.deepEqual(history(p, 'harness-task', 'implement', 'newer').map((e) => e.run), ['a', 'b', 'old']);
  assert.ok(!history(p, 'hornbook-task', 'implement', 'unknown').some((e) => e.run === 'unknown'));
});

test('history is empty when the run has no start time of its own step, so no step counts as earlier', () => {
  const p = project();
  const row = (run, at) => ({ run, workflow: 'hornbook-task', node: 'implement', durationMs: 10 * MIN, inputTokens: 1, at });
  fs.writeFileSync(path.join(p, '.harness/steps.jsonl'), [row('a', '2026-11-01T00:00:00.000Z'), row('own', null)].map((r) => `${JSON.stringify(r)}\n`).join(''));
  assert.deepEqual(history(p, 'hornbook-task', 'implement', 'own'), []);
  assert.deepEqual(history(p, 'hornbook-task', 'implement', 'unknown'), []);
});

test('a cause seen in two runs is filed once; a third run reports it already open', () => {
  const p = project();
  const task = runner();
  const first = afterRun(p, { record: gateFailed(p, 'run-1', { jev: true }), runTask: task });
  assert.equal(task.calls.length, 0);
  assert.deepEqual(first.filed, []);
  const second = afterRun(p, { record: gateFailed(p, 'run-2', { jev: true }), runTask: task });
  assert.equal(task.calls.length, 1);
  const args = task.calls[0];
  const at = (k) => args[args.indexOf(k) + 1];
  assert.equal(args[0], 'improvement');
  assert.equal(at('--cause'), 'final-gate-failed');
  assert.equal(at('--run'), 'run-1,run-2');
  assert.equal(at('--as'), 'hb:retrospective');
  assert.ok(args.includes('--json') && args.includes('--judge'));
  const body = fs.readFileSync(at('--body'), 'utf8').trim().split('\n');
  assert.match(body[0], /^[^.]+\. [^.]+\.$/);
  assert.ok(body.some((l) => l.startsWith('- run-1 2026-11-05 ')) && body.some((l) => l.startsWith('- run-2 2026-11-05 ')));
  assert.equal(body.at(-1), 'Cause: final-gate-failed');
  assert.deepEqual(second.filed, [{ cause: 'final-gate-failed', task: 'DH-101' }]);
  const saved = JSON.parse(fs.readFileSync(path.join(p, 'artifacts/run-2/retrospective.json'), 'utf8'));
  assert.deepEqual(saved.findings.map((f) => f.cause), ['final-gate-failed']);
  assert.deepEqual(saved.filed, [{ cause: 'final-gate-failed', task: 'DH-101' }]);
  assert.equal(lines(p, 'friction.jsonl').filter((e) => e.kind === 'filed').length, 1);
  const third = afterRun(p, { record: gateFailed(p, 'run-3'), runTask: task });
  assert.equal(task.calls.length, 1);
  assert.deepEqual(third.alreadyOpen, [{ cause: 'final-gate-failed', task: 'DH-101' }]);
  assert.match(third.line, /already open as DH-101/);

  // The title of a slow step carries its figures, so a later run has another title: the cause still finds the open idea.
  const steps = project();
  stepHistory(steps, ['implement']);
  const again = runner();
  const [, filing, later] = [40, 50, 60].map((min, i) => afterRun(steps, { runTask: again, record: record(steps, `slow-${i}`, {
    stepUsage: { implement: { durationMs: min * MIN, inputTokens: 200_000 } }, startedAt: `2026-11-05T1${i}:00:00.000Z` }) }));
  const cause = 'slow-step:hornbook-task:implement';
  assert.deepEqual(filing.filed, [{ cause, task: 'DH-101' }]);
  assert.notEqual(later.findings[0].title, filing.findings[0].title);
  assert.equal(again.calls.length, 1);
  assert.deepEqual([later.filed, later.alreadyOpen], [[], [{ cause, task: 'DH-101' }]]);
});

test('without jev the call has no --judge; a Jev fallback is recorded and later runs still report the idea open', () => {
  const p = project();
  const jevFallbackCause = 'Jev model mismatch: expected jev-1.16.0, reported jev-1.14.0';
  const task = runner(() => ({ filed: true, task: 'DH-7', jevFallback: 'jev-fallback', jevFallbackCause }));
  afterRun(p, { record: gateFailed(p, 'a'), runTask: task });
  const second = afterRun(p, { record: gateFailed(p, 'b'), runTask: task });
  assert.equal(second.filed[0].jevFallbackCause, jevFallbackCause);
  assert.ok(second.line.includes(jevFallbackCause));
  assert.ok(!task.calls[0].includes('--judge'));
  const judged = lines(p, 'friction.jsonl').filter((e) => e.kind === 'judged');
  assert.deepEqual(judged.map((e) => e.detail), ['jev-fallback:retrospective']);
  const third = afterRun(p, { record: gateFailed(p, 'c'), runTask: task });
  assert.equal(task.calls.length, 1);
  assert.deepEqual(third.alreadyOpen, [{ cause: 'final-gate-failed', task: 'DH-7' }]);
});

test('a task judgement suppresses the cause; a duplicate answer records the open task', () => {
  const p = project();
  const judged = runner(() => ({ filed: false, reason: 'judged-task', task: 'DH-3' }));
  afterRun(p, { record: gateFailed(p, 'a'), runTask: judged });
  afterRun(p, { record: gateFailed(p, 'b'), runTask: judged });
  afterRun(p, { record: gateFailed(p, 'c'), runTask: judged });
  assert.equal(judged.calls.length, 1);
  assert.deepEqual(lines(p, 'friction.jsonl').filter((e) => e.kind === 'judged').map((e) => e.detail), ['task:DH-3']);
  const q = project();
  const dup = runner(() => ({ filed: false, reason: 'duplicate', task: 'DH-9' }));
  afterRun(q, { record: gateFailed(q, 'a'), runTask: dup });
  const out = afterRun(q, { record: gateFailed(q, 'b'), runTask: dup });
  assert.deepEqual(out.alreadyOpen, [{ cause: 'final-gate-failed', task: 'DH-9' }]);
  assert.deepEqual(lines(q, 'friction.jsonl').filter((e) => e.kind === 'filed').map((e) => e.evidence), ['DH-9']);
});

test('a cause that another process is judging is busy: nothing is recorded and the task runner is called once', () => {
  const p = project();
  twoRuns(p);
  const task = runner(() => ({ filed: false, reason: 'judging' }));
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: task }), { filed: [], alreadyOpen: [], upstream: [], busy: ['final-gate-failed'], errors: [] });
  assert.equal(task.calls.length, 1);
  assert.deepEqual(lines(p, 'friction.jsonl').filter((e) => e.kind !== 'run'), []);
});

test('the event store skips repeats and counts only run and refusal evidence', () => {
  const p = project();
  const e = { kind: 'run', cause: 'c', evidence: 'r1', at: 'x', detail: 'd' };
  appendFriction(p, [e, e, { ...e, kind: 'judged', evidence: 'c' }]);
  appendFriction(p, [e]);
  assert.equal(readFriction(p).length, 2);
  const g = groups(readFriction(p)).get('c');
  assert.equal(g.evidence.length, 1);
  assert.equal(g.judged.kind, 'judged');
});

test('off writes nothing; blocked-only keeps steps but looks only at blocked runs; always looks at every run', () => {
  const steps = { implement: { durationMs: MIN, inputTokens: 1 } };
  const files = (p) => ['steps.jsonl', 'friction.jsonl'].filter((f) => fs.existsSync(path.join(p, '.harness', f)));
  const off = project();
  const r0 = gateFailed(off, 'r', { mode: 'off', stepUsage: steps });
  assert.equal(afterRun(off, { record: r0, runTask: runner() }).skipped, 'off');
  assert.deepEqual(files(off), []);
  assert.ok(!fs.existsSync(path.join(r0.artifacts, 'retrospective.json')));
  const only = project();
  const passed = record(only, 'p', { verdict: 'passed', mode: 'blocked-only', stepUsage: steps });
  assert.equal(afterRun(only, { record: passed, runTask: runner() }).skipped, 'passed');
  assert.deepEqual(files(only), ['steps.jsonl']);
  assert.ok(!fs.existsSync(path.join(passed.artifacts, 'retrospective.json')));
  const blocked = gateFailed(only, 'b', { mode: 'blocked-only', stepUsage: steps });
  afterRun(only, { record: blocked, runTask: runner() });
  assert.ok(fs.existsSync(path.join(blocked.artifacts, 'retrospective.json')));
  const always = project();
  const ok = record(always, 'p', { verdict: 'passed', mode: 'always', stepUsage: steps });
  const out = afterRun(always, { record: ok, runTask: runner() });
  assert.match(out.line, /^retrospective: 0 finding\(s\)$/);
  assert.ok(fs.existsSync(path.join(ok.artifacts, 'retrospective.json')));
});

test('a paused or still active run writes nothing until it finishes', () => {
  const p = project();
  const steps = { implement: { durationMs: MIN, inputTokens: 1 } };
  for (const status of ['paused', 'running']) {
    const r = gateFailed(p, 'r', { status, verdict: status === 'paused' ? 'paused' : 'blocked', stepUsage: steps });
    assert.equal(afterRun(p, { record: r, runTask: runner() }).skipped, status);
    assert.ok(!fs.existsSync(path.join(p, '.harness/steps.jsonl')));
    assert.ok(!fs.existsSync(path.join(r.artifacts, 'retrospective.json')));
  }
  const done = gateFailed(p, 'r', { stepUsage: { implement: { durationMs: 2 * MIN, inputTokens: 1 }, verify: { durationMs: MIN, inputTokens: 1 } } });
  afterRun(p, { record: done, runTask: runner() });
  assert.deepEqual(lines(p, 'steps.jsonl').map((e) => [e.node, e.durationMs]), [['implement', 2 * MIN], ['verify', MIN]]);
  assert.deepEqual(lines(p, 'friction.jsonl').map((e) => e.evidence), ['r']);
});

test('a failing task runner or a broken record never throws and reports retrospective: failed', () => {
  const p = project();
  const boom = runner(() => { throw new Error('task improvement: exit 1'); });
  afterRun(p, { record: gateFailed(p, 'a'), runTask: boom });
  const out = afterRun(p, { record: gateFailed(p, 'b'), runTask: boom });
  assert.match(out.line, /^retrospective: failed: final-gate-failed: task improvement: exit 1/);
  assert.deepEqual(lines(p, 'friction.jsonl').filter((e) => e.kind === 'filed'), []);
  assert.match(afterRunOnly(p, { record: { ...gateFailed(p, 'c'), stepUsage: 5, nodes: null, get workflow() { throw new Error('bad record'); } }, runTask: boom }).line, /^retrospective: failed: bad record/);
});

test('with file_to upstream two qualifying runs write one draft and call no task runner', () => {
  const p = project();
  const task = runner();
  const draft = path.join(p, '.harness/upstream/final-gate-failed.md');
  assert.deepEqual(afterRun(p, { record: gateFailed(p, 'a', { file_to: 'upstream' }), runTask: task }).upstream, []);
  assert.ok(!fs.existsSync(draft));
  const second = afterRun(p, { record: gateFailed(p, 'b', { file_to: 'upstream' }), runTask: task });
  assert.deepEqual(second.upstream, [draft]);
  assert.match(second.line, /upstream draft /);
  const text = fs.readFileSync(draft, 'utf8');
  for (const h of ['# The final gate of a run failed', '## Summary', '## Evidence', '## Minimal reproduction']) assert.ok(text.includes(h), h);
  assert.ok(text.includes('- a 2026-11-05') && text.includes('- b 2026-11-05'));
  afterRun(p, { record: gateFailed(p, 'c', { file_to: 'upstream' }), runTask: task });
  assert.equal(fs.readFileSync(draft, 'utf8'), text);
  assert.equal(task.calls.length, 0);
  const slug = project();
  const r = record(slug, 'a', { file_to: 'upstream' });
  fs.mkdirSync(path.join(r.artifacts, 'jev'));
  fs.writeFileSync(path.join(r.artifacts, 'jev/route.json'), JSON.stringify({ route: 'agent', cause: 'timeout' }));
  appendFriction(slug, [{ kind: 'run', cause: 'jev-fallback:timeout', evidence: 'older', at: 'x', detail: 'timeout' }]);
  afterRun(slug, { record: r, runTask: task });
  assert.ok(fs.existsSync(path.join(slug, '.harness/upstream/jev-fallback-timeout.md')));
});

test('both drafts and files; project writes no draft', () => {
  const both = project();
  const task = runner();
  afterRun(both, { record: gateFailed(both, 'a', { file_to: 'both' }), runTask: task });
  const out = afterRun(both, { record: gateFailed(both, 'b', { file_to: 'both' }), runTask: task });
  assert.equal(task.calls.length, 1);
  assert.equal(out.upstream.length, 1);
  const only = project();
  afterRun(only, { record: gateFailed(only, 'a'), runTask: task });
  afterRun(only, { record: gateFailed(only, 'b'), runTask: task });
  assert.ok(!fs.existsSync(path.join(only, '.harness/upstream')));

  const reviews = project();
  stepHistory(reviews, ['review-r1', 'review-r2']);
  const file = runner();
  const review = (run, rows, resolvedModel, effort) => {
    const stepUsage = Object.fromEntries(rows.map(({ node, input }) => [node, { inputTokens: input }]));
    const r = record(reviews, run, { file_to: 'both', stepUsage, startedAt: `2026-11-0${run}T00:00:00Z` });
    r.tokens = { nodes: rows };
    r.bindings = { 'review-r1': { requestedModel: 'alias', resolvedModel, effort } };
    const result = afterRun(reviews, { record: r, runTask: file });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(r.artifacts, 'retrospective.json'))).findings, result.findings);
    return result;
  };
  const cause = 'slow-step:hornbook-task:review-rn';
  const first = review('4', [reported('review-r1', 1_000_000, 100), reported('review-r2', 2_000_000, 200)], 'model-1', 'high');
  assert.deepEqual(first.findings.map((f) => f.cause), [cause, cause]);
  assert.deepEqual(groups(readFriction(reviews)).get(cause).evidence.map((e) => e.evidence), ['4']);
  assert.deepEqual(first.upstream, []);
  assert.equal(file.calls.length, 0);
  const second = review('5', [reported('review-r1', 3_000_000, 300)], 'model-2', 'low');
  assert.deepEqual(second.findings.map((f) => f.cause), [cause]);
  assert.equal(file.calls.length, 1);
  const [args] = file.calls;
  assert.equal(args[args.indexOf('--run') + 1], '4,5');
  const events = readFriction(reviews).filter((e) => e.kind === 'run');
  assert.deepEqual(events.map((e) => e.evidence), ['4', '5']);
  const [a, b, c] = [...first.findings, ...second.findings].map((f) => f.detail);
  assert.match(a, /review-r1.*1000000 input tokens against a median of 200000.*Cached 100, uncached 999900.*Requested alias, resolved model-1, effort high/);
  assert.match(b, /review-r2.*2000000 input tokens against a median of 200000.*Cached 200, uncached 1999800.*Requested unknown, resolved unknown, effort unknown/);
  assert.match(c, /review-r1.*3000000 input tokens against a median of 200000.*Cached 300, uncached 2999700.*Requested alias, resolved model-2, effort low/);
  for (const [event, details] of [[events[0], [a, b]], [events[1], [c]]]) {
    for (const text of details) {
      assert.ok(text.includes(`archon workflow get ${event.evidence} --verbose --json`));
      assert.ok(event.detail.includes(text));
    }
    for (const dest of [args[args.indexOf('--body') + 1], second.upstream[0]]) {
      assert.ok(fs.readFileSync(dest, 'utf8').includes(`- ${event.evidence} 2026-11-0${event.evidence} ${event.detail}`));
    }
  }
  const pi = { provider: 'pi', requestedModel: 'openai/gpt-6.2-sol', resolvedModel: 'openai/gpt-6.2-sol:v2', effort: 'xhigh' };
  const [finding] = detect({ workflow: 'hornbook-task', run: '5', bindings: { 'review-r1': pi },
    stepUsage: { 'review-r1': { inputTokens: 3_000_000 } } }, { history: (wf, node) => history(reviews, wf, node, '5') });
  assert.match(finding.detail, /Requested openai\/gpt-6\.2-sol, resolved openai\/gpt-6\.2-sol:v2, effort xhigh/);
});

// The claim files of the final-gate-failed cause. A claim holds its owner's pid; see fileImprovements.
const claimFor = (p, n) => path.join(p, '.harness/retrospective', `final-gate-failed.${n}.claim`);
const claimOf = (pid) => JSON.stringify({ pid, at: '2026-11-05T10:00:00.000Z' });
const gateFinding = { cause: 'final-gate-failed', title: 'The final gate of a run failed', summary: 'A run ended with its final gate failed.', repro: 'Run a final gate that fails.' };
const always = { retrospective: 'always', file_to: 'project' };
const DEAD = spawnSync(process.execPath, ['-e', '0'], { windowsHide: true }).pid;
// Two runs with the cause: the evidence that makes it file.
function twoRuns(p) {
  appendFriction(p, [{ kind: 'run', cause: 'final-gate-failed', evidence: 'a', at: 'x', detail: 'd' }, { kind: 'run', cause: 'final-gate-failed', evidence: 'b', at: 'y', detail: 'd' }]);
}
function holdClaim(p, n, text) {
  fs.mkdirSync(path.dirname(claimFor(p, n)), { recursive: true });
  fs.writeFileSync(claimFor(p, n), text);
  return claimFor(p, n);
}
const filed = (task) => ({ filed: [{ cause: 'final-gate-failed', task }], alreadyOpen: [], upstream: [], busy: [], errors: [] });

test('a live claim holder is never displaced: the cause is busy, nothing is filed, and the claim is untouched', () => {
  const p = project();
  twoRuns(p);
  const claim = holdClaim(p, 1, claimOf(process.ppid));
  const task = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }), { filed: [], alreadyOpen: [], upstream: [], busy: ['final-gate-failed'], errors: [] });
  assert.equal(task.calls.length, 0);
  assert.equal(fs.readFileSync(claim, 'utf8'), claimOf(process.ppid));
  assert.equal(fs.existsSync(claimFor(p, 2)), false);
});

test('a replacement claim that another process takes after the scan is kept: the racing filing reports busy and calls nothing', () => {
  const p = project();
  twoRuns(p);
  const task = runner();
  // The rival takes claim 1 between this process reading the newest claim and creating its own.
  const res = fileImprovements(p, { findings: [gateFinding], config: always, runTask: task, beforeClaim: () => holdClaim(p, 1, claimOf(process.ppid)) });
  assert.deepEqual(res.busy, ['final-gate-failed']);
  assert.equal(task.calls.length, 0);
  assert.equal(fs.readFileSync(claimFor(p, 1), 'utf8'), claimOf(process.ppid));
});

test('a claim whose owner has exited, or that cannot be read, is taken over; the takeover still asks Jev', () => {
  for (const text of [claimOf(DEAD), 'not a claim']) {
    const p = project();
    twoRuns(p);
    const old = holdClaim(p, 1, text);
    const task = runner();
    const res = fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: task });
    assert.deepEqual(res, filed('DH-101'), text);
    assert.ok(task.calls[0].includes('--judge'), text);
    assert.equal(fs.readFileSync(old, 'utf8'), text, text);
    assert.equal(fs.existsSync(claimFor(p, 2)), true, text);
  }
});

test('a live holder keeps its claim however old the claim is: a holder still in a long Jev call is never taken over', () => {
  const p = project();
  twoRuns(p);
  // This test's parent is alive with the start time the claim records; the claim's time is years old, and that alone decides nothing.
  const start = processStart(process.ppid);
  assert.ok(start, 'this platform reads process start times');
  const text = JSON.stringify({ pid: process.ppid, start, at: '2020-01-01T00:00:00.000Z' });
  const claim = holdClaim(p, 1, text);
  const task = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }).busy, ['final-gate-failed']);
  assert.equal(task.calls.length, 0);
  assert.equal(fs.readFileSync(claim, 'utf8'), text);
  assert.equal(fs.existsSync(claimFor(p, 2)), false);
});

test('Linux live claim stays busy when wall-derived start text changes', { skip: process.platform !== 'linux' }, () => {
  const p = project();
  twoRuns(p);
  const stat = fs.readFileSync(`/proc/${process.ppid}/stat`, 'utf8');
  const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  const boot = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
  const identity = `linux:${boot}:${ticks}`;
  const claim = holdClaim(p, 1, JSON.stringify({ pid: process.ppid, start: 'changed wall text', identity }));
  const task = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }).busy, ['final-gate-failed']);
  assert.equal(task.calls.length, 0);
  assert.equal(fs.existsSync(claimFor(p, 2)), false);
  assert.equal(JSON.parse(fs.readFileSync(claim, 'utf8')).identity, identity);
});

test('Linux legacy or unreadable live identity remains busy', { skip: process.platform !== 'linux' }, () => {
  for (const identity of [undefined, null, 'unreadable']) {
    const p = project();
    twoRuns(p);
    holdClaim(p, 1, JSON.stringify({ pid: process.ppid, start: 'old wall text', identity }));
    const task = runner();
    assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }).busy, ['final-gate-failed']);
    assert.equal(task.calls.length, 0);
    assert.equal(fs.existsSync(claimFor(p, 2)), false);
  }
});

test('Linux live claim stays busy when its kernel identity cannot be read', { skip: process.platform !== 'linux' }, () => {
  const p = project();
  twoRuns(p);
  const identity = processStart(process.ppid);
  assert.ok(identity);
  holdClaim(p, 1, JSON.stringify({ pid: process.ppid, start: null, identity }));
  const task = runner();
  const original = fs.readFileSync;
  try {
    fs.readFileSync = function (file, ...args) {
      if (file === `/proc/${process.ppid}/stat`) throw Object.assign(new Error('unavailable'), { code: 'EACCES' });
      return original.call(this, file, ...args);
    };
    assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }).busy, ['final-gate-failed']);
    assert.equal(task.calls.length, 0);
    assert.equal(fs.existsSync(claimFor(p, 2)), false);
  } finally {
    fs.readFileSync = original;
  }
});

test('a claim whose pid now belongs to another process is taken over, and the new claim records this process start time', () => {
  const p = project();
  twoRuns(p);
  // The parent is alive, but the claim says its holder started at another time: the pid was reused by a later process.
  const identity = processStart(process.ppid);
  const reused = process.platform === 'linux' ? { identity: identity.replace(/:\d+$/, ':0') } : {};
  const old = holdClaim(p, 1, JSON.stringify({ pid: process.ppid, start: '2020-01-01T00:00:00.000Z', at: '2020-01-01T00:00:00.000Z', ...reused }));
  const task = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }), filed('DH-101'));
  assert.equal(fs.existsSync(claimFor(p, 2)), true);
  const replacement = JSON.parse(fs.readFileSync(claimFor(p, 2), 'utf8'));
  assert.equal(process.platform === 'linux' ? replacement.identity : replacement.start, processStart(process.pid));
  if (process.platform === 'linux') assert.equal(replacement.start, null);
  assert.equal(fs.readFileSync(old, 'utf8').includes('2020-01-01'), true);
});

test('two filings of one cause that interleave call the task runner once: the one that loses the claim reports busy', () => {
  const p = project();
  twoRuns(p);
  const outer = runner();
  const inner = runner();
  // The inner filing runs between the outer one reading the newest claim and publishing its own.
  const res = fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: outer,
    beforeClaim: () => { assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: inner }), filed('DH-101')); } });
  assert.deepEqual(res.busy, ['final-gate-failed']);
  assert.equal(outer.calls.length, 0);
  assert.equal(inner.calls.length, 1);
  assert.deepEqual(lines(p, 'friction.jsonl').filter((e) => e.kind === 'filed').map((e) => e.evidence), ['DH-101']);
  assert.equal(JSON.parse(fs.readFileSync(claimFor(p, 1), 'utf8')).pid, process.pid);
  assert.equal(fs.readdirSync(path.join(p, '.harness/retrospective')).some((f) => f.endsWith('.tmp')), false);
});

test('an interrupted attempt leaves its claim and its pending judgement: the retry is passed --judge, and the task script answers from the pending attempt', () => {
  const p = project();
  twoRuns(p);
  // The child process stands in for the task script: it saves the attempt as pending before Jev, then exits during the call.
  const script = `import(${JSON.stringify(pathToFileURL(path.join(repoRoot, 'src/retrospect.mjs')).href)}).then((m) => m.fileImprovements(${JSON.stringify(p)}, `
    + `{ findings: ${JSON.stringify([gateFinding])}, config: ${JSON.stringify(always)}, jev: true, runTask: () => {
      const f = ${JSON.stringify(leasePath(p, 'final-gate-failed'))};
      require('fs').mkdirSync(require('path').dirname(f), { recursive: true });
      require('fs').writeFileSync(f, JSON.stringify({ pending: true, pid: process.pid, at: new Date().toISOString(), until: '2099-01-01T00:00:00.000Z' }));
      process.exit(3);
    } }))`;
  assert.equal(spawnSync(process.execPath, ['-e', script], { windowsHide: true }).status, 3);
  assert.equal(JSON.parse(fs.readFileSync(claimFor(p, 1), 'utf8')).pid !== process.pid, true);
  const task = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: task }), filed('DH-101'));
  assert.equal(task.calls.length, 1);
  assert.ok(task.calls[0].includes('--judge'));
});

test('a failed attempt is reported and retried with --judge; the task script answers from its saved judgement, and a filed idea is not judged again', () => {
  const p = project();
  twoRuns(p);
  const failing = runner(() => { throw new Error('task script crashed'); });
  const first = fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: failing });
  assert.deepEqual(first.errors, ['final-gate-failed: task script crashed']);
  assert.ok(failing.calls[0].includes('--judge'));
  const retry = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: retry }), filed('DH-101'));
  assert.ok(retry.calls[0].includes('--judge'));
  // Once filed, the cause reports the open idea and calls nothing.
  const after = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: after }).alreadyOpen, [{ cause: 'final-gate-failed', task: 'DH-101' }]);
  assert.equal(after.calls.length, 0);
});

test('an interruption after the ledger write and before the filed event is repaired by the duplicate check: no second judgement', () => {
  const p = project();
  twoRuns(p);
  // The first call filed the idea in the ledger but its answer was never recorded: the retry gets the duplicate answer.
  const retry = runner(() => ({ filed: false, reason: 'duplicate', task: 'DH-101' }));
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, jev: true, runTask: retry }), { filed: [], alreadyOpen: [{ cause: 'final-gate-failed', task: 'DH-101' }], upstream: [], busy: [], errors: [] });
  assert.ok(retry.calls[0].includes('--judge'));
  assert.deepEqual(lines(p, 'friction.jsonl').filter((e) => e.kind === 'filed').map((e) => e.evidence), ['DH-101']);
});

test('a cause already filed or judged is reported without taking a claim', () => {
  const p = project();
  twoRuns(p);
  const claim = holdClaim(p, 1, claimOf(process.ppid));
  appendFriction(p, [{ kind: 'filed', cause: 'final-gate-failed', evidence: 'DH-5', at: 'z', detail: 'filed' }]);
  const task = runner();
  assert.deepEqual(fileImprovements(p, { findings: [gateFinding], config: always, runTask: task }), { filed: [], alreadyOpen: [{ cause: 'final-gate-failed', task: 'DH-5' }], upstream: [], busy: [], errors: [] });
  assert.equal(task.calls.length, 0);
  assert.equal(fs.existsSync(claimFor(p, 2)), false);
  assert.equal(fs.readFileSync(claim, 'utf8'), claimOf(process.ppid));
});

test('evidence is scrubbed before it is stored, filed, drafted or judged: no secret, absolute path or e-mail address survives', () => {
  const p = project();
  stepHistory(p, ['implement']);
  // The home paths and the address are joined at run time, so this file holds none (DH-1955).
  const [winHome, home, address] = [['C:', 'Users', 'qzdana'].join('\\'), '/' + 'home/qzdana', 'qzdana' + '@' + 'mailbox-private.org'];
  const dirty = `checks failed: ghp_0123456789abcdefghijklmnop at ${winHome}\\repo, password=hunter2 for ${address}\nsecond line`;
  const cause = `the route came from ${home}/x with key sk-proj-AAAABBBBCCCCDDDD`;
  const runs = ['a', 'b'].map((run) => {
    const r = record(p, run, { nodes: { 'final-gate': 'failed' }, outputs: { 'final-gate': dirty }, mode: 'always', file_to: 'both', jev: true });
    r.stepUsage.implement = { inputTokens: 2_000_000 };
    r.outputs.implement = 'private-output';
    r.tokens = { nodes: [{ ...reported('implement', 2_000_000, 10), prompt: 'private-prompt', log: 'private-log' }] };
    r.stepTimings = [{ node: 'implement', attempt: 'private-attempt', durationMs: MIN }];
    r.bindings = { implement: { sessions: ['private-session'], account: 'private-account', requestedModel: 'sk-proj-AAAABBBBCCCCDDDD',
      resolvedModel: run === 'a' ? winHome : address, effort: 'high\nprivate-text' } };
    fs.mkdirSync(path.join(r.artifacts, 'jev'), { recursive: true });
    writeJson(path.join(r.artifacts, 'jev/route.json'), { route: 'agent', cause });
    return r;
  });
  const task = runner();
  const findings = runs.map((r) => afterRun(p, { record: r, runTask: task }).findings);
  const read = (dir) => fs.readdirSync(path.join(p, dir)).map((f) => fs.readFileSync(path.join(p, dir, f), 'utf8'));
  const friction = fs.readFileSync(path.join(p, '.harness/friction.jsonl'), 'utf8');
  const written = [JSON.stringify(findings), friction, ...read('.harness/retrospective'), ...read('.harness/upstream'), ...runs.map((r) => fs.readFileSync(path.join(r.artifacts, 'retrospective.json'), 'utf8'))];
  const sensitive = ['ghp_', 'C:\\Users', home, 'hunter2', address, 'sk-proj-', 'AAAABBBB', 'private-'];
  for (const text of written) assert.deepEqual(sensitive.filter((s) => text.includes(s)), [], text.slice(0, 300));
  assert.match(friction, /<secret>/);
  assert.match(friction, /<path>/);
  assert.match(friction, /"cause":"jev-fallback:the-route-came-from-path-with-key-secret"/);
  assert.equal(task.calls.length, 3);
  assert.match(friction, /Cached 10, uncached 1999990\. Recorded attempts 1\. Requested unknown, resolved unknown, effort unknown/);
});

test('a run whose starting release cannot be read writes nothing, whatever the active release says', () => {
  const p = project();
  const r = { ...gateFailed(p, 'a'), settings: null };
  const task = runner();
  assert.equal(afterRun(p, { record: r, runTask: task }).skipped, 'no-release');
  assert.equal(task.calls.length, 0);
  for (const f of ['.harness/friction.jsonl', '.harness/steps.jsonl', '.harness/retrospective', '.harness/upstream']) assert.equal(fs.existsSync(path.join(p, f)), false, f);
  assert.equal(fs.existsSync(path.join(r.artifacts, 'retrospective.json')), false);
});

// An installed release whose content hash matches its folder, as readRelease trusts it.
function withRelease(p, improvement, extra = {}) {
  const dir = path.join(p, '.harness/releases/rel-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), 'x\n');
  // As build writes them: the hashed settings file and release.json carry the same setting, and the hash covers the file.
  writeJson(path.join(dir, SETTINGS_FILE), { improvement, jev: extra.jev === true });
  writeJson(path.join(dir, 'release.json'), { id: 'rel-1', content: treeHash(dir), improvement, ...extra });
  writeJson(path.join(p, '.harness/active.json'), { release: 'rel-1', history: [] });
}
const refusal = (code, message = `refused for ${code}\nsecond line`) => Object.assign(new Error(message), { refusal: code });
const at = (iso) => () => new Date(iso);

test('a refusal is recorded under its code, and a second one files through the task runner', () => {
  const p = project();
  withRelease(p, { retrospective: 'blocked-only', file_to: 'project' }, { jev: true });
  const task = runner();
  assert.deepEqual(recordRefusal(p, refusal('stale-task-branch'), { workflow: 'hornbook-task', task: 'DH-1', runTask: task, now: at('2026-11-05T10:00:00.000Z') }).filed, []);
  const events = lines(p, 'friction.jsonl');
  assert.deepEqual(events.map((e) => [e.kind, e.cause, e.detail]), [['refusal', 'refusal:stale-task-branch', 'refused for stale-task-branch']]);
  assert.equal(events[0].evidence, 'DH-1@2026-11-05T10:00:00.000Z');
  const second = recordRefusal(p, refusal('stale-task-branch'), { workflow: 'hornbook-task', task: 'DH-1', runTask: task, now: at('2026-11-05T10:05:00.000Z') });
  assert.equal(task.calls.length, 1);
  assert.ok(task.calls[0].includes('--judge'));
  assert.deepEqual(second.filed, [{ cause: 'refusal:stale-task-branch', task: 'DH-101' }]);
  for (const code of ['message-too-long', 'stop-unanswered']) recordRefusal(p, refusal(code), { workflow: 'hornbook-groom', runTask: task });
  assert.deepEqual(lines(p, 'friction.jsonl').filter((e) => e.kind === 'refusal').map((e) => e.cause).slice(2),
    ['refusal:message-too-long', 'refusal:stop-unanswered']);
});

test('caller-step refusals never record or file, even on a third repeat', () => {
  const p = project();
  withRelease(p, { retrospective: 'always', file_to: 'project' });
  const task = runner();
  for (const code of ['claim-missing', 'actor-missing']) {
    for (let i = 0; i < 3; i++) assert.deepEqual(recordRefusal(p, refusal(code), { workflow: 'w', runTask: task }), { skipped: 'caller-step' });
  }
  assert.ok(!fs.existsSync(path.join(p, '.harness/friction.jsonl')));
  assert.deepEqual(task.calls, []);
});

test('a workflow plugin refusal reproduces the failing Claude ID of the active release', () => {
  for (const name of ['hb-read-guard', 'read-guard']) {
    const p = project();
    withRelease(p, { retrospective: 'always', file_to: 'upstream' }, {
      archon: { workflowPlugins: ['core', 'read-guard'] },
      plugins: [{ id: 'core', name: 'hb-core', dir: 'hb-core' }, { id: 'read-guard', name, dir: 'hb-read-guard' }],
    });
    writeFile(path.join(p, '.archon/workflows/hornbook/demo/demo.yaml'),
      `name: demo\nprovider: claude\nmodel: test\nnodes:\n  - id: work\n    prompt: "do nothing"\n    plugins: [hb-core@skills-dir, ${name}@skills-dir]\n`);
    const task = runner();
    const code = 'workflow-plugins';
    const opts = { workflow: 'demo', runTask: task, now: at('2026-11-05T10:00:00.000Z') };
    let err;
    assert.throws(() => preflightRun(p, 'demo', '', {
      noWorktree: true,
      pluginList: () => ({ ok: true, stdout: JSON.stringify([{ id: 'hb-core@skills-dir', enabled: true }]) }),
    }), (error) => {
      err = error;
      assert.equal(err.refusal, code);
      assert.ok(err.message.includes(`read-guard (${name}@skills-dir) is missing`), err.message);
      return true;
    });
    const first = recordRefusal(p, err, opts);
    const want = `disable or omit ${name}@skills-dir in the run Claude folder`;
    assert.ok(first.findings[0].repro.includes(want), first.findings[0].repro);
    recordRefusal(p, err, { ...opts, now: at('2026-11-05T10:05:00.000Z') });
    const draft = fs.readFileSync(path.join(p, '.harness/upstream/refusal-workflow-plugins.md'), 'utf8');
    assert.ok(draft.split('## Minimal reproduction\n\n')[1].includes(want), draft);
  }
});

test('a refusal writes nothing when the setting is off, the error has no code, or the active release has no release.json', () => {
  const off = project();
  withRelease(off, { retrospective: 'off' });
  assert.equal(recordRefusal(off, refusal('stale-task-branch'), { workflow: 'w' }).skipped, 'off');
  assert.equal(recordRefusal(off, new Error('plain'), { workflow: 'w' }).skipped, 'no-cause');
  const none = project();
  writeJson(path.join(none, '.harness/active.json'), { release: 'gone', history: [] });
  assert.equal(recordRefusal(none, refusal('stale-task-branch'), { workflow: 'w' }).skipped, 'no-release');
  for (const p of [off, none]) assert.ok(!fs.existsSync(path.join(p, '.harness/friction.jsonl')));
});
// The in-process tests below call judgeCause directly: `now` and `beforePublish` place an attempt at an exact point.
test('a lease is in flight until the deadline its owner set, whatever timeout the reader has, then settles as a fallback without a call', () => {
  const project = tmp();
  const t0 = Date.parse('2026-11-06T10:00:00.000Z');
  // An owner with a 19-minute Jev timeout set this deadline; this test's parent is alive, so only the deadline decides.
  const until = t0 + 20 * 60_000;
  fs.mkdirSync(path.dirname(leasePath(project, 'b1')), { recursive: true });
  fs.writeFileSync(leasePath(project, 'b1'), JSON.stringify({ pending: true, pid: process.ppid, at: new Date(t0).toISOString(), until: new Date(until).toISOString() }));
  const ask = () => { throw new Error('asked'); };
  // The reader's own timeout is one second; it does not shorten the owner's deadline.
  assert.deepEqual(judgeCause(project, 'b1', { request: {}, ask, now: until - 1, timeoutMs: 1000 }), { inFlight: true });
  assert.equal(fs.existsSync(judgementPath(project, 'b1')), false);
  assert.deepEqual(judgeCause(project, 'b1', { request: {}, ask, now: until, timeoutMs: 1000 }), { judged: { fallback: true } });
  assert.deepEqual(JSON.parse(fs.readFileSync(judgementPath(project, 'b1'), 'utf8')), { fallback: true });
});

test('a lease records its owner\'s own deadline: the Jev timeout plus the margin, not the default', () => {
  const project = tmp();
  const now = Date.parse('2026-11-06T10:00:00.000Z');
  let written;
  judgeCause(project, 'd1', {
    request: {}, now, timeoutMs: 20 * 60_000,
    ask: () => { written = JSON.parse(fs.readFileSync(leasePath(project, 'd1'), 'utf8')); return null; },
  });
  assert.equal(written.until, new Date(now + 20 * 60_000 + LEASE_MARGIN_MS).toISOString());
});

test('an attempt that loses the lease to a rival reports in flight and asks nothing; the rival lease is left as it was', () => {
  const project = tmp();
  const now = Date.parse('2026-11-06T10:00:00.000Z');
  const rival = JSON.stringify({ pending: true, pid: process.ppid, at: new Date(now).toISOString(), until: new Date(now + 600_000).toISOString() });
  const asked = [];
  const result = judgeCause(project, 'r1', {
    request: {}, now,
    ask: () => { asked.push(1); return null; },
    beforePublish: () => { fs.mkdirSync(path.dirname(leasePath(project, 'r1')), { recursive: true }); fs.writeFileSync(leasePath(project, 'r1'), rival); },
  });
  assert.deepEqual(result, { inFlight: true });
  assert.deepEqual(asked, []);
  assert.equal(fs.readFileSync(leasePath(project, 'r1'), 'utf8'), rival);
  assert.equal(fs.existsSync(judgementPath(project, 'r1')), false);
});

test('an owner whose lease was settled while it asked Jev cannot overwrite that outcome: the filing decision stays the fallback', () => {
  const project = tmp();
  const now = Date.parse('2026-11-06T10:00:00.000Z');
  const recovered = [];
  const owner = judgeCause(project, 'o1', {
    request: {}, now,
    ask: () => {
      // While the owner waits for Jev, another attempt finds the lease past its bound and settles the cause. (This test's
      // own lease reads as not in flight, so the bound is not what settles it here: the order of the two publishes is.)
      recovered.push(judgeCause(project, 'o1', { request: {}, now: now + 1000, ask: () => { throw new Error('asked again'); } }));
      // The owner's answer arrives late and names a task, which must not replace the fallback.
      return { verdict: 'task', task: 'DH-1' };
    },
  });
  assert.deepEqual(recovered, [{ judged: { fallback: true } }]);
  assert.deepEqual(owner, { judged: { fallback: true } });
  assert.deepEqual(JSON.parse(fs.readFileSync(judgementPath(project, 'o1'), 'utf8')), { fallback: true });
});

test('a Jev call that throws, or a lease that does not read, settles as a fallback and asks nothing more', () => {
  const project = tmp();
  assert.deepEqual(judgeCause(project, 't1', { request: {}, ask: () => { throw new Error('launcher crashed'); } }), { judged: { fallback: true } });
  assert.deepEqual(judgeCause(project, 't1', { request: {}, ask: () => { throw new Error('asked again'); } }), { judged: { fallback: true } });
  fs.mkdirSync(path.dirname(leasePath(project, 't2')), { recursive: true });
  fs.writeFileSync(leasePath(project, 't2'), '{"pending": tr');
  assert.deepEqual(judgeCause(project, 't2', { request: {}, ask: () => { throw new Error('asked'); } }), { judged: { fallback: true } });
});

test('a release whose release.json and hashed harness-settings.json disagree is a mismatch, whichever copy was changed', () => {
  const p = project();
  const dir = path.join(p, '.harness/releases/rel-1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'marker.txt'), 'x\n');
  writeJson(path.join(dir, SETTINGS_FILE), { improvement: { retrospective: 'always', file_to: 'project' }, jev: true });
  // The content hash covers the settings file and not release.json, as readRelease computes it.
  const content = treeHash(dir);
  const release = (extra) => writeJson(path.join(dir, 'release.json'), { id: 'rel-1', content, ...extra });
  const verdict = () => {
    const found = readRelease(p, 'rel-1');
    return found.mismatch ? 'mismatch' : found.release ? 'ok' : 'missing';
  };
  release({ improvement: { retrospective: 'always', file_to: 'project' }, jev: true });
  assert.equal(verdict(), 'ok');
  // release.json alone changed: the retrospective setting, then the Jev switch, then the setting dropped.
  release({ improvement: { retrospective: 'off', file_to: 'project' }, jev: true });
  assert.equal(verdict(), 'mismatch');
  release({ improvement: { retrospective: 'always', file_to: 'project' }, jev: false });
  assert.equal(verdict(), 'mismatch');
  release({});
  assert.equal(verdict(), 'mismatch');
  // harness-settings.json alone changed: the content hash no longer matches.
  release({ improvement: { retrospective: 'always', file_to: 'project' }, jev: true });
  writeJson(path.join(dir, SETTINGS_FILE), { improvement: { retrospective: 'off', file_to: 'project' }, jev: true });
  assert.equal(verdict(), 'mismatch');
});

test('each cause gives its own reproduction: the trigger, then the state the record shows, in drafts and in detect', () => {
  const p = project();
  withRelease(p, { retrospective: 'always', file_to: 'upstream' });
  const task = runner();
  const drafts = path.join(p, '.harness/upstream');
  const reproOf = (file) => fs.readFileSync(path.join(drafts, file), 'utf8').split('## Minimal reproduction\n\n')[1].trim();
  for (const id of ['a', 'b']) afterRun(p, { record: gateFailed(p, id, { file_to: 'upstream' }), runTask: task });
  assert.match(reproOf('final-gate-failed.md'), /^Run hornbook-task on a task whose final-gate command fails.*nodes\["final-gate"\] set to "failed"/);
  for (const iso of ['2026-11-05T10:00:00.000Z', '2026-11-05T10:05:00.000Z']) {
    recordRefusal(p, refusal('stale-task-branch'), { workflow: 'hornbook-task', task: 'DH-1', runTask: task, now: () => new Date(iso) });
  }
  assert.match(reproOf('refusal-stale-task-branch.md'), /^Claim a task whose hb\/task\/<id> branch on origin holds an older harness release/);
  for (const run of ['j1', 'j2']) {
    const r = record(p, run, { file_to: 'upstream' });
    fs.mkdirSync(path.join(r.artifacts, 'jev'));
    fs.writeFileSync(path.join(r.artifacts, 'jev/route.json'), JSON.stringify({ route: 'agent', cause: 'Jev step failed: launcher exited 1' }));
    afterRun(p, { record: r, runTask: task });
  }
  const jev = reproOf(fs.readdirSync(drafts).find((f) => f.startsWith('jev-fallback-')));
  assert.match(jev, /HB_JEV_LAUNCHER set to a launcher that exits 1 with that message\. jev\/route\.json then records route "agent"/);
  assert.ok(jev.includes('"Jev step failed: launcher exited 1"'));
  const review = detect({ workflow: 'hornbook-task', nodes: { 'review-r1': 'completed', 'review-r2': 'completed', 'review-r3': 'completed', 'review-cycle': 'failed' }, stepUsage: {} });
  assert.match(review[0].repro, /review-cycle set to "failed"/);
  const slow = detect({ workflow: 'hornbook-task', nodes: {}, stepUsage: { implement: { durationMs: 40 * MIN, inputTokens: 200_000 } } }, {
    history: () => [0, 1, 2].map(() => ({ durationMs: 10 * MIN, inputTokens: 200_000 })),
  });
  assert.match(slow[0].repro, /three earlier rows.*takes 40 minutes/);
  assert.equal(task.calls.length, 0, 'upstream drafts call no task runner');
});

test('a Jev-only release hashes its settings file; the legacy layout writes none, so recovery tries it second', async () => {
  const dir = fixture(undefined, true);
  const first = await buildRelease(dir, { outDir: path.join(dir, 'first'), recovery: true });
  const again = await buildRelease(dir, { outDir: path.join(dir, 'again'), recovery: true });
  const legacy = await buildRelease(dir, { outDir: path.join(dir, 'legacy'), recovery: true, legacy: true });
  const release = (r) => JSON.parse(fs.readFileSync(path.join(r.dir, 'release.json'), 'utf8'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(first.dir, SETTINGS_FILE), 'utf8')), { improvement: null, jev: true });
  assert.ok(fs.existsSync(path.join(first.dir, 'archon/hornbook/.shared/jev.json')));
  assert.equal(release(first).jev, true);
  assert.equal(release(again).content, release(first).content);
  assert.equal(fs.existsSync(path.join(legacy.dir, SETTINGS_FILE)), false);
  assert.notEqual(release(legacy).content, release(first).content);
});

test('a release built before the settings file reads as Jev-enabled from its marker, and a release.json that says otherwise is refused', () => {
  const p = project();
  const dir = path.join(p, '.harness/releases/rel-old');
  // The folder as the earlier build wrote it: the Jev marker, no settings file, and no jev field in release.json.
  writeJson(path.join(dir, 'archon/hornbook/.shared/jev.json'), { enabled: true });
  writeJson(path.join(dir, 'release.json'), { id: 'rel-old', content: treeHash(dir), gates: {} });
  const found = readRelease(p, 'rel-old');
  assert.equal(found.mismatch, undefined);
  assert.equal(releaseJev(dir, found.release), true);
  writeJson(path.join(dir, 'release.json'), { id: 'rel-old', content: treeHash(dir, walk(dir).filter((f) => f !== 'release.json')), gates: {}, jev: false });
  assert.deepEqual(readRelease(p, 'rel-old'), { mismatch: true });
});

// A fixture without its workflows component, where a Jev switch has nothing to act on.
const withoutWorkflows = (dir) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'));
  delete manifest.components.workflows;
  writeJson(path.join(dir, 'harness.json'), manifest);
  return dir;
};
const releaseOf = (r) => JSON.parse(fs.readFileSync(path.join(r.dir, 'release.json'), 'utf8'));

test('a new Jev release without a workflows component writes the marker and records jev true; the legacy layout keeps the earlier content', async () => {
  const dirOn = withoutWorkflows(fixture(undefined, true));
  const dirOff = withoutWorkflows(fixture(undefined));
  const on = await buildRelease(dirOn, { outDir: path.join(dirOn, 'out'), recovery: true });
  const off = await buildRelease(dirOff, { outDir: path.join(dirOff, 'out'), recovery: true });
  assert.equal(fs.existsSync(path.join(on.dir, JEV_MARKER)), true);
  assert.equal(releaseOf(on).jev, true);
  assert.notEqual(releaseOf(on).content, releaseOf(off).content);
  // recoverRelease's second try: the legacy layout writes no marker here, so its content is the one the earlier build recorded.
  const legacy = await buildRelease(dirOn, { outDir: path.join(dirOn, 'legacy'), recovery: true, legacy: true });
  const legacyOff = await buildRelease(dirOff, { outDir: path.join(dirOff, 'legacy'), recovery: true, legacy: true });
  assert.equal(fs.existsSync(path.join(legacy.dir, JEV_MARKER)), false);
  assert.equal(releaseOf(legacy).content, releaseOf(legacyOff).content);
});

test('a release installed without a jev field, whose marker is hashed, records Jev on', async () => {
  const found = await installed(fixture(undefined, true));
  const release = releaseOf(found);
  delete release.jev;
  writeJson(path.join(found.dir, 'release.json'), release);
  const read = readRelease(found.p, found.id);
  assert.equal(read.mismatch, undefined);
  assert.equal(releaseJev(read.dir, read.release), true);
});

// Builds the fixture's manifest and installs the release in a new project, as hb does after a build.
async function installed(dir) {
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out'), recovery: true });
  const p = project();
  fs.cpSync(built.dir, path.join(p, '.harness/releases', built.id), { recursive: true });
  writeJson(path.join(p, '.harness/active.json'), { release: built.id, history: [] });
  return { p, id: built.id, dir: path.join(p, '.harness/releases', built.id) };
}
const setJev = (dir, jev) => writeJson(path.join(dir, 'release.json'), { ...JSON.parse(fs.readFileSync(path.join(dir, 'release.json'), 'utf8')), jev });

test('a no-workflows release that turns Jev on is installed with its switch, and its refusals are filed with --judge', async () => {
  const { p, id } = await installed(withoutWorkflows(fixture(undefined, true)));
  const found = readRelease(p, id);
  assert.equal(found.mismatch, undefined);
  assert.equal(releaseJev(found.dir, found.release), true);
  const task = runner();
  for (const iso of ['2026-11-05T10:00:00.000Z', '2026-11-05T10:05:00.000Z']) {
    recordRefusal(p, refusal('stale-task-branch'), { workflow: 'hornbook-task', task: 'DH-1', runTask: task, now: () => new Date(iso) });
  }
  assert.equal(task.calls.length, 1);
  assert.ok(task.calls[0].includes('--judge'));
});

test('a release.json whose Jev switch differs from what its content records is a mismatch, Jev off included, whatever the components', async () => {
  // With workflows the marker is hashed, so a release.json that says otherwise is no release that was built.
  const withFlows = await installed(fixture(undefined, true));
  setJev(withFlows.dir, false);
  assert.deepEqual(readRelease(withFlows.p, withFlows.id), { mismatch: true });
  // Without workflows and with Jev off, the settings file hashes the switch too: a release.json that says on is refused.
  const bare = await installed(withoutWorkflows(fixture(undefined, false)));
  assert.equal(fs.existsSync(path.join(bare.dir, SETTINGS_FILE)), true);
  setJev(bare.dir, true);
  assert.deepEqual(readRelease(bare.p, bare.id), { mismatch: true });
  // With a settings file the switch is hashed again, so the same edit is a mismatch.
  const settings = await installed(withoutWorkflows(fixture({ retrospective: 'always' }, true)));
  setJev(settings.dir, false);
  assert.deepEqual(readRelease(settings.p, settings.id), { mismatch: true });
});

test('a Jev release without workflows recovers from the content hash its earlier build had, which has no marker', async () => {
  // The same project, first without the switch as the earlier build was: its release is the legacy one. Then the switch is on.
  const dir = withoutWorkflows(fixture(undefined));
  const legacy = await buildRelease(dir, { outDir: path.join(dir, 'legacy'), recovery: true, legacy: true });
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'harness.json'), 'utf8'));
  writeJson(path.join(dir, 'harness.json'), { ...manifest, jev: true });
  // The project as the earlier build left it: its lock, and an active record of the legacy release, which is not installed.
  fs.copyFileSync(path.join(legacy.dir, 'harness.lock.json'), path.join(dir, 'harness.lock.json'));
  writeJson(path.join(dir, '.harness/active.json'), { release: legacy.id, content: releaseOf(legacy).content, history: [] });
  assert.equal(await recoverRelease(dir), true);
  assert.equal(releaseOf({ dir: path.join(dir, '.harness/releases', legacy.id) }).content, releaseOf(legacy).content);
});
