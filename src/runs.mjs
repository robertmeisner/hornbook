import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './util.mjs';

export function report(project, { days = '7', end = new Date().toISOString().slice(0, 10) } = {}) {
  if (!/^[1-9]\d*$/.test(days) || !Number.isSafeInteger(Number(days))) throw new Error(`invalid days: ${days}`);
  const last = new Date(`${end}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(end) || !Number.isFinite(+last) || last.toISOString().slice(0, 10) !== end) throw new Error(`invalid end: ${end}`);
  const firstDate = new Date(+last - (Number(days) - 1) * 86400000);
  if (!Number.isFinite(+firstDate)) throw new Error(`invalid days: ${days}`);
  const first = firstDate.toISOString().slice(0, 10);
  const file = path.join(project, '.harness/runs.jsonl');
  let content;
  try { content = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; content = null; }
  const latest = new Map(); let unreadableLines = 0, notReported = 0;
  for (const line of (content ?? '').split('\n').filter(Boolean)) {
    try { const x = JSON.parse(line); if (x?.run && x.verdict) latest.set(x.run, x); } catch { unreadableLines++; }
  }
  const groups = new Map(), bindings = new Map();
  for (const entry of latest.values()) {
    let record;
    try { record = typeof entry.artifacts === 'string' && readJson(path.join(entry.artifacts, 'run-record.json'), null); } catch { record = null; }
    if (!record || typeof record !== 'object') { notReported++; continue; }
    const day = typeof record.startedAt === 'string' && Number.isFinite(Date.parse(record.startedAt)) ? new Date(record.startedAt).toISOString().slice(0, 10) : null;
    if (!day || day < first || day > end) continue;
    const workflow = record.workflow ?? entry.workflow; const key = JSON.stringify([day, workflow]);
    const rows = groups.get(key) ?? []; rows.push({ record, verdict: entry.verdict }); groups.set(key, rows);
    const seen = new Set();
    for (const [node, b] of Object.entries(record.bindings ?? {})) {
      const k = JSON.stringify([day, workflow, node.replace(/-r\d+$/, ''), b?.provider ?? null, b?.requestedModel ?? null, b?.effort ?? null]); seen.add(k);
    }
    if (!seen.size) seen.add(JSON.stringify([day, workflow, 'no binding recorded', null, null, null]));
    for (const k of seen) bindings.set(k, (bindings.get(k) ?? 0) + 1);
  }
  const metric = (values, median = false) => {
    const v = values.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
    return { value: v.length ? median ? (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2 : v.reduce((a, b) => a + b, 0) : null, count: v.length };
  };
  const rows = [...groups].map(([key, entries]) => {
    const [day, workflow] = JSON.parse(key);
    const rounds = (r) => {
      const prefix = workflow === 'harness-task' ? 'review' : workflow === 'harness-groom' ? 'draft' : null;
      if (!prefix) return null;
      const ns = Object.entries(r.nodes ?? {}).filter(([n, s]) => s === 'completed' && new RegExp(`^${prefix}-r\\d+$`).test(n)).map(([n]) => Number(n.match(/\d+$/)[0]));
      return ns.length ? Math.max(...ns) : null;
    };
    const vals = (f, med = false) => metric(entries.map(({ record }) => f(record)), med);
    return { day, workflow, runs: entries.length, passed: entries.filter(e => e.verdict === 'passed').length, passedFirstTime: entries.filter(e => e.verdict === 'passed' && (!['harness-task', 'harness-groom'].includes(workflow) || rounds(e.record) === 1)).length,
      wallMs: vals(r => Date.parse(r.completedAt) - Date.parse(r.startedAt), true), rounds: vals(rounds, true), usd: vals(r => r.costUsd), input: vals(r => r.tokens?.run?.input), cached: vals(r => r.tokens?.run?.cacheRead), nonCached: vals(r => { const t = r.tokens?.run; return t?.input != null && t?.cacheRead != null && t.input >= t.cacheRead ? t.input - t.cacheRead : null; }), output: vals(r => r.tokens?.run?.output) };
  }).sort((a, b) => a.day.localeCompare(b.day) || a.workflow.localeCompare(b.workflow));
  const steps = [...bindings].map(([k, runs]) => { const [day, workflow, step, provider, model, effort] = JSON.parse(k); return { day, workflow, step, provider, model, effort, runs }; }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return { first, last: end, missing: content === null, notReported, unreadableLines, rows, steps };
}

export function formatReport(r) {
  const cell = (v, runs) => v.value === null ? '–' : `${v.value}${v.count < runs ? ` (${v.count} of ${runs} runs)` : ''}`;
  const lines = [`Runs ${r.first} to ${r.last} UTC; ${r.notReported} not reported; ${r.unreadableLines} unreadable lines${r.missing ? '; .harness/runs.jsonl missing' : ''}`, 'Day | Workflow | Runs | Passed | Passed first time | Median wall ms | Median rounds | USD | Input (all) | Cached | Non-cached | Output'];
  for (const x of r.rows) lines.push([x.day, x.workflow, x.runs, x.passed, x.passedFirstTime, ...['wallMs', 'rounds', 'usd', 'input', 'cached', 'nonCached', 'output'].map(k => cell(x[k], x.runs))].join(' | '));
  lines.push('', 'Day | Workflow | Step | Provider | Requested model | Effort | Runs');
  for (const x of r.steps) lines.push([x.day, x.workflow, x.step, x.provider ?? '–', x.model ?? '–', x.effort ?? '–', x.runs].join(' | '));
  return lines.join('\n');
}
