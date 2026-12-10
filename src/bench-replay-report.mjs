// hb bench-replay report (DH-1449): reads the cards a replay run wrote (DH-1448) and compares the two arms per model and
// effort cohort (and grader, DH-1656), overall, per size class and per kind of work. Writes report.md and scorecard.json in the work folder and
// changes no card. Reads files only: no arm, grader or model runs.
import fs from 'node:fs';
import path from 'node:path';
import { comparePairs } from './bench-stats.mjs';
import { exists, writeJsonAtomic } from './util.mjs';

const ARMS = ['harness', 'direct'];
export const CARD_FIELDS = ['task', 'arm', 'sizeClass', 'kind', 'model', 'effort', 'solved', 'regressed', 'wallSeconds', 'costUsd', 'reviewRounds', 'grader', 'score'];
// Fewer pairs than this in a group are not read as a result.
const MIN_PAIRS = 5;
const SIZE_ORDER = ['S', 'M', 'L', 'XL'];
const SEED = 'hb-bench-replay';

function readCards(work) {
  const dir = path.join(work, 'cards');
  if (!exists(dir)) throw new Error(`bench-replay report: ${work} holds no cards folder; run hb bench-replay run --work ${work} first`);
  const cards = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    let c;
    try { c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { throw new Error(`bench-replay report: cannot read the card ${path.join(dir, f)}: ${e.message}`); }
    if (typeof c?.task !== 'string' || !ARMS.includes(c.arm)) throw new Error(`bench-replay report: ${path.join(dir, f)} is not a card: it needs a task and an arm of ${ARMS.join(' or ')}`);
    // A card written before cards named their grader was graded by the held-back tests.
    return Object.fromEntries(CARD_FIELDS.map((k) => [k, c[k] ?? (k === 'grader' ? 'tests' : null)]));
  });
  if (!cards.length) throw new Error(`bench-replay report: ${dir} holds no card`);
  return cards;
}

const rate = (cards, field) => {
  const graded = cards.filter((c) => typeof c[field] === 'boolean');
  return graded.length ? graded.filter((c) => c[field]).length / graded.length : null;
};
function median(values) {
  const v = values.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}
const total = (values) => {
  const v = values.filter((x) => typeof x === 'number');
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : null;
};

// One group's comparison over its paired tasks: both arms' cards, and comparePairs with the direct arm as plain.
function compare(by, value, pairs, cohort) {
  const arms = Object.fromEntries(ARMS.map((arm) => {
    const cards = pairs.map((p) => p[arm]);
    return [arm, {
      model: cohort.model, effort: cohort.effort, cards: cards.length, solveRate: rate(cards, 'solved'), regressionRate: rate(cards, 'regressed'),
      medianWallSeconds: median(cards.map((c) => c.wallSeconds)), totalCostUsd: total(cards.map((c) => c.costUsd)),
    }];
  }));
  const scored = (c) => (typeof c.solved === 'boolean' ? { status: 'scored', success: c.solved } : { status: 'ungraded' });
  const attempts = Object.fromEntries(pairs.map((p) => [p.task, { plain: scored(p.direct), harness: scored(p.harness) }]));
  const d = comparePairs(pairs.map((p) => p.task), attempts, SEED);
  return {
    by, value, pairs: d.completed, evidence: d.completed < MIN_PAIRS ? 'not enough evidence' : 'sufficient', arms,
    difference: { mean: d.mean, interval95: d.interval95, inconclusive: d.inconclusive, excluded: d.excluded },
  };
}

const ordered = (values, order = []) => [...new Set(values)].sort((a, b) => {
  const [i, j] = [order.indexOf(a), order.indexOf(b)];
  return (i < 0) - (j < 0) || i - j || String(a).localeCompare(String(b));
});

// Cards of another model, effort or grader are another cohort, reported on their own and never pooled (DH-1150, DH-1656).
const cohortKey = (c) => JSON.stringify([c.model, c.effort, c.grader]);
function cohorts(cards) {
  const keys = ordered(cards.map(cohortKey));
  return keys.map((key) => {
    const [model, effort, grader] = JSON.parse(key);
    const own = cards.filter((c) => cohortKey(c) === key);
    const byTask = new Map();
    for (const c of own) byTask.set(c.task, { ...byTask.get(c.task), [c.arm]: c });
    const pairs = [];
    const unpaired = [];
    for (const [task, arms] of byTask) {
      if (ARMS.every((a) => arms[a])) pairs.push({ task, ...arms, sizeClass: arms.harness.sizeClass ?? arms.direct.sizeClass, kind: arms.harness.kind ?? arms.direct.kind });
      else unpaired.push({ task, arms: ARMS.filter((a) => arms[a]) });
    }
    const cohort = { model, effort };
    const groups = [
      compare('all', null, pairs, cohort),
      ...ordered(pairs.map((p) => p.sizeClass), SIZE_ORDER).map((s) => compare('sizeClass', s, pairs.filter((p) => p.sizeClass === s), cohort)),
      ...ordered(pairs.map((p) => p.kind)).map((k) => compare('kind', k, pairs.filter((p) => p.kind === k), cohort)),
    ];
    return { model, effort, grader, groups, unpaired };
  });
}

const percent = (x) => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);
const points = (x) => `${(x * 100).toFixed(1)} pp`;
const usd = (x) => (x === null ? 'n/a' : `$${x.toFixed(2)}`);
const graderName = (g) => (typeof g === 'string' ? g : `${(g?.command ?? []).join(' ')}${g?.version === undefined ? '' : ` (version ${g.version})`}`);
const title = (g) => (g.by === 'all' ? 'Overall' : g.by === 'sizeClass' ? `Size class ${g.value ?? 'unknown'}` : `Kind ${g.value ?? 'unknown'}`);

function markdown(cohortList, cardCount) {
  const lines = ['# hb bench-replay report', '', `- Cards read: ${cardCount}`, `- Cohorts: ${cohortList.length} (each model, effort and grader is reported on its own)`,
    `- A group with fewer than ${MIN_PAIRS} pairs is labelled not enough evidence.`,
    '- The difference is the harness solve rate minus the direct solve rate over the paired tasks, with its 95% bootstrap interval.', ''];
  for (const c of cohortList) {
    lines.push(`## Cohort ${c.model}, effort ${c.effort}, grader ${graderName(c.grader)}`, '');
    for (const g of c.groups) {
      const d = g.difference;
      const verdict = g.evidence === 'not enough evidence' ? 'not enough evidence' : d.inconclusive ? 'inconclusive' : d.mean > 0 ? 'harness ahead' : 'direct ahead';
      lines.push(`### ${title(g)}`, '',
        `- Pairs: ${g.pairs}; difference ${d.mean === null ? 'n/a' : points(d.mean)} (95% interval ${d.interval95 ? d.interval95.map(points).join(' to ') : 'n/a'}); ${verdict}`, '',
        '| Arm | Model | Effort | Cards | Solve rate | Regression rate | Median wall time (s) | Total cost (USD) |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...ARMS.map((arm) => {
          const a = g.arms[arm];
          return `| ${[arm, a.model, a.effort, a.cards, percent(a.solveRate), percent(a.regressionRate), a.medianWallSeconds ?? 'n/a', usd(a.totalCostUsd)].join(' | ')} |`;
        }), '');
    }
    if (c.unpaired.length) lines.push('Left out of the pairs (one arm\'s card only):', '', ...c.unpaired.map((u) => `- ${u.task}: ${u.arms.join(', ')} card only`), '');
  }
  return lines.join('\n');
}

export function replayReport({ work: workDir } = {}) {
  if (!workDir) throw new Error('bench-replay report needs --work <dir>');
  const work = path.resolve(workDir);
  const cards = readCards(work);
  const list = cohorts(cards);
  const report = path.join(work, 'report.md');
  const scorecard = path.join(work, 'scorecard.json');
  const text = markdown(list, cards.length);
  fs.writeFileSync(report, text);
  writeJsonAtomic(scorecard, { schema: 1, cards, cohorts: list });
  return { work, report, scorecard, cohorts: list, text };
}
