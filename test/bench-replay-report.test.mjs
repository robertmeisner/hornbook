// DH-1449: hb bench-replay report reads the cards of a replay run (DH-1448) and writes report.md and scorecard.json in the
// work folder: per arm solve rate, regression rate, median wall time and total cost, and the paired solve-rate difference
// with its 95% interval, overall, per size class and per kind of work, one section per model and effort cohort. Fixture
// cards, and one end-to-end chain with stand-in claude and hb; no network and no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import { advance, git, makeProject, makeReady, refine, sharedSnapshot, task, tmp } from './backlog-helpers.mjs';
import { replayReport } from '../src/bench-replay-report.mjs';
import { standInBin } from './bench-replay-standins.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
const FIELDS = ['task', 'arm', 'sizeClass', 'kind', 'model', 'effort', 'setup', 'solved', 'regressed', 'wallSeconds', 'costUsd', 'reviewRounds', 'grader', 'score'];
const PATH = [standInBin(), path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);

function hb(args, { project = tmp(), env = {} } = {}) {
  return spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'bench-replay', ...args, '--project', project], {
    encoding: 'utf8', windowsHide: true, env: { ...process.env, PATH, HOME: tmp(), HB_CLAUDE_CONFIG_DIR: tmp(), HB_FETCH_WINDOW: '0', ...env },
  });
}
function report(work) {
  const res = hb(['report', '--work', work, '--json']);
  assert.equal(res.status, 0, res.stderr + res.stdout);
  return JSON.parse(res.stdout);
}

// A card as DH-1448 writes it: [task, size, kind, harness solved, regressed, wall, cost, direct solved, regressed, wall, cost].
const card = (t, arm, size, kind, solved, regressed, wallSeconds, costUsd, model = 'claude/m1', effort = 'high') => ({
  task: t, arm, sizeClass: size, kind, model, effort, setup: null, solved, regressed, wallSeconds, costUsd, reviewRounds: arm === 'harness' ? 2 : 0, grader: 'tests', score: null,
});
const pair = ([t, size, kind, hs, hr, hw, hc, ds, dr, dw, dc], model, effort) => [
  card(t, 'harness', size, kind, hs, hr, hw, hc, model, effort), card(t, 'direct', size, kind, ds, dr, dw, dc, model, effort),
];
// 3 M and 3 L tasks; T3 and T6 are docs work, the rest code.
const SIX = [
  ['T1', 'M', 'code', true, false, 100, 2, false, false, 40, 0.5],
  ['T2', 'M', 'code', true, false, 200, 3, true, false, 50, 0.5],
  ['T3', 'M', 'docs', false, true, 300, 1, false, false, 60, 0.25],
  ['T4', 'L', 'code', true, false, 400, 4, false, true, 70, 1],
  ['T5', 'L', 'code', true, false, 500, 5, false, false, 80, 1],
  ['T6', 'L', 'docs', true, false, 600, 6, true, false, 90, 1],
];
function workWith(cards, settings) {
  const work = path.join(tmp(), 'work');
  fs.mkdirSync(path.join(work, 'cards'), { recursive: true });
  if (settings) fs.writeFileSync(path.join(work, 'batch.json'), JSON.stringify(settings));
  for (const c of cards) fs.writeFileSync(path.join(work, 'cards', `${c.task}-${c.arm}.json`), `${JSON.stringify(c, null, 2)}\n`);
  return work;
}
const group = (cohort, by, value = null) => cohort.groups.find((g) => g.by === by && g.value === value);

test('costs distinguish a partial sum from the same complete total in every group', () => {
  const work = workWith([
    ...pair(['T1', 'M', 'code', true, false, 10, 1, true, false, 10, 2]),
    ...pair(['T2', 'M', 'code', true, false, 10, 1, true, false, 10, null]),
  ]);
  const { text, scorecard } = replayReport({ work });
  assert.match(text, /^\| harness .*\| \$2\.00 \|$/m);
  assert.match(text, /^\| direct .*\| \$2\.00 known, 1 of 2 unknown \|$/m);
  const [cohort] = JSON.parse(fs.readFileSync(scorecard, 'utf8')).cohorts;
  for (const { arms } of [group(cohort, 'all'), group(cohort, 'sizeClass', 'M'), group(cohort, 'kind', 'code')]) {
    assert.deepEqual([arms.harness.totalCostUsd, arms.harness.unknownCosts], [2, 0]);
    assert.deepEqual([arms.direct.totalCostUsd, arms.direct.unknownCosts], [2, 1]);
  }
});

test('costs distinguish unknown, zero and a known positive amount', () => {
  for (const [cost, label] of [[null, 'unknown'], [0, '$0.00'], [3, '$3.00']]) {
    const work = workWith(pair(['T1', 'M', 'code', true, false, 10, cost, true, false, 10, 1]));
    const { text, cohorts } = replayReport({ work });
    assert.equal(text.split('\n').find((line) => line.startsWith('| harness |')).split(' | ').at(-1), label + ' |');
    const arm = group(cohorts[0], 'all').arms.harness;
    assert.deepEqual([arm.totalCostUsd, arm.unknownCosts], [cost, cost === null ? 1 : 0]);
  }
});

test('table: per arm solve rate, regression rate, median wall time and total cost, and the paired difference, overall, per size class and per kind', () => {
  const work = workWith(SIX.flatMap((row) => pair(row)));
  const r = report(work);
  assert.equal(r.cohorts.length, 1);
  const [cohort] = r.cohorts;
  assert.deepEqual([cohort.model, cohort.effort], ['claude/m1', 'high']);
  assert.deepEqual(cohort.groups.map((g) => [g.by, g.value, g.pairs]), [['all', null, 6], ['sizeClass', 'M', 3], ['sizeClass', 'L', 3], ['kind', 'code', 4], ['kind', 'docs', 2]]);

  const all = group(cohort, 'all');
  assert.deepEqual(all.arms.harness, { model: 'claude/m1', effort: 'high', cards: 6, solveRate: 5 / 6, regressionRate: 1 / 6, medianWallSeconds: 350, totalCostUsd: 21, unknownCosts: 0 });
  assert.deepEqual(all.arms.direct, { model: 'claude/m1', effort: 'high', cards: 6, solveRate: 2 / 6, regressionRate: 1 / 6, medianWallSeconds: 65, totalCostUsd: 4.25, unknownCosts: 0 });
  // Harness minus direct per task: 1, 0, 0, 1, 1, 0.
  assert.equal(all.difference.mean, 0.5);
  const [low, high] = all.difference.interval95;
  assert.ok(low <= 0.5 && 0.5 <= high && low >= 0 && high <= 1, JSON.stringify(all.difference));
  assert.equal(all.evidence, 'sufficient');

  const m = group(cohort, 'sizeClass', 'M');
  assert.deepEqual(m.arms.harness, { model: 'claude/m1', effort: 'high', cards: 3, solveRate: 2 / 3, regressionRate: 1 / 3, medianWallSeconds: 200, totalCostUsd: 6, unknownCosts: 0 });
  assert.deepEqual(m.arms.direct, { model: 'claude/m1', effort: 'high', cards: 3, solveRate: 1 / 3, regressionRate: 0, medianWallSeconds: 50, totalCostUsd: 1.25, unknownCosts: 0 });
  assert.equal(m.difference.mean, 1 / 3);
  const l = group(cohort, 'sizeClass', 'L');
  assert.deepEqual([l.arms.harness.solveRate, l.arms.direct.solveRate, l.arms.direct.regressionRate, l.difference.mean], [1, 1 / 3, 1 / 3, 2 / 3]);
  assert.equal(group(cohort, 'kind', 'docs').difference.mean, 0);
  assert.equal(group(cohort, 'kind', 'code').difference.mean, 3 / 4);

  const text = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.equal(text, fs.readFileSync(r.report, 'utf8'));
  assert.match(text, /claude\/m1/);
  for (const label of ['Overall', 'Size class M', 'Size class L', 'Kind code', 'Kind docs']) assert.ok(text.includes(label), label);
});

test('evidence: a group of 4 pairs is labelled not enough evidence; a task with one arm\'s card is left out of the pairs and listed', () => {
  const work = workWith([...SIX.flatMap((row) => pair(row)), card('T7', 'harness', 'M', 'code', true, false, 10, 1)]);
  const [cohort] = report(work).cohorts;
  const code = group(cohort, 'kind', 'code');
  assert.equal(code.pairs, 4);
  assert.equal(code.evidence, 'not enough evidence');
  assert.equal(group(cohort, 'all').pairs, 6);
  assert.equal(group(cohort, 'all').arms.harness.cards, 6);
  assert.equal(group(cohort, 'sizeClass', 'M').pairs, 3);
  assert.deepEqual(cohort.unpaired, [{ task: 'T7', arms: ['harness'] }]);
  const text = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(text, /not enough evidence/);
  assert.match(text, /T7/);
});

test('cohorts: cards of two models give two separate sections and no pooled row', () => {
  const work = workWith([...SIX.slice(0, 3).flatMap((row) => pair(row, 'claude/m1')), ...SIX.slice(3).flatMap((row) => pair(row, 'claude/m2'))]);
  const r = report(work);
  assert.deepEqual(r.cohorts.map((c) => [c.model, c.effort]), [['claude/m1', 'high'], ['claude/m2', 'high']]);
  for (const c of r.cohorts) {
    assert.equal(group(c, 'all').pairs, 3);
    assert.ok(c.groups.every((g) => g.pairs <= 3), JSON.stringify(c.groups.map((g) => g.pairs)));
    assert.ok(Object.values(group(c, 'all').arms).every((a) => a.model === c.model));
  }
  const text = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.equal(text.match(/^## Cohort /gm).length, 2);
  assert.equal(text.match(/^### Overall/gm).length, 2);
});

test('setups: the report header names each arm\'s setup above the paired difference, and a card without one reads as the run\'s model', () => {
  const MODELS = { default: 'claude/opus', 'hornbook-groom.grill-*': 'codex/gpt-6.2-sol' };
  const setups = { opus: { models: MODELS }, sol: { profile: 'codex-sol' } };
  const cards = SIX.flatMap((row) => pair(row)).map((c) => ({ ...c, arm: c.arm === 'harness' ? 'sol' : 'opus', setup: setups[c.arm === 'harness' ? 'sol' : 'opus'] }));
  const work = workWith(cards, { schema: 1, arms: [{ name: 'opus', kind: 'harness' }, { name: 'sol', kind: 'harness' }] });
  const r = report(work);
  const text = fs.readFileSync(r.report, 'utf8');
  const at = text.indexOf('### Overall: sol minus opus');
  assert.ok(at > 0, text);
  const header = text.slice(0, at);
  assert.match(header, /^- Arm opus: models default claude\/opus, hornbook-groom\.grill-\* codex\/gpt-6\.2-sol$/m);
  assert.match(header, /^- Arm sol: profile codex-sol$/m);
  assert.doesNotMatch(text, /Cross-class/);
  assert.equal(group(r.cohorts[0], 'all').difference.mean, 0.5);

  // Cards written before cards named their setup read as the run's model; a saved --cross-class is named.
  const plain = workWith(cards.map(({ setup: _s, ...old }) => old), { schema: 1, arms: [{ name: 'opus', kind: 'harness' }, { name: 'sol', kind: 'harness' }], crossClass: true });
  const again = report(plain);
  const plainText = fs.readFileSync(again.report, 'utf8');
  assert.match(plainText, /^- Arm sol: the run's model$/m);
  assert.match(plainText, /^- Cross-class: /m);
  assert.ok(JSON.parse(fs.readFileSync(again.scorecard, 'utf8')).cards.every((c) => c.setup === null));
});

test('scorecard: scorecard.json holds cards with exactly the card fields, and no card file changes', () => {
  const cards = SIX.flatMap((row) => pair(row));
  const work = workWith([...cards.slice(1), { ...cards[0], note: 'not a card field' }]);
  const dir = path.join(work, 'cards');
  const before = fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8'), fs.statSync(path.join(dir, f)).mtimeMs]);
  const r = report(work);
  assert.equal(r.scorecard, path.join(work, 'scorecard.json'));
  const scorecard = JSON.parse(fs.readFileSync(r.scorecard, 'utf8'));
  assert.equal(scorecard.cards.length, 12);
  for (const c of scorecard.cards) assert.deepEqual(Object.keys(c), FIELDS);
  assert.deepEqual(scorecard.cards.find((c) => c.task === 'T1' && c.arm === 'harness'), cards[0]);
  assert.deepEqual(scorecard.cohorts, r.cohorts);
  const after = fs.readdirSync(dir).sort().map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8'), fs.statSync(path.join(dir, f)).mtimeMs]);
  assert.deepEqual(after, before);
});

// A ledger with DH-1 and DH-2 DONE and landed; main holds the checkTiers both arms are graded with before either is claimed.
const TIERS = { checkTiers: { full: { test: 'node run-all.mjs' }, singleTest: ['node', '{test}'] } };
const RUN_ALL = `import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const bad = readdirSync('test').filter((f) => f.endsWith('.test.mjs')).filter((f) => spawnSync(process.execPath, ['test/' + f], { windowsHide: true }).status !== 0);
process.exit(bad.length ? 1 : 0);
`;
const COORD = 'claude:coord';
const ledger = () => sharedSnapshot('bench-replay-report', () => {
  const p = makeProject();
  for (const [f, text] of Object.entries({ 'hornbook.json': JSON.stringify(TIERS), 'run-all.mjs': RUN_ALL })) fs.writeFileSync(path.join(p.project, f), text);
  git(p.project, 'add', '--', 'hornbook.json', 'run-all.mjs');
  git(p.project, 'commit', '-qm', 'checks');
  git(p.project, 'push', '-q', 'origin', 'main');
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  for (const id of ['DH-1', 'DH-2']) {
    task(p.project, ['new', `Task ${id}`], { as: COORD });
    refine(p.project, id, COORD, { path: `test/${id.toLowerCase()}` });
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, 'DONE');
  }
  git(p.project, 'fetch', '-q', 'origin');
  task(p.project, ['landed', 'DH-1', 'DH-2', '--on', 'main', '--commit', git(p.project, 'rev-parse', 'origin/main'), '--channel', 'chat: "merged to main"'], { as: COORD });
  return p;
}, [fileURLToPath(import.meta.url)]);

test('end to end: select, run (2 instances, no approval) and report run in order on a fixture ledger, and the report names both arms', () => {
  const { project } = ledger();
  const out = tmp();
  const set = path.join(tmp(), 'set.json');
  const work = path.join(tmp(), 'work');
  const env = { HB_REPLAY_FIXTURE_OUT: out, HB_REPLAY_FIXTURE_FIX: JSON.stringify({ harness: { 'src/done.txt': 'done\n' } }), HB_REPLAY_FIXTURE_HELD: '[]' };
  for (const args of [
    ['select', '--classes', 'S,M,L', '--out', set],
    ['run', '--set', set, '--work', work, '--model', 'claude/replay-model', '--effort', 'high'],
  ]) {
    const res = hb(args, { project, env });
    assert.equal(res.status, 0, `${args[0]}: ${res.stderr}${res.stdout}`);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(set, 'utf8')).tasks.map((t) => t.id).sort(), ['DH-1', 'DH-2']);
  assert.ok(!fs.existsSync(path.join(work, 'approved.txt')));
  const r = report(work);
  assert.deepEqual(r.cohorts.map((c) => [c.model, c.effort]), [['claude/replay-model', 'high']]);
  const all = group(r.cohorts[0], 'all');
  assert.equal(all.pairs, 2);
  assert.deepEqual(Object.keys(all.arms).sort(), ['direct', 'harness']);
  assert.equal(all.evidence, 'not enough evidence');
  const text = fs.readFileSync(path.join(work, 'report.md'), 'utf8');
  assert.match(text, /\| harness \|/);
  assert.match(text, /\| direct \|/);
});
