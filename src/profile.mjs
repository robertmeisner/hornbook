// DH-1279: one task's timeline from evidence hb already keeps: the ledger replay (stage stays and human-decision waits),
// the run journal and run records, each run's timing.jsonl and the kept step transcripts, all read by readMetricSources.
// Reads only. Missing or unreadable evidence is a named gap on its row, never a zero, and no command text leaves here.
import { STATUSES } from '../components/backlog/lib/format.mjs';
import { iso, NS_PER_MS } from './metrics.mjs';
import { medianMs } from './metrics-tools.mjs';

export const TOOL_KINDS = ['test', 'read', 'edit', 'other'];
const TEST = new Set(['npm test', 'node test', 'pytest']);
const READ = new Set(['Read', 'Grep', 'Glob', 'LS', 'NotebookRead', 'WebFetch', 'rg', 'grep', 'find', 'ls', 'cat', 'head', 'tail', 'wc', 'diff', 'jq']);
const EDIT = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch']);
// Kinds from the tool family metrics-tools already gives each call (classifyCommand for shell calls).
export const toolKind = (tool) => (TEST.has(tool) ? 'test' : READ.has(tool) ? 'read' : EDIT.has(tool) ? 'edit' : 'other');
// The workflow step whose stop check or gate ran a check, by the phase timing.jsonl records; required-check has none.
const PHASE_STEP = { 'stop-quick': 'implement', 'stop-verify': 'implement', verify: 'verify', 'post-fix': 'review-cycle', 'final-gate': 'final-gate' };

const ms = (ns) => Number(ns / NS_PER_MS);
const byStart = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
function merged(list) {
  const out = [];
  for (const [s, e] of [...list].sort(byStart)) {
    const last = out.at(-1);
    if (last && s <= last[1]) { if (e > last[1]) last[1] = e; } else out.push([s, e]);
  }
  return out;
}
const clip = (list, [s, e]) => merged(list.map(([a, b]) => [a > s ? a : s, b < e ? b : e]).filter(([a, b]) => b > a));
const covered = (list) => list.reduce((n, [a, b]) => n + (b - a), 0n);

function stagesOf(sources, task, now) {
  const runs = merged(sources.runs.filter((r) => r.task === task && r.completedAt !== null && r.completedAt > r.startedAt)
    .map((r) => [r.startedAt, r.completedAt]));
  const waits = sources.ledger.waitIntervals.filter((w) => w.task === task).map((w) => [w.start, w.end ?? now]);
  const unrecorded = unrecordedRuns(sources, task).filter((x) => x.at !== null);
  return sources.ledger.stageIntervals.filter((s) => s.task === task).map((s) => [s.start, s]).sort(byStart).map(([, s]) => {
    const stay = [s.start, s.end ?? now];
    const work = clip(runs, stay), wait = clip(waits, stay);
    const lengthMs = stay[1] > stay[0] ? ms(stay[1] - stay[0]) : 0;
    const workingMs = ms(covered(work));
    const gaps = unrecorded.filter((x) => x.at >= stay[0] && x.at < stay[1]).map((x) => `run ${x.run} has no run record`);
    return {
      stage: s.stage, start: iso(s.start), end: s.end === null ? null : iso(s.end), lengthMs, workingMs, waitingMs: lengthMs - workingMs,
      // Person wait is the part of waiting a human decision held: the ledger's wait intervals outside run time.
      personWaitMs: ms(covered(wait) - covered(work.flatMap((x) => clip(wait, x)))), gaps,
    };
  });
}

// Runs the journal launched for the task that have no readable final record: still going, or record missing or invalid.
function unrecordedRuns(sources, task) {
  const recorded = new Set(sources.runs.map((r) => r.run));
  const out = [];
  for (const [run, tasks] of sources.launchTasks ?? []) {
    if (!tasks.has(task) || recorded.has(run)) continue;
    const launch = sources.launches.find((l) => l.run === run);
    const status = sources.statuses.filter((s) => s.run === run).at(-1);
    out.push({ run, workflow: launch?.workflow ?? null, at: launch?.at ?? null, verdict: status?.verdict ?? null });
  }
  return out;
}

const tokensOf = (u) => (u && u.input !== null && u.output !== null ? { input: u.input, cacheRead: u.cacheRead, output: u.output } : null);

function stepRows(r) {
  const evidence = new Map(r.toolEvidence.steps.filter((e) => e.step).map((e) => [e.step, e]));
  const timed = new Map();
  for (const t of r.steps) timed.set(t.node, [...timed.get(t.node) ?? [], t.durationMs]);
  const placed = new Set();
  const rows = [...new Set([...timed.keys(), ...evidence.keys()])].map((step) => {
    const gaps = [];
    const times = timed.get(step);
    if (!times) gaps.push('no step time');
    const node = r.usage.nodes?.find((n) => n.node === step) ?? null;
    const e = evidence.get(step);
    const ai = Boolean(e || r.bindings?.[step]?.provider);
    const tokens = tokensOf(node);
    if (ai && !tokens) gaps.push('no usage recorded');
    const checks = r.timing.executions.filter((x) => PHASE_STEP[x.phase] === step)
      .map((x) => ({ check: x.check, tier: x.tier, phase: x.phase, durationMs: x.durationMs }));
    if (checks.length) placed.add(step);
    let tools = null;
    if (e) {
      const source = e.sourceKind === 'claude-transcript' ? 'transcript' : 'Archon log';
      if (e.sourceCoverage === 'unavailable') gaps.push(e.sourceStatus === 'missing' ? `no ${source}` : `${source} ${e.sourceStatus}`);
      else {
        if (e.sourceCoverage === 'partial') gaps.push(`partial ${source}`);
        tools = { testMs: 0, readMs: 0, editMs: 0, otherMs: 0, totalMs: 0, calls: e.calls.length };
        let untimed = 0;
        for (const call of e.calls) {
          if (call.durationMs === null) { untimed++; continue; }
          tools[`${toolKind(call.tool)}Ms`] += call.durationMs;
          tools.totalMs += call.durationMs;
        }
        if (untimed) gaps.push(`${untimed} tool calls without a time`);
      }
    }
    return { step, wallMs: times ? times.reduce((a, b) => a + b, 0) : null, attempts: times?.length ?? 0, ai,
      tokens, usd: node?.usd ?? null, checks, tools, gaps };
  });
  const otherChecks = r.timing.executions.filter((x) => !placed.has(PHASE_STEP[x.phase]))
    .map((x) => ({ check: x.check, tier: x.tier, phase: x.phase, durationMs: x.durationMs }));
  return { rows, otherChecks };
}

function runRow(r) {
  const gaps = [];
  if (r.completedAt === null) gaps.push('no end time');
  const t = r.timing.gaps;
  if (t.invalid) gaps.push(`${t.invalid} unreadable timing entries`);
  if (t.untimed) gaps.push(`${t.untimed} checks without a time`);
  if (t.replaced) gaps.push(`${t.replaced} reused checks whose source is gone`);
  const tokens = tokensOf(r.usage);
  if (!tokens) gaps.push('no usage recorded');
  const { rows, otherChecks } = stepRows(r);
  return { workflow: r.workflow, run: r.run, verdict: r.verdict, startedAt: iso(r.startedAt), completedAt: r.completedAt === null ? null : iso(r.completedAt),
    wallMs: r.wallMs, tokens, usd: r.usage.usd, steps: rows, otherChecks, gaps };
}

function ledgerOf(sources) {
  const status = sources.ledger.coverage.status;
  if (status !== 'readable') throw new Error(`the ledger history is ${status}; nothing to profile`);
  return sources.ledger;
}

// The profile of one task as plain data. `now` (ns) ends a stay the task has not left.
export function profileTask(sources, task, now) {
  const ledger = ledgerOf(sources);
  if (!ledger.tipModel?.tasks?.has(task)) throw new Error(`task ${task} is not in the ledger`);
  const gaps = [];
  if (ledger.coverage.incompleteHistory) gaps.push('ledger history is incomplete');
  if (sources.coverage.journal.status !== 'readable') gaps.push(`run journal is ${sources.coverage.journal.status}`);
  const runs = sources.runs.filter((r) => r.task === task).sort((a, b) => byStart([a.startedAt], [b.startedAt])).map(runRow);
  for (const x of unrecordedRuns(sources, task)) {
    runs.push({ workflow: x.workflow, run: x.run, verdict: x.verdict, startedAt: x.at === null ? null : iso(x.at), completedAt: null,
      wallMs: null, tokens: null, usd: null, steps: [], otherChecks: [], gaps: ['no run record'] });
  }
  return { task, stages: stagesOf(sources, task, now), runs, gaps };
}

// Per-stage medians over the tasks whose first DONE is at or after `since` (ns). A task's stays in one stage are summed.
export function profileSince(sources, since, now) {
  const ledger = ledgerOf(sources);
  const first = new Map();
  for (const c of ledger.completions) if (!first.has(c.task)) first.set(c.task, c.at);
  const tasks = [...first].filter(([, at]) => at >= since).map(([task]) => task).sort();
  const samples = new Map();
  for (const task of tasks) {
    const sums = new Map();
    for (const s of stagesOf(sources, task, now)) {
      const x = sums.get(s.stage) ?? { workingMs: 0, waitingMs: 0, personWaitMs: 0 };
      for (const k of Object.keys(x)) x[k] += s[k];
      sums.set(s.stage, x);
    }
    for (const [stage, x] of sums) samples.set(stage, [...samples.get(stage) ?? [], x]);
  }
  const stages = STATUSES.filter((s) => samples.has(s)).map((stage) => {
    const list = samples.get(stage);
    return { stage, tasks: list.length, workingMs: medianMs(list.map((x) => x.workingMs)),
      waitingMs: medianMs(list.map((x) => x.waitingMs)), personWaitMs: medianMs(list.map((x) => x.personWaitMs)) };
  });
  return { since: iso(since), tasks, stages };
}

const cell = (v) => (v === null || v === undefined ? 'unknown' : String(v));
const gapCell = (gaps) => (gaps.length ? gaps.join('; ') : '-');
const tokenCell = (t) => (t ? `${t.input}/${t.output}` : 'unknown');
const table = (title, head, rows) => [title, head.join(' | '), ...rows.map((r) => r.map(cell).join(' | '))];

export function formatProfile(p) {
  const steps = p.runs.flatMap((r) => r.steps.map((s) => [r.run, s.step, s.wallMs, s.ai ? tokenCell(s.tokens) : '-', s.ai ? s.usd : '-',
    ...(s.tools ? [s.tools.testMs, s.tools.readMs, s.tools.editMs, s.tools.otherMs, s.tools.totalMs] : Array(5).fill(s.ai ? null : '-')), gapCell(s.gaps)]));
  const checks = p.runs.flatMap((r) => [...r.steps.flatMap((s) => s.checks.map((c) => [r.run, s.step, c])), ...r.otherChecks.map((c) => [r.run, '-', c])]
    .map(([run, step, c]) => [run, step, c.check, c.tier, c.phase, c.durationMs]));
  return [
    `Profile of ${p.task} (read only; times in ms; "unknown" and a gap name evidence that is missing)`,
    ...table('Stages', ['stage', 'start', 'end', 'length ms', 'working ms', 'waiting ms', 'person wait ms', 'gaps'],
      p.stages.map((s) => [s.stage, s.start, s.end ?? 'open', s.lengthMs, s.workingMs, s.waitingMs, s.personWaitMs, gapCell(s.gaps)])),
    ...table('Runs', ['workflow', 'run', 'verdict', 'start', 'end', 'wall ms', 'tokens in/out', 'USD', 'gaps'],
      p.runs.map((r) => [r.workflow, r.run, r.verdict, r.startedAt, r.completedAt, r.wallMs, tokenCell(r.tokens), r.usd, gapCell(r.gaps)])),
    ...table('Steps', ['run', 'step', 'wall ms', 'tokens in/out', 'USD', 'test ms', 'read ms', 'edit ms', 'other ms', 'tool ms', 'gaps'], steps),
    ...table('Checks', ['run', 'step', 'check', 'tier', 'phase', 'duration ms'], checks),
    `Gaps: ${gapCell(p.gaps)}`,
  ].join('\n');
}

export function formatSince(s) {
  return [
    `Stage medians over ${s.tasks.length} tasks first DONE since ${s.since} (read only; times in ms)`,
    ...table('Stages', ['stage', 'tasks', 'working ms', 'waiting ms', 'person wait ms'],
      s.stages.map((x) => [x.stage, x.tasks, x.workingMs, x.waitingMs, x.personWaitMs])),
    `Tasks: ${s.tasks.join(', ') || '-'}`,
  ].join('\n');
}
