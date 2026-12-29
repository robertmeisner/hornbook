import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { engineHomes } from './archon-home.mjs';
import { assertStoreSeparate, manifestPath, statePath, within } from './names.mjs';
import { checkoutOf, runOwner } from './report.mjs';
import { readRunJournal, runJournalRows, runRecordReader } from './runs.mjs';
import { UNSUCCESSFUL, cancellation } from './ui-run-reason.mjs';
import { ACTIVE } from './ui-workflows.mjs';
import { sha256, userHome } from './util.mjs';

export const verdicts = new Set(['passed', 'blocked', 'failed', 'cancelled', 'continued', 'interrupted', 'paused', 'launch-failed']);
// DH-2881: how a report names a run; the reader finds the run in a project's journal by the same hash.
export const runHash = (run) => sha256(run);
export const workflows = new Set(['hornbook-task', 'hornbook-groom', 'hornbook-integrate', 'hornbook-recheck',
  'hornbook-judge', 'hornbook-maintain', 'hornbook-conflict', 'hornbook-adjudicate', 'hornbook-retro', 'hornbook-selftest', 'hornbook-tryout']);

// The CLI can start an idle server. Query only the owning home's recorded IDs in memory.
function confirmActivity(dir, latest) {
  const checkout = checkoutOf(dir);
  const launched = new Set(latest.keys());
  const owners = new Set([...latest.values()].map(item => item.archonHome));
  for (const { home } of engineHomes()) {
    if (!owners.has(home)) continue;
    let db;
    try {
      if (within(fs.realpathSync(home), dir)) continue;
      const file = path.join(home, 'archon.db');
      if (!fs.lstatSync(file).isFile()) continue;
      if (['-wal', '-shm', '-journal'].some(suffix =>
        fs.lstatSync(file + suffix, { throwIfNoEntry: false })?.isFile() === false)) continue;
      const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
      db = new DatabaseSync(file, { readOnly: true });
      const lookup = db.prepare(`SELECT status, json_extract(metadata, '$.workflow_source.origin') AS origin
        FROM remote_agent_workflow_runs WHERE id = ?`);
      for (const [id, item] of latest) {
        if (item.archonHome !== home) continue;
        const row = lookup.get(id);
        if (!ACTIVE.has(row?.status)) continue;
        const run = { id, metadata: { workflow_source: { origin: row.origin } } };
        if (runOwner(run, checkout, launched) === 'own') item.status = row.status;
      }
    } catch { /* Missing or incompatible local state leaves the journal result intact. */ }
    finally { db?.close(); }
  }
}

export function runSnapshot(args, opts) {
  const project = process.env.HB_UI_SNAPSHOT_ID;
  const system = os.platform() === 'win32' ? 'windows'
    : os.platform() === 'linux' && /microsoft|wsl/i.test(os.release()) ? 'wsl' : null;
  const target = opts.project?.[0] ?? '.';
  if (!system || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(project) || process.env.HB_UI_SOURCES !== undefined
      || args.length || Object.keys(opts).some(k => k !== 'project') || opts.project?.length > 1
      || !target.trim() || /^(?:[\\/]{2}|[a-z]:[^\\/])/i.test(target)
      || (system === 'wsl' && /[\\:]/.test(target))) throw new Error('invalid selection');
  const dir = fs.realpathSync(target);
  if ((system === 'wsl' && /^\/mnt\/[a-z](\/|$)/i.test(dir)) || dir.startsWith('\\\\')
      || !fs.lstatSync(manifestPath(dir)).isFile() || !fs.lstatSync(statePath(dir)).isDirectory()
      || !fs.lstatSync(statePath(dir, 'runs.jsonl')).isFile()) throw new Error('invalid project');

  assertStoreSeparate(dir, userHome());
  const attempts = new Map(), latest = new Map(), homes = new Map(), launched = new Set();
  let damaged = false;
  for (const { row, invalid } of runJournalRows(readRunJournal(dir))) {
    if (invalid) { damaged = true; continue; }
    if (typeof row?.run === 'string' && row.archonHome) homes.set(row.run, row.archonHome);
    // DH-2932: a paused run that was given up gets this line and no verdict; one Archon still lists keeps its state below.
    if (row?.cancelLaunch && !row.verdict) {
      const item = latest.get(row.run);
      if (item && (!item.verdict || item.verdict === 'paused')) item.status = 'cancelled';
    }
    if (!row?.launch && !row?.verdict) continue;
    const attempt = row.attempt ?? 0;
    if (typeof row.run !== 'string' || !/^[\w-]{1,128}$/.test(row.run)
        || !Number.isSafeInteger(attempt) || attempt < 0) { damaged = true; continue; }
    const key = row.run + '#' + attempt;
    // hb writes a pause without a time, because its run has not ended.
    if (row.verdict && row.at == null && launched.has(key)) continue;
    if (typeof row.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(row.at)
        || !Number.isFinite(Date.parse(row.at))) { damaged = true; continue; }
    if (row.launch) launched.add(key);
    if (!row.verdict && attempts.has(key)) continue;
    const { run, task = attempts.get(key)?.task, workflow, verdict } = row;
    const item = { run, task, workflow, verdict, attempt, at: new Date(row.at).toISOString(),
      status: verdicts.has(verdict) ? verdict : 'unknown', row };
    attempts.set(key, item);
    if ((latest.get(row.run)?.attempt ?? -1) <= attempt) latest.set(row.run, item);
  }
  for (const [id, item] of latest) {
    if (item.verdict && item.verdict !== 'paused') latest.delete(id);
    else item.archonHome = homes.get(id);
  }
  if (latest.size) {
    try { confirmActivity(dir, latest); } catch { /* Unconfirmed launches remain unknown. */ }
  }
  const newest = [...attempts.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100);
  // DH-2897: whether somebody cancelled a run can need its record, so only an unsuccessful one opens it.
  const readRecord = runRecordReader(dir);
  for (const item of newest) {
    if (UNSUCCESSFUL.has(item.status) && cancellation(item.row, readRecord(item.row.artifacts).record)) item.status = 'cancelled';
  }
  const runs = newest.map(row => ({
    run: runHash(row.run), attempt: sha256(row.run + '#' + row.attempt), at: row.at, status: row.status,
    ...(typeof row.task === 'string' && /^[A-Z]{1,10}-[1-9]\d{0,8}$/.test(row.task) && { task: row.task }),
    ...(workflows.has(row.workflow) && { workflow: row.workflow }),
  }));
  return { version: 1, system, project, observedAt: new Date(Date.now()).toISOString(), runs,
    warnings: damaged ? ['journal-damage'] : [] };
}
