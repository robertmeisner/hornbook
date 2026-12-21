import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { archonEnv, archonTry, installedEngineBin } from './archon.mjs';
import { engineHomes } from './archon-home.mjs';
import { assertStoreSeparate, manifestPath, statePath, within } from './names.mjs';
import { checkoutOf, runOwner } from './report.mjs';
import { readRunJournal, runJournalRows } from './runs.mjs';
import { ACTIVE } from './ui-workflows.mjs';
import { sha256, userHome } from './util.mjs';

const verdicts = new Set(['passed', 'blocked', 'failed', 'cancelled', 'continued', 'interrupted', 'paused', 'launch-failed']);
const workflows = new Set(['hornbook-task', 'hornbook-groom', 'hornbook-integrate', 'hornbook-recheck',
  'hornbook-judge', 'hornbook-maintain', 'hornbook-conflict', 'hornbook-adjudicate', 'hornbook-retro', 'hornbook-selftest']);

// Only local installations supply executable and home paths. Never follow a journal pointer.
function confirmActivity(dir, latest) {
  const checkout = checkoutOf(dir);
  const launched = new Set(latest.keys());
  for (const { home, version } of engineHomes()) {
    if (!/^\d+\.\d+\.\d+$/.test(version) || !fs.existsSync(home)) continue;
    const bin = installedEngineBin(version);
    if (!bin || within(fs.realpathSync(home), dir) || within(fs.realpathSync(bin), dir)) continue;
    const listing = archonTry(bin, dir, ['workflow', 'runs', '--limit', '1000', '--json'], 5000, archonEnv(version));
    if (!Array.isArray(listing?.runs)) continue;
    for (const run of listing.runs) {
      const item = latest.get(run?.id);
      if (item && (!item.archonHome || item.archonHome === home) && ACTIVE.has(run.status)
          && runOwner(run, checkout, launched) === 'own') item.status = run.status;
    }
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
  const attempts = new Map(), latest = new Map(), homes = new Map();
  let damaged = false;
  for (const { row, invalid } of runJournalRows(readRunJournal(dir))) {
    if (invalid) { damaged = true; continue; }
    if (typeof row?.run === 'string' && row.archonHome) homes.set(row.run, row.archonHome);
    if (!row?.launch && !row?.verdict) continue;
    const attempt = row.attempt ?? 0;
    if (typeof row.run !== 'string' || !/^[\w-]{1,128}$/.test(row.run)
        || !Number.isSafeInteger(attempt) || attempt < 0
        || typeof row.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(row.at)
        || !Number.isFinite(Date.parse(row.at))) { damaged = true; continue; }
    const key = row.run + '#' + attempt;
    if (!row.verdict && attempts.has(key)) continue;
    const { run, task, workflow, verdict } = row;
    const item = { run, task, workflow, verdict, attempt, at: new Date(row.at).toISOString(),
      status: verdicts.has(verdict) ? verdict : 'unknown' };
    attempts.set(key, item);
    if ((latest.get(row.run)?.attempt ?? -1) <= attempt) latest.set(row.run, item);
  }
  for (const [id, item] of latest) {
    if (item.verdict) latest.delete(id);
    else item.archonHome = homes.get(id);
  }
  if (latest.size) {
    try { confirmActivity(dir, latest); } catch { /* Unconfirmed launches remain unknown. */ }
  }
  const runs = [...attempts.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 100).map(row => ({
    run: sha256(row.run), attempt: sha256(row.run + '#' + row.attempt), at: row.at, status: row.status,
    ...(typeof row.task === 'string' && /^[A-Z]{1,10}-[1-9]\d{0,8}$/.test(row.task) && { task: row.task }),
    ...(workflows.has(row.workflow) && { workflow: row.workflow }),
  }));
  return { version: 1, system, project, observedAt: new Date(Date.now()).toISOString(), runs,
    warnings: damaged ? ['journal-damage'] : [] };
}
