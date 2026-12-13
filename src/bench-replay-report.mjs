// hb bench-replay report (DH-1449): reads the cards a replay run wrote (DH-1448) and compares the two arms per model and
// effort cohort (and grader, DH-1656), overall, per size class and per kind of work. Writes report.md and scorecard.json in the work folder and
// changes no card. Reads files only: no arm, grader or model runs. A run with --arms (DH-1657) saves its arms in batch.json;
// each other arm is compared with the first declared, the reference. Without saved arms: harness against direct. The header
// names each arm's setup (DH-1962), and a run saved with --cross-class says so.
import fs from 'node:fs';
import path from 'node:path';
import { comparePairs } from './bench-stats.mjs';
import { exists, readJson, writeJsonAtomic } from './util.mjs';

const DEFAULT_ARMS = ['direct', 'harness'];
export const CARD_FIELDS = ['task', 'arm', 'sizeClass', 'kind', 'model', 'effort', 'setup', 'solved', 'regressed', 'wallSeconds', 'costUsd', 'reviewRounds', 'grader', 'score'];
// Fewer pairs than this in a group are not read as a result.
const MIN_PAIRS = 5;
const SIZE_ORDER = ['S', 'M', 'L', 'XL'];
const SEED = 'hb-bench-replay';

// The arm names with the reference first, and whether the run compares across model classes, from its saved settings.
function readSettings(work) {
  let saved;
  try { saved = readJson(path.join(work, 'batch.json'), null); } catch (e) { throw new Error(`bench-replay report: cannot read ${path.join(work, 'batch.json')}: ${e.message}`); }
  const names = Array.isArray(saved?.arms) ? saved.arms.map((a) => a?.name) : DEFAULT_ARMS;
  if (names.length < 2 || names.some((n) => typeof n !== 'string' || !n)) throw new Error(`bench-replay report: ${path.join(work, 'batch.json')} saves no readable arms`);
  return { names, crossClass: saved?.crossClass === true };
}

function readCards(work, names) {
  const dir = path.join(work, 'cards');
  if (!exists(dir)) throw new Error(`bench-replay report: ${work} holds no cards folder; run hb bench-replay run --work ${work} first`);
  const cards = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    let c;
    try { c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { throw new Error(`bench-replay report: cannot read the card ${path.join(dir, f)}: ${e.message}`); }
    if (typeof c?.task !== 'string' || !names.includes(c.arm)) throw new Error(`bench-replay report: ${path.join(dir, f)} is not a card: it needs a task and an arm of ${names.slice(1).join(', ')} or ${names[0]}`);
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
const costs = (values) => {
  const known = values.filter((x) => typeof x === 'number');
  return {
    totalCostUsd: known.length ? Math.round(known.reduce((a, b) => a + b, 0) * 1e6) / 1e6 : null,
    unknownCosts: values.length - known.length,
  };
};

// One group's comparison of an arm with the reference over their paired tasks: both arms' cards, and comparePairs with
// the reference as plain, so the difference is the arm minus the reference.
function compare(by, value, pairs, cohort, arm, reference) {
  const arms = Object.fromEntries([arm, reference].map((name) => {
    const cards = pairs.map((p) => p.cards[name]);
    return [name, {
      model: cohort.model, effort: cohort.effort, cards: cards.length, solveRate: rate(cards, 'solved'), regressionRate: rate(cards, 'regressed'),
      medianWallSeconds: median(cards.map((c) => c.wallSeconds)), ...costs(cards.map((c) => c.costUsd)),
    }];
  }));
  const scored = (c) => (typeof c.solved === 'boolean' ? { status: 'scored', success: c.solved } : { status: 'ungraded' });
  const attempts = Object.fromEntries(pairs.map((p) => [p.task, { plain: scored(p.cards[reference]), harness: scored(p.cards[arm]) }]));
  const d = comparePairs(pairs.map((p) => p.task), attempts, SEED);
  return {
    by, value, arm, reference, pairs: d.completed, evidence: d.completed < MIN_PAIRS ? 'not enough evidence' : 'sufficient', arms,
    difference: { mean: d.mean, interval95: d.interval95, inconclusive: d.inconclusive, excluded: d.excluded },
  };
}

const ordered = (values, order = []) => [...new Set(values)].sort((a, b) => {
  const [i, j] = [order.indexOf(a), order.indexOf(b)];
  return (i < 0) - (j < 0) || i - j || String(a).localeCompare(String(b));
});

// Cards of another model, effort or grader are another cohort, reported on their own and never pooled (DH-1150, DH-1656).
const cohortKey = (c) => JSON.stringify([c.model, c.effort, c.grader]);
// Per other arm (declared order), its groups against the reference: overall, per size class and per kind of work. A
// task is paired for an arm when both it and the reference have a card; one missing any arm's card is listed as unpaired.
function cohorts(cards, names) {
  const [reference, ...others] = names;
  const keys = ordered(cards.map(cohortKey));
  return keys.map((key) => {
    const [model, effort, grader] = JSON.parse(key);
    const own = cards.filter((c) => cohortKey(c) === key);
    const byTask = new Map();
    for (const c of own) byTask.set(c.task, { ...byTask.get(c.task), [c.arm]: c });
    const unpaired = [...byTask].filter(([, arms]) => !names.every((a) => arms[a])).map(([task, arms]) => ({ task, arms: [...others, reference].filter((a) => arms[a]) }));
    const cohort = { model, effort };
    const groups = others.flatMap((arm) => {
      const pairs = [...byTask].filter(([, arms]) => arms[arm] && arms[reference])
        .map(([task, arms]) => ({ task, cards: arms, sizeClass: arms[arm].sizeClass ?? arms[reference].sizeClass, kind: arms[arm].kind ?? arms[reference].kind }));
      return [
        compare('all', null, pairs, cohort, arm, reference),
        ...ordered(pairs.map((p) => p.sizeClass), SIZE_ORDER).map((s) => compare('sizeClass', s, pairs.filter((p) => p.sizeClass === s), cohort, arm, reference)),
        ...ordered(pairs.map((p) => p.kind)).map((k) => compare('kind', k, pairs.filter((p) => p.kind === k), cohort, arm, reference)),
      ];
    });
    return { model, effort, grader, groups, unpaired };
  });
}

const percent = (x) => (x === null ? 'n/a' : `${Math.round(x * 100)}%`);
const points = (x) => `${(x * 100).toFixed(1)} pp`;
function costText({ totalCostUsd, unknownCosts, cards }) {
  if (totalCostUsd === null) return 'unknown';
  const amount = `$${totalCostUsd.toFixed(2)}`;
  return unknownCosts ? `${amount} known, ${unknownCosts} of ${cards} unknown` : amount;
}
const graderName = (g) => (typeof g === 'string' ? g : `${(g?.command ?? []).join(' ')}${g?.version === undefined ? '' : ` (version ${g.version})`}`);
// A card's setup in words: its profile, its step models, or the run's model.
const setupText = (s) => (s?.profile ? `profile ${s.profile}` : s?.models ? `models ${Object.entries(s.models).map(([k, v]) => `${k} ${v}`).join(', ')}` : "the run's model");
const title = (g) => (g.by === 'all' ? 'Overall' : g.by === 'sizeClass' ? `Size class ${g.value ?? 'unknown'}` : `Kind ${g.value ?? 'unknown'}`);

function markdown(cohortList, cards, names, crossClass) {
  const [reference] = names;
  const lines = ['# hb bench-replay report', '', `- Cards read: ${cards.length}`, `- Cohorts: ${cohortList.length} (each model, effort and grader is reported on its own)`,
    `- A group with fewer than ${MIN_PAIRS} pairs is labelled not enough evidence.`,
    `- The difference is each arm's solve rate minus the solve rate of the reference arm, ${reference}, over the paired tasks, with its 95% bootstrap interval.`,
    ...names.map((arm) => `- Arm ${arm}: ${[...new Set(cards.filter((c) => c.arm === arm).map((c) => setupText(c.setup)))].join('; ') || 'no card'}`),
    ...(crossClass ? ["- Cross-class: the run was started with --cross-class, so for some step the arms' models are of different model classes."] : []), ''];
  for (const c of cohortList) {
    lines.push(`## Cohort ${c.model}, effort ${c.effort}, grader ${graderName(c.grader)}`, '');
    for (const g of c.groups) {
      const d = g.difference;
      const verdict = g.evidence === 'not enough evidence' ? 'not enough evidence' : d.inconclusive ? 'inconclusive' : d.mean > 0 ? `${g.arm} ahead` : `${g.reference} ahead`;
      lines.push(`### ${title(g)}: ${g.arm} minus ${g.reference}`, '',
        `- Pairs: ${g.pairs}; difference ${d.mean === null ? 'n/a' : points(d.mean)} (95% interval ${d.interval95 ? d.interval95.map(points).join(' to ') : 'n/a'}); ${verdict}`, '',
        '| Arm | Model | Effort | Cards | Solve rate | Regression rate | Median wall time (s) | Total cost (USD) |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
        ...[g.arm, g.reference].map((arm) => {
          const a = g.arms[arm];
          return `| ${[arm, a.model, a.effort, a.cards, percent(a.solveRate), percent(a.regressionRate), a.medianWallSeconds ?? 'n/a', costText(a)].join(' | ')} |`;
        }), '');
    }
    if (c.unpaired.length) lines.push('Left out of the pairs (one arm\'s card only):', '', ...c.unpaired.map((u) => `- ${u.task}: ${u.arms.join(', ')} card only`), '');
  }
  return lines.join('\n');
}

export function replayReport({ work: workDir } = {}) {
  if (!workDir) throw new Error('bench-replay report needs --work <dir>');
  const work = path.resolve(workDir);
  const { names: arms, crossClass } = readSettings(work);
  const cards = readCards(work, arms);
  const list = cohorts(cards, arms);
  const report = path.join(work, 'report.md');
  const scorecard = path.join(work, 'scorecard.json');
  const text = markdown(list, cards, arms, crossClass);
  fs.writeFileSync(report, text);
  writeJsonAtomic(scorecard, { schema: 1, reference: arms[0], arms, cards, cohorts: list });
  return { work, report, scorecard, reference: arms[0], arms, cohorts: list, text };
}
