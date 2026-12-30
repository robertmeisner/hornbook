// DH-2910: once a check or a background run's supervisor has recorded a verdict, hb also removes the worktrees that other
// finished runs left, as hb clean --yes removes them. Which folders come into question is read from the run list and the
// journal alone, so a project with nothing left over costs no Git status and no task list. In doubt a folder stays: hb
// clean lists it with its reason. Nothing here archives, and nothing changes a verdict or an exit code.
import fs from 'node:fs';
import path from 'node:path';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { isOperatorStop, operatorStops } from './run-stops.mjs';
import { journalLines, settledRunLine } from './verdict-recording.mjs';
import { listedArtifactsOf } from './run-verify.mjs';
import { archonRuns, cleanRemove, fetchedBacklog, journal, key, worktrees } from './clean.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { taskIdInRun } from './task-launch.mjs';
import { git, readJson, writeJsonAtomic } from './util.mjs';

// When each folder was last looked at, so a check that runs out of time leaves the next one the folders it did not reach.
export const LOOKED_FILE = 'clean-looked.json';
const LIMIT_MS = 60_000;
const ENDED = ['completed', 'failed', 'cancelled'];
const FINISHED = ['DONE', 'CLOSED'];
// The workflows whose result is a proposal: only the ledger says whether it was applied or confirmed.
const PROPOSES = ['hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck', 'hornbook-tryout'];

// Each run's settling verdict line, and the run whose checkout an adopting run took over. A resume opens the run again.
function readJournal(rows) {
  const verdicts = new Map();
  const sources = new Map();
  for (const row of rows) {
    if (typeof row.run !== 'string') continue;
    const by = row.deliveryLaunch?.continuation;
    if (by?.mode === 'adopt' || (row.recovery === 'adopt' && row.sourceRun)) sources.set(row.run, row.sourceRun ?? by.sourceRun);
    if (row.recovery === 'adopt' && row.continuedBy) sources.set(row.continuedBy, row.run);
    if (row.recovery === 'resume') verdicts.delete(row.run);
    const verdict = settledRunLine(row)?.verdict;
    if (verdict) verdicts.set(row.run, { verdict, artifacts: row.artifacts });
  }
  return { verdicts, sources };
}

// The folders of finished runs that may go, without those of run runId: { wt, ended }.
function finishedFolders(project, runId) {
  let others;
  try { others = worktrees(project).slice(1).filter((w) => !w.bare && fs.existsSync(w.path)); } catch { return []; }
  if (!others.length) return [];
  const runs = archonRuns(project);
  const rows = journalLines(project);
  const { verdicts, sources } = readJournal(rows);
  const stops = operatorStops(project, rows);
  const byId = new Map(runs.map((r) => [r.id, r]));
  const workflow = (r) => currentWorkflow(r.workflow_name);
  const passed = (r) => r.status === 'completed' && verdicts.get(r.id).verdict === 'passed';
  const over = (r) => ENDED.includes(r.status) && verdicts.has(r.id) && !isOperatorStop(r) && (!stops.has(r.id) || stops.get(r.id).operatorStopResolution);
  const own = byId.get(runId)?.working_path;
  let isPrivate;
  const landingsOnly = () => isPrivate ??= workflowConfig(project, routeGit).alias !== 'origin';
  const folders = [];
  for (const wt of others) {
    const users = runs.filter((r) => r.working_path && key(r.working_path) === key(wt.path));
    if (!users.length || (own && key(own) === key(wt.path))) continue;
    // The run an adoption started from needs the folder until it is finished itself; one Archon does not list never is.
    for (const r of users) {
      const from = sources.get(r.id);
      if (from && !users.some((u) => u.id === from)) users.push(byId.get(from) ?? { id: from });
    }
    if (!users.every(over)) continue;
    // A run that did not pass may still be continued, so it waits for its task; one that names no task waits for a person.
    const tasks = users.filter((r) => !passed(r)).map((r) => taskIdInRun(r.user_message));
    if (tasks.includes(null)) continue;
    if (landingsOnly() && !users.every((r) => passed(r) && journal(project, r.id)?.j)) continue;
    folders.push({ wt, users, tasks, ended: Math.max(...users.map((r) => Date.parse(r.completed_at) || 0)) });
  }
  // A landing's own journal, and any other run's record, say whether receipts and delivery are settled.
  const settled = (r) => {
    if (workflow(r) === 'hornbook-integrate') return Boolean(journal(project, r.id)?.j);
    const { verdict, artifacts } = verdicts.get(r.id);
    if (verdict === 'retired') return true;
    try {
      const record = readJson(path.join(artifacts ?? listedArtifactsOf(r), 'run-record.json'));
      return record.run === r.id && !record.unfinished;
    } catch { return false; }
  };
  let ledger;
  const backlog = () => {
    if (!ledger) {
      try {
        const { stages, receipts } = fetchedBacklog(project);
        ledger = { stages, named: new Set(receipts.map(([, receipt]) => receipt.run)) };
      } catch { ledger = { stages: new Map(), named: new Set() }; }
    }
    return ledger;
  };
  return folders.filter(({ users, tasks }) => users.every(settled)
    && tasks.every((task) => FINISHED.includes(backlog().stages.get(task)))
    && users.every((r) => !passed(r) || !PROPOSES.includes(workflow(r)) || backlog().named.has(r.id)));
}

function readLooks(file) {
  try {
    const looks = readJson(file);
    return looks && typeof looks === 'object' ? looks : {};
  } catch { return {}; }
}

/** Removes the worktrees other finished runs left, each with its run branch where hb clean's rules allow it, and prints one
 * line per removed folder. Folders never looked at come first, the most recently ended of them before the others, then
 * those looked at longest ago; after limitMs no further folder is started. Never throws. */
export function cleanFinished(project, runId, { print = (line) => console.error(line), now = Date.now, limitMs = LIMIT_MS, remove = cleanRemove } = {}) {
  if (process.env.HB_READONLY) return;
  const start = now();
  let problem = null;
  try {
    const folders = finishedFolders(project, runId);
    if (!folders.length) return;
    const file = statePath(project, LOOKED_FILE);
    const looks = readLooks(file);
    const looked = ({ wt }) => Date.parse(looks[key(wt.path)]) || 0;
    // An ignore list from an older release does not name the file, and a check leaves no untracked file behind.
    const keepLooks = git(project, 'check-ignore', '-q', '--', path.relative(project, file)).ok;
    for (const name of Object.keys(looks)) if (!fs.existsSync(name)) delete looks[name];
    for (const { wt } of folders.sort((a, b) => looked(a) - looked(b) || b.ended - a.ended)) {
      if (now() - start >= limitMs) break;
      // Noted before the look, so a folder that stops hb is not the first one again.
      looks[key(wt.path)] = new Date(now()).toISOString();
      try { if (keepLooks) writeJsonAtomic(file, looks); } catch { /* the next check then starts from the same folder */ }
      try {
        const { removed, failed } = remove(project, { only: (i) => (i.kind === 'worktree' ? key(i.path) === key(wt.path) : i.kind === 'branch' && i.name === wt.branch) });
        if (removed.some((i) => i.kind === 'worktree')) print(`removed the folder of a finished run: ${wt.path}`);
        if (failed.length) problem ??= failed[0].reason;
      } catch (e) { problem ??= e; }
    }
  } catch (e) { problem ??= e; }
  if (problem) print(`folders of other finished runs may be left: ${String(problem.message ?? problem).split('\n')[0]}; hb clean lists them`);
}
