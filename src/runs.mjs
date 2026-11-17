import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './util.mjs';
import { statePath, stateRel } from './names.mjs';

export function calculateReport(content, records, { days = '7', end, now = new Date() } = {}) {
  end ??= now.toISOString().slice(0, 10);
  if (!/^\d+$/.test(days) || !Number.isSafeInteger(Number(days)) || Number(days) < 1) throw new Error(`invalid days: ${days}`);
  const last = new Date(`${end}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(end) || !Number.isFinite(+last) || last.toISOString().slice(0, 10) !== end) throw new Error(`invalid end: ${end}`);
  const firstDate = new Date(+last - (Number(days) - 1) * 86400000);
  if (!Number.isFinite(+firstDate)) throw new Error(`invalid days: ${days}`);
  const first = firstDate.toISOString().slice(0, 10);
  const latest = new Map(); let unreadableLines = 0, notReported = 0;
  for (const line of (content ?? '').split('\n').filter(Boolean)) {
    try { const x = JSON.parse(line); if (typeof x?.run === 'string' && x.verdict) latest.set(x.run, x); } catch { unreadableLines++; }
  }
  const groups = new Map(), bindings = new Map(), cache = new Map();
  for (const entry of latest.values()) {
    const record = records.get(entry.run);
    if (!record || typeof record !== 'object' || Array.isArray(record)) { notReported++; continue; }
    const day = typeof record.startedAt === 'string' && Number.isFinite(Date.parse(record.startedAt)) ? new Date(record.startedAt).toISOString().slice(0, 10) : null;
    if (!day || day < first || day > end) continue;
    const workflow = typeof record.workflow === 'string' ? record.workflow : typeof entry.workflow === 'string' ? entry.workflow : '(unknown)'; const key = JSON.stringify([day, workflow]);
    const rows = groups.get(key) ?? []; rows.push({ record, verdict: entry.verdict }); groups.set(key, rows);
    const seen = new Set();
    for (const [node, b] of Object.entries(record.bindings && typeof record.bindings === 'object' ? record.bindings : {})) {
      const k = JSON.stringify([day, workflow, node.replace(/-r\d+$/, ''), b?.provider ?? null, b?.requestedModel ?? null, b?.effort ?? null]); seen.add(k);
    }
    if (!seen.size) seen.add(JSON.stringify([day, workflow, 'no binding recorded', null, null, null]));
    for (const k of seen) bindings.set(k, (bindings.get(k) ?? 0) + 1);
    // Cache use per step over the whole window. An aggregate node is skipped because the steps inside it are counted;
    // cache writes come from the binding, the only place the run record keeps them.
    const nodes = Array.isArray(record.tokens?.nodes) ? record.tokens.nodes : [];
    const outer = new Set(nodes.map((n) => n?.includedIn).filter((x) => typeof x === 'string'));
    const counted = new Set();
    for (const n of nodes) {
      if (typeof n?.node !== 'string' || n.use === 'none' || outer.has(n.node)) continue;
      const reported = n.use === 'reported' && Number.isInteger(n.input) && Number.isInteger(n.cacheRead) && n.cacheRead >= 0 && n.input >= n.cacheRead;
      const write = record.bindings?.[n.node]?.tokens?.cacheWrite;
      for (const step of [ALL_STEPS, n.node]) {
        const k = JSON.stringify([workflow, step]);
        const c = cache.get(k) ?? { workflow, step, runs: 0, steps: 0, input: 0, cacheRead: 0, cacheWrite: 0, writeReported: 0, unknown: 0 };
        if (!counted.has(k)) { counted.add(k); c.runs++; }
        if (!reported) c.unknown++;
        else {
          c.steps++; c.input += n.input; c.cacheRead += n.cacheRead;
          if (Number.isInteger(write) && write >= 0) { c.cacheWrite += write; c.writeReported++; }
        }
        cache.set(k, c);
      }
    }
  }
  const metric = (values, median = false) => {
    const v = values.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
    return { value: v.length ? median ? (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2 : Number(v.reduce((a, b) => a + b, 0).toPrecision(15)) : null, count: v.length };
  };
  const rows = [...groups].map(([key, entries]) => {
    const [day, workflow] = JSON.parse(key);
    const rounds = (r) => {
      const prefix = workflow === 'harness-task' ? 'review' : workflow === 'harness-groom' ? 'draft' : null;
      if (!prefix) return null;
      const ns = Object.entries(r.nodes && typeof r.nodes === 'object' ? r.nodes : {}).filter(([n, s]) => s === 'completed' && new RegExp(`^${prefix}-r\\d+$`).test(n)).map(([n]) => Number(n.match(/\d+$/)[0]));
      return ns.length ? Math.max(...ns) : null;
    };
    const vals = (f, med = false) => metric(entries.map(({ record }) => f(record)), med);
    return { day, workflow, runs: entries.length, passed: entries.filter(e => e.verdict === 'passed').length, passedFirstTime: entries.filter(e => e.verdict === 'passed' && (!['harness-task', 'harness-groom'].includes(workflow) || rounds(e.record) === 1)).length,
      wallMs: vals(r => Date.parse(r.completedAt) - Date.parse(r.startedAt), true), rounds: vals(rounds, true), usd: vals(r => r.costUsd), input: vals(r => r.tokens?.run?.input), cached: vals(r => r.tokens?.run?.cacheRead), nonCached: vals(r => { const t = r.tokens?.run; return Number.isInteger(t?.input) && Number.isInteger(t?.cacheRead) && t.cacheRead >= 0 && t.input >= t.cacheRead ? t.input - t.cacheRead : null; }), output: vals(r => r.tokens?.run?.output) };
  }).sort((a, b) => a.day.localeCompare(b.day) || a.workflow.localeCompare(b.workflow));
  const steps = [...bindings].map(([k, runs]) => { const [day, workflow, step, provider, model, effort] = JSON.parse(k); return { day, workflow, step, provider, model, effort, runs }; }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  const caching = [...cache.values()].map((c) => ({ ...c, share: c.input ? Number((c.cacheRead / c.input).toFixed(4)) : null }))
    .sort((a, b) => a.workflow.localeCompare(b.workflow) || (b.step === ALL_STEPS) - (a.step === ALL_STEPS) || a.step.localeCompare(b.step, 'en', { numeric: true }));
  return { first, last: end, missing: content === null, notReported, unreadableLines, rows, steps, caching };
}

const ALL_STEPS = '(all steps)';

export function report(project, options = {}) {
  const file = statePath(project, 'runs.jsonl');
  let content;
  try { content = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; content = null; }
  const latest = new Map();
  for (const line of (content ?? '').split('\n')) {
    try { const entry = JSON.parse(line); if (typeof entry?.run === 'string' && entry.verdict) latest.set(entry.run, entry); } catch { /* malformed lines are counted by calculateReport */ }
  }
  const records = new Map();
  for (const entry of latest.values()) {
    try { records.set(entry.run, typeof entry.artifacts === 'string' ? readJson(path.resolve(project, entry.artifacts, 'run-record.json'), null) : null); } catch { records.set(entry.run, null); }
  }
  return { ...calculateReport(content, records, options), file: stateRel(project, 'runs.jsonl') };
}

export function formatReport(r) {
  const cell = (v, runs) => v.value === null ? '–' : `${v.value}${v.count < runs ? ` (${v.count} of ${runs} runs)` : ''}`;
  const lines = [`Runs ${r.first} to ${r.last} UTC; ${r.notReported} not reported; ${r.unreadableLines} unreadable lines${r.missing ? `; ${r.file ?? 'runs.jsonl'} missing` : ''}`, 'Day | Workflow | Runs | Passed | Passed first time | Median wall ms | Median rounds | USD | Input (all) | Cached | Non-cached | Output'];
  for (const x of r.rows) lines.push([x.day, x.workflow, x.runs, x.passed, x.passedFirstTime, ...['wallMs', 'rounds', 'usd', 'input', 'cached', 'nonCached', 'output'].map(k => cell(x[k], x.runs))].join(' | '));
  lines.push('', 'Day | Workflow | Step | Provider | Requested model | Effort | Runs');
  for (const x of r.steps) lines.push([x.day, x.workflow, x.step, x.provider ?? '–', x.model ?? '–', x.effort ?? '–', x.runs].join(' | '));
  lines.push('', 'Workflow | Step | Runs | Input (all) | Cache read | Cache write | Cached share | Steps without counts');
  for (const x of r.caching) {
    const write = x.writeReported ? `${x.cacheWrite}${x.writeReported < x.steps ? ` (${x.writeReported} of ${x.steps} steps)` : ''}` : '–';
    lines.push([x.workflow, x.step, x.runs, x.steps ? x.input : '–', x.steps ? x.cacheRead : '–', write, x.share === null ? '–' : `${(x.share * 100).toFixed(1)}%`, x.unknown].join(' | '));
  }
  return lines.join('\n');
}
