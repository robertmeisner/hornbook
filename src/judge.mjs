// hb judge calibrate (DH-1975): runs the hornbook-judge workflow (DH-1974) on accepted tasks whose outcome people already
// recorded and reports how often the judge agrees with them. A task is known flawed when it was returned after acceptance
// or a repair task links to it (hb task fixes), and known good when it was accepted at least 14 days ago with neither.
// It is never a gate: it writes no ledger state, only its report under the project state folder, and every judge run is
// an ordinary hb run inside the day's spend limit.
import fs from 'node:fs';
import path from 'node:path';
import { criterionTests } from '../components/backlog/lib/criterion-tests.mjs';
import { readActive, releasePath } from './project.mjs';
import { activeRelease, todaySpend } from './archon.mjs';
import { reads } from './bench-replay-select.mjs';
import { builderRoot, startEnv } from './identity.mjs';
import { releaseLimits } from './limits.mjs';
import { readMetricSources } from './metrics.mjs';
import { repairLinks } from './metrics-later-fixes.mjs';
import { statePath } from './names.mjs';
import { git, readJson, runAsync } from './util.mjs';

const JUDGE = 'hornbook-judge';
const DAY_MS = 86400000;
export const GOOD_AFTER_DAYS = 14;
export const DEFAULT_COUNT = 10;
// The hornbook-task steps that write the change; their model is the builder's model.
const BUILD_STEPS = new Set(['implement', 'implement-continue', 'fix']);
const SHA = /^[0-9a-f]{40}$/;
const ACTOR = /^[a-z]+:\S+$/;
const UNKNOWN_BUILDER = {
  none: 'no build run of it is on record',
  mixed: 'its builds ran on more than one model setup (mixed)',
  unknown: 'the release its build started on is not retained or its model setup cannot be read',
};
const usd = (n) => `$${n.toFixed(2)}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Every accepted task: its criteria and newest accept decision from the ledger's tip model that readMetricSources read, and
// the DONE stage from the task script's list. A task's landing is read only when the choice reaches it (landedRange), as
// one task script show per task costs a few tenths of a second and a ledger holds thousands.
export function readCandidates(project, sources) {
  const model = sources.ledger.tipModel;
  if (!model) throw new Error('the ledger history cannot be read, so no accepted task can be chosen');
  const [list] = reads(project, [['list']]);
  return list.tasks.filter((t) => t.stage === 'DONE' && model.tasks.has(t.id)).map((t) => {
    const receipts = model.receipts.get(t.id) ?? [];
    const accepts = receipts.filter((r) => r?.type === 'owner-decision' && r.outcome === 'accept' && typeof r.at === 'string').map((r) => r.at).sort();
    // A task with no landing receipt at all is known unreadable without a show.
    return { id: t.id, title: t.title ?? '', acceptedAt: accepts.at(-1) ?? null, criteria: (model.tasks.get(t.id).sections?.acceptance ?? []).map((c) => c?.text ?? ''), landing: receipts.some((r) => r?.type === 'landing') };
  });
}

// The change that landed for a task, claim baseline to the integrated commit of its first landing receipt, as the judge's
// evidence step reads it; { reason } when it cannot be read.
export function landedRange(project, c) {
  if (c.landing === false) return { reason: 'it has no landing receipt (hb task landing)' };
  let t;
  try { [t] = reads(project, [['show', c.id]]); } catch (e) { return { reason: e.message }; }
  const baseline = t.derived?.claim?.baseline, landing = t.landings?.[0]?.receipt;
  if (!landing) return { reason: 'it has no landing receipt' };
  if (!SHA.test(baseline ?? '')) return { reason: 'it has no claim baseline' };
  let integrated;
  try { integrated = JSON.parse(git(project, 'show', `${t.ledger}:${landing}`).stdout).integrated; } catch { /* named below */ }
  if (!SHA.test(integrated ?? '')) return { reason: `its landing receipt ${landing} is unreadable` };
  for (const sha of [baseline, integrated]) if (!git(project, 'cat-file', '-e', `${sha}^{commit}`).ok) return { reason: `git has no commit ${sha.slice(0, 12)}` };
  return { baseline, integrated };
}

// The provider and model the judge step runs on: the --profile named, else the release's first allowed profile, as hb run
// picks it; a release without profile selection uses its own model map.
export function judgeBinding(project, profile) {
  const release = activeRelease(project);
  const roster = release.providerProfiles?.runtime === 'profile-selection' ? release.providerProfiles.profiles ?? [] : [];
  if (profile !== undefined && !roster.length) throw new Error(`release ${release.id} has no provider profiles to choose from, so --profile ${profile} cannot apply`);
  if (roster.length) {
    const p = profile === undefined ? roster[0] : roster.find((x) => x.id === profile);
    if (!p) throw new Error(`provider profile ${JSON.stringify(profile)} is not allowed by release ${release.id}; allowed profiles: ${roster.map((x) => x.id).join(', ')}`);
    const b = p.models?.[JUDGE]?.judge;
    if (b?.provider && b?.model) return { profile: p.id, provider: b.provider, model: b.model };
  }
  const b = release.archon?.models?.[JUDGE]?.judge ?? { provider: release.archon?.provider, model: release.archon?.model };
  if (!b.provider || !b.model) throw new Error(`release ${release.id} binds no model to ${JUDGE}'s judge step`);
  return { profile: null, provider: b.provider, model: b.model };
}

// One judge run, as startRecheck in src/lane.mjs starts a recheck: hb run, then hb run --wait until it ends.
export async function runJudge(project, { task, actor, profile }, run = runAsync) {
  const hb = (...args) => run(process.execPath, [path.join(builderRoot, 'bin/hb.mjs'), ...args, '--project', project], { cwd: project, ...startEnv(process.env) });
  const parsed = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };
  const reason = (r) => (r.stderr.trim().split('\n').filter((l) => l.startsWith('hb: ')).pop() ?? (r.stderr.trim().split('\n').pop() || `exited ${r.status}`)).replace(/^hb: /, '');
  const s = await hb('run', JUDGE, '--task', task, '--as', actor, ...(profile === undefined ? [] : ['--profile', profile]), '--json');
  const started = parsed(s);
  if (!s.ok || !started?.run) throw new Error(started?.message ?? reason(s));
  const w = await hb('run', '--wait', started.run, '--as', actor, '--json');
  const waited = parsed(w);
  if (!w.ok || waited?.verdict !== 'passed') throw new Error(`run ${started.run}: ${waited?.verdict ? `ended ${waited.verdict}` : reason(w)}`);
  const answer = waited.artifacts ? readJson(path.join(waited.artifacts, 'answer.json'), null) : null;
  if (!Array.isArray(answer?.answers)) throw new Error(`run ${started.run}: its answer.json cannot be read`);
  const b = waited.bindings?.judge;
  return {
    run: started.run, answers: answer.answers, profile: waited.profile?.id ?? null,
    model: b ? `${b.provider}/${b.resolvedModel ?? b.requestedModel}` : null, usd: waited.spend?.usd ?? waited.costUsd ?? null, billing: waited.billing ?? null,
  };
}

// The per-run estimate: the mean charged cost of finished judge runs, else of recheck runs (one reviewer reading one
// change, the nearest kind), else the release's run limit.
function perRun(runs, runUsd) {
  for (const workflow of [JUDGE, 'hornbook-recheck']) {
    const costs = runs.filter((r) => r.workflow === workflow && r.verdict && Number.isFinite(r.usage?.usd) && !r.usage.partial).map((r) => r.usage.usd);
    if (costs.length) return { usd: costs.reduce((a, b) => a + b, 0) / costs.length, source: `the mean of ${plural(costs.length, `finished ${workflow} run`)}` };
  }
  return { usd: runUsd, source: 'the release\'s run limit, as no judge or recheck run has finished' };
}

// The builder's model from the task's build cohort (src/metrics-cohorts.mjs); { unknown } when it cannot be told.
function builderOf(cohorts, id) {
  const key = cohorts.taskCohort(id);
  if (UNKNOWN_BUILDER[key]) return { unknown: UNKNOWN_BUILDER[key] };
  const steps = (cohorts.entries.get(key)?.steps ?? []).filter((s) => BUILD_STEPS.has(s.step));
  if (!steps.length) return { unknown: 'its build setup names no implementing step' };
  return { models: [...new Set(steps.map((s) => `${s.provider}/${s.model}`))] };
}

export async function calibrate(project, { count, profile, sameModel = false, actor } = {}, deps = {}) {
  if (!ACTOR.test(actor ?? '') || actor === 'pool:agents') throw new Error('name who starts the judge runs with --as <host>:<name>');
  if (count !== undefined && !/^[1-9]\d*$/.test(count)) throw new Error(`--count needs a positive whole number, not "${count}"`);
  const n = count === undefined ? DEFAULT_COUNT : Number(count);
  const now = deps.now ?? new Date();
  const print = deps.print ?? (() => {});
  const judgeModel = deps.judgeModel ?? judgeBinding(project, profile);
  const sources = deps.sources ?? readMetricSources(project);
  const candidates = deps.candidates ?? readCandidates(project, sources);
  const landed = deps.landed ?? ((t) => landedRange(project, t));
  const judge = deps.judge ?? ((t) => runJudge(project, { task: t.id, actor, profile }));

  const returned = new Set((sources.ledger.regressions ?? []).map((r) => r.task));
  const repairs = new Map();
  for (const l of repairLinks(sources.ledger).links) repairs.set(l.task, [...(repairs.get(l.task) ?? []), l.repair]);
  const days = (at) => Math.floor((now.getTime() - Date.parse(at)) / DAY_MS);
  const newest = (a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? '') || a.id.localeCompare(b.id);
  const untested = candidates.filter((c) => c.criteria.some((text) => !criterionTests(text).length));
  const flawedPool = untested.filter((c) => returned.has(c.id) || repairs.has(c.id)).map((c) => ({
    ...c, known: 'flawed', knownWhy: [returned.has(c.id) && 'returned after acceptance', repairs.has(c.id) && `linked to repair ${repairs.get(c.id).join(', ')}`].filter(Boolean).join('; '),
  })).sort(newest);
  const goodPool = untested.filter((c) => !returned.has(c.id) && !repairs.has(c.id) && c.acceptedAt && days(c.acceptedAt) >= GOOD_AFTER_DAYS)
    .map((c) => ({ ...c, known: 'good', knownWhy: `accepted ${days(c.acceptedAt)} days ago, with no return or repair` })).sort(newest);

  const judgeName = `${judgeModel.provider}/${judgeModel.model}`;
  const leftOut = [];
  // Walks a pool newest first, leaving out (and naming) what cannot be judged, until it holds max tasks.
  const walk = (pool, max) => {
    const picked = [];
    for (const c of pool) {
      if (picked.length >= max) break;
      const range = landed(c);
      if (range.reason) { leftOut.push({ id: c.id, reason: `its landed change cannot be read: ${range.reason}` }); continue; }
      const b = builderOf(sources.cohorts, c.id);
      // shortcut: compares the model names as the release maps them, so an alias and a full id of one model differ; resolve aliases if a project mixes them.
      const same = Boolean(b.models?.includes(judgeName));
      if (same && !sameModel) { leftOut.push({ id: c.id, reason: `built by the judge's own model ${judgeName}; --same-model judges it` }); continue; }
      picked.push({ ...c, ...range, builder: b.models?.join(', ') ?? null, builderUnknown: b.unknown ?? null, sameModel: same });
    }
    return picked;
  };
  const flawed = walk(flawedPool, Math.floor(n / 2));
  const good = walk(goodPool, n);
  const goodN = Math.min(good.length, n - flawed.length);
  // At most half are known flawed: never more flawed tasks than good ones.
  const chosen = [...good.slice(0, goodN), ...flawed.slice(0, Math.min(flawed.length, goodN))].sort(newest);
  const limits = deps.limits ?? releaseLimits(releasePath(project, readActive(project).release));
  const each = perRun(sources.runs ?? [], limits.runUsd);
  const estimate = { usd: each.usd * chosen.length, perRun: each.usd, source: each.source };
  if (!chosen.length) print('no accepted task has a known outcome, a criterion no test checks and a readable change; no judge run started');
  else {
    const spend = deps.spend ?? todaySpend(project);
    if (spend.unavailable) throw new Error(`refused: today's spend cannot be read (${spend.unavailable}), so the day limit cannot be kept`);
    const charged = spend.chargedUsd ?? 0;
    if (charged + estimate.usd > limits.dayUsd) {
      throw new Error(`refused: ${plural(chosen.length, 'task')} at an estimated ${usd(estimate.usd)} plus today's charged spend of ${usd(charged)} would pass the day limit of ${usd(limits.dayUsd)} (limits.dayUsd); ask for fewer with --count or try another day`);
    }
    print(`${plural(chosen.length, 'task')} to judge, estimated ${usd(estimate.usd)} (${usd(each.usd)} a run, ${each.source}); today's charged spend is ${usd(charged)} of the ${usd(limits.dayUsd)} day limit`);
  }

  const tasks = [];
  for (const t of chosen) {
    const row = { id: t.id, title: t.title, acceptedAt: t.acceptedAt, known: t.known, knownWhy: t.knownWhy, builder: t.builder, builderUnknown: t.builderUnknown, sameModel: t.sameModel };
    try {
      const r = await judge(t);
      const answers = r.answers.map(({ criterion, verdict, evidence }) => ({ criterion, verdict, evidence }));
      const judged = answers.some((a) => a.verdict === 'not met') ? 'flawed' : 'good';
      tasks.push({ ...row, run: r.run, profile: r.profile, model: r.model, usd: r.usd, billing: r.billing, answers, judged, agrees: judged === t.known });
    } catch (e) {
      tasks.push({ ...row, failed: e.message });
    }
    print(`${t.id}: ${tasks.at(-1).failed ? `the judge run failed: ${tasks.at(-1).failed}` : `judged ${tasks.at(-1).judged}, known ${t.known}`}`);
  }
  const done = tasks.filter((t) => !t.failed);
  const agreed = done.filter((t) => t.agrees).length;
  const partly = done.flatMap((t) => t.answers.filter((a) => a.verdict === 'partly met'));
  const totals = {
    judged: done.length, agreed, agreement: done.length ? agreed / done.length : null,
    falseAlarms: done.filter((t) => t.judged === 'flawed' && t.known === 'good').length,
    misses: done.filter((t) => t.judged === 'good' && t.known === 'flawed').length,
    partlyMet: partly.length, partlyMetTasks: done.filter((t) => t.answers.some((a) => a.verdict === 'partly met')).length,
    failed: tasks.length - done.length, usd: done.reduce((a, t) => a + (Number.isFinite(t.usd) ? t.usd : 0), 0),
  };
  const report = { at: now.toISOString(), count: n, sameModel, judge: judgeModel, estimate, totals, tasks, leftOut };
  const file = statePath(project, 'judge', `calibration-${report.at.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  return { ...report, file };
}

export function calibrateText(r) {
  const t = r.totals;
  const lines = r.tasks.map((x) => {
    const builder = x.builderUnknown ? `builder's model unknown: ${x.builderUnknown}` : `built on ${x.builder}${x.sameModel ? ', the judge\'s own model' : ''}`;
    if (x.failed) return `${x.id} known ${x.known}: the judge run failed: ${x.failed} (${builder})`;
    const answers = x.answers.map((a) => `#${a.criterion} ${a.verdict}`).join(', ');
    return `${x.id} known ${x.known}, judged ${x.judged}${x.agrees ? '' : ' (disagrees)'}: ${answers}; ${x.profile ?? 'no profile'} ${x.model ?? 'model not recorded'} ${Number.isFinite(x.usd) ? usd(x.usd) : 'cost not recorded'}; ${builder}`;
  });
  // One line per reason, naming every task left out for it.
  const reasons = new Map();
  for (const l of r.leftOut) reasons.set(l.reason, [...(reasons.get(l.reason) ?? []), l.id]);
  for (const [reason, ids] of reasons) lines.push(`left out ${ids.join(', ')}: ${reason}`);
  lines.push(
    t.judged ? `agreed on ${t.agreed} of ${plural(t.judged, 'task')} (${Math.round(t.agreement * 100)}%); ${plural(t.falseAlarms, 'false alarm')} (judged flawed, known good); ${t.misses} miss${t.misses === 1 ? '' : 'es'} (judged good, known flawed); ${plural(t.partlyMet, 'partly met answer')} on ${plural(t.partlyMetTasks, 'task')}` : 'no task was judged',
    `${t.failed ? `${plural(t.failed, 'judge run')} failed; ` : ''}charged ${usd(t.usd)} against an estimate of ${usd(r.estimate.usd)}; kept in ${r.file}`,
  );
  return lines.join('\n');
}
