// hb replay (DH-1269): re-derive the verdicts of recent recorded runs under a release's gates, read only. It reads the run
// journal and each run's run-record.json and calls no model, Archon or network service. Cost figures and check selection
// are not replayed: the record does not keep what they need.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './util.mjs';
import { currentWorkflow } from './names.mjs';
import { readActive, releasePath } from './project.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';
import { settledRunLine } from './verdict-recording.mjs';
import { recordedVerdict, startProblems } from './run-verify.mjs';

const GATE_LINE = /^gate \S+ is \S+$/;

// An installed release id (the active one by default) or an already parsed release.json object.
function selectRelease(project, release) {
  if (release && typeof release === 'object') return release;
  const id = release ?? readActive(project).release;
  if (!id) throw new Error('no active harness in this project');
  const file = path.join(releasePath(project, id), 'release.json');
  // The id must name a folder directly under releases, as readRelease requires.
  if (typeof id !== 'string' || !/^[\w+-][\w.+-]*$/.test(id) || !fs.existsSync(file)) throw new Error(`release ${id} is not installed in this project`);
  return readJson(file);
}

export function replayRuns(project, { limit = 20, release } = {}) {
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`--limit needs a positive whole number, not "${limit}"`);
  const selected = selectRelease(project, release);
  const active = readActive(project).release;
  const latest = new Map();
  const retired = new Set();
  let line = 0;
  for (const { row } of runJournalRows(readRunJournal(project))) {
    line++;
    if (settledRunLine(row)?.verdict === 'retired') retired.add(row.run);
    // The rule of latestVerdicts (src/runs.mjs): a run's latest line that carries a verdict; other lines are never selected.
    if (typeof row?.run === 'string' && row.verdict) latest.set(row.run, { row, line });
  }
  // Newest `at` first; a line without one (a paused run's) sorts oldest, and a tie goes to the later journal line.
  const time = ({ row }) => { const t = row.at == null ? NaN : Date.parse(row.at); return Number.isNaN(t) ? -Infinity : t; };
  const runs = [...latest.values()].sort((a, b) => (time(b) - time(a)) || b.line - a.line).slice(0, limit);
  const readRecord = runRecordReader(project);
  const replayed = [], skipped = [], changes = [];
  for (const { row } of runs) {
    const { record } = readRecord(row.artifacts);
    const reason = row.verdict === 'interrupted' ? 'interrupted' : retired.has(row.run) ? 'retired' : !record ? 'no record'
      : record.operatorStop || !record.nodes || typeof record.nodes !== 'object' ? 'operator stop' : null;
    if (reason) { skipped.push({ run: row.run, reason }); continue; }
    replayed.push(row.run);
    const workflow = record.workflow ?? row.workflow;
    const problems = Array.isArray(record.problems) ? record.problems : [];
    const recordedGates = problems.filter((p) => GATE_LINE.test(p)).sort();
    // Gates are derived only for a run on the active release, so a gate an earlier release added is not reported again
    // on every upgrade; a profiled or refusal-repaired run keeps its own, as the profile's gate list is not recorded.
    const required = selected.gates?.[workflow];
    const derive = record.provenance?.release === active && !record.profile && record.outcome !== 'refusal-repaired' && required?.length;
    const gates = derive
      ? required.filter((g) => record.nodes[g] !== 'completed').map((g) => `gate ${g} is ${record.nodes[g] ?? 'absent'}`).sort()
      : recordedGates;
    const verdict = recordedVerdict({
      stopped: record.stopped,
      start: currentWorkflow(workflow) === 'hornbook-task' ? startProblems(record.provenance, { commit: record.baseline }) : [],
      status: record.archonStatus ?? record.status,
      problems: [...problems.filter((p) => !GATE_LINE.test(p)), ...gates],
      repaired: record.outcome === 'refusal-repaired',
    });
    if (JSON.stringify(gates) !== JSON.stringify(recordedGates)) changes.push({ run: row.run, workflow, kind: 'gate', recorded: recordedGates, derived: gates });
    if (verdict !== row.verdict) changes.push({ run: row.run, workflow, kind: 'verdict', recorded: row.verdict, derived: verdict });
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  changes.sort((a, b) => cmp(a.run, b.run) || cmp(a.kind, b.kind));
  const ok = changes.length === 0;
  return {
    release: selected.id ?? null, limit, replayed, skipped, changes, ok,
    fingerprint: ok ? null : crypto.createHash('sha256').update(JSON.stringify(changes)).digest('hex'),
  };
}

export function replayText(r) {
  const show = (v) => (Array.isArray(v) ? (v.length ? v.join('; ') : 'none') : v);
  return [
    `replay under release ${r.release}: ${r.replayed.length} run(s) replayed, ${r.skipped.length} skipped, ${r.changes.length} change(s)`,
    ...r.changes.map((c) => `  ${c.run} ${c.workflow} ${c.kind}: ${show(c.recorded)} -> ${show(c.derived)}`),
    ...r.skipped.map((s) => `  skipped ${s.run}: ${s.reason}`),
    r.ok ? 'no verdict or gate changes' : `fingerprint ${r.fingerprint}`,
  ].join('\n');
}
