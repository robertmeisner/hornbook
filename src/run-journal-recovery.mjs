import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runRows } from '../components/backlog/lib/groom.mjs';
import { journalIdentity, journalReview, reviewText, scanJournal } from '../components/backlog/lib/run-journal.mjs';
import { workflowStep } from './agent-session.mjs';
import { laterProgram } from '../components/backlog/lib/process-tree.mjs';
import { archonJson } from './archon.mjs';
import { TERMINAL_RUN } from './run-resume.mjs';
import { otherEngineTaskRows } from './run-prepare.mjs';
import { taskScript } from './task-branch.mjs';
import { isOperatorStop, operatorStops } from './run-stops.mjs';
import { settledRunLine } from './verdict-recording.mjs';
import { authorize, directory, readRegular, windowsPrivacy } from './delivery-lock-recovery.mjs';
import { blocking, journalFiles, lockDir } from './integrate.mjs';
import { launchesOf } from './quota-failover.mjs';
import { currentWorkflow, STATE_DIRS, stateRel, statePath } from './names.mjs';
import { ACTIVE, RUN_ID, supervisorProcess, lockRecord, taskIdInRun, taskLaunchInventory } from './task-launch.mjs';
import { git, sha256 } from './util.mjs';

const checks = 'Independently reconcile original host launches, Archon history, run and stop records and ledger decisions. '
  + 'Stop all writers across checkouts, hosts and containers. Keep work blocked if any evidence is uncertain.';
const conflict = reason => { throw new Error(reason + '. ' + checks); };
// The two reasons hb itself marks a task result unfinished with (src/verdict-recording.mjs); a finished task settles them (DH-2171).
const SETTLED_UNFINISHED = ['receipts not recorded', 'delivery or receipts refused'];

// The task's stage through the installed task reader that authorize has just verified; null when it cannot be read.
function taskStage(project, id) {
  try {
    return taskScript(project, ['show', id, '--json'],
      { script: path.join(project, stateRel(project, 'bin/task.mjs')), env: { ...process.env, HB_FETCH_WINDOW: '0' } })?.derived?.stage ?? null;
  } catch { return null; }
}

// Every task id the ledger holds, read once through the same verified task reader; null when it cannot be read (DH-2174).
function ledgerTaskIds(project) {
  try {
    const { tasks } = taskScript(project, ['list', '--all', '--json'],
      { script: path.join(project, stateRel(project, 'bin/task.mjs')), env: { ...process.env, HB_FETCH_WINDOW: '0' } });
    return new Set(tasks.map(task => task.id));
  } catch { return null; }
}

function snapshot(project, actor) {
  const file = statePath(project, 'runs.jsonl');
  const identity = journalIdentity(file);
  const { bytes, info } = readRegular(file);
  const { rows, ranges } = scanJournal(bytes);
  if (!ranges.length) throw new Error('no damaged journal entries to review');
  const review = journalReview(project, bytes, ranges, actor);
  if (directory(project) !== path.dirname(path.dirname(review.acknowledgement))) conflict('Unsafe project directory');
  if (identity !== review.identity) conflict('Journal replaced while reading');
  return { review, rows, token: sha256(JSON.stringify([review, String(info.ctimeNs)])) };
}

function checkWriters(project, review, held) {
  const dir = path.dirname(path.dirname(review.acknowledgement));
  if (fs.readdirSync(dir).some(name => /^(start-|build-|launch-|admission|delivery-|delivery\.lock\.)|\.takeover$/.test(name) || (!held && name === 'delivery.lock')))
    conflict('Outstanding launch or delivery reservation');
  const locks = git(project, 'for-each-ref', '--count=1', '--format=%(refname)', 'refs/hb/record/');
  if (!locks.ok || locks.stdout.trim()) conflict('Cannot rule out an active run recorder');
  const folder = lockDir(project);
  if (fs.lstatSync(folder, { throwIfNoEntry: false }) && fs.readdirSync(folder).some(name => /\.lock(?:\.recover)?$/.test(name)))
    conflict('Outstanding integration reservation');
  const integrations = new Map();
  for (const { j, file } of journalFiles(project, file => JSON.parse(readRegular(file).bytes))) {
    if (!j?.run || blocking(j) || path.basename(file) !== j.run + '.json' || currentWorkflow(j.workflow) !== 'hornbook-integrate')
      conflict('Unresolved integration journal');
    integrations.set(j.run, j);
  }
  return integrations;
}

function checkHandoffs(rows, settled) {
  for (const [index, row] of rows.entries()) {
    const handoff = row.quotaHandoff;
    if (handoff?.state !== 'intent') continue;
    const { intent, occurrence } = handoff;
    if (!row.run || !intent || !occurrence) conflict('Incomplete quota handoff');
    const later = rows.slice(index + 1);
    const attempts = later.filter(r => r.run === row.run && r.quotaHandoff?.intent === intent &&
      r.quotaHandoff.occurrence === occurrence).map(r => r.quotaHandoff);
    const successors = new Set(launchesOf(later, intent).map(r => {
      const source = r.quotaSource ?? r.deliveryLaunch.quotaSource;
      if (source.run !== row.run || source.occurrence !== occurrence) conflict('Conflicting quota handoff');
      return r.run;
    }));
    for (const h of attempts) if (h.state === 'started') successors.add(h.successor);
    if (attempts.some(h => h.state === 'held' && h.noStart === true)) {
      if (successors.size) conflict('Conflicting quota handoff');
    } else if (successors.size !== 1 || successors.has(row.run) || !settled.has([...successors][0]))
      conflict('Unresolved quota handoff');
  }
}

// Refinement runs settled by a complete retirement (DH-2138): launched for one task as hornbook-groom, never paused, and
// retired by the last line that names the run, with a valid time. Any other or partial evidence leaves the run open.
function retiredRefinements(rows) {
  const byRun = Map.groupBy(rows.filter(row => typeof row.run === 'string' && row.run), row => row.run);
  const retired = new Set();
  for (const [run, named] of byRun) {
    const last = named.at(-1);
    const launches = named.slice(0, -1).filter(row => (row.token && row.log) || row.deliveryLaunch || row.task);
    const tasks = new Set(launches.map(row => row.deliveryLaunch?.task ?? row.task));
    const [task] = tasks;
    if (settledRunLine(last)?.verdict === 'retired' && Number.isFinite(Date.parse(last.retiredAt)) &&
        (last.workflow == null || currentWorkflow(last.workflow) === 'hornbook-groom') &&
        launches.length && launches.every(row => currentWorkflow(row.workflow) === 'hornbook-groom') &&
        tasks.size === 1 && typeof task === 'string' && task.trim() && !named.some(row => row.verdict === 'paused'))
      retired.add(run);
  }
  return retired;
}

// Old finished runs settled by a complete retirement that kept Archon's final status (DH-2163): the last line naming the run
// is a retirement with a valid time and a terminal archonStatus, whatever its workflow, pause or task. Returns run -> line;
// the review still holds each to Archon's listing.
function historicalRetirements(rows) {
  const last = new Map();
  for (const row of rows) if (typeof row.run === 'string' && row.run) last.set(row.run, row);
  return new Map([...last].filter(([, row]) => settledRunLine(row)?.verdict === 'retired' &&
    Number.isFinite(Date.parse(row.retiredAt)) && TERMINAL_RUN.includes(row.archonStatus)));
}

function reconcile(project, { review, rows }, held) {
  const integrations = checkWriters(project, review, held);
  const stops = operatorStops(project, rows);
  if ([...stops.values()].some(row => !['abandoned', 'resumed'].includes(row.operatorStopResolution))) conflict('Unresolved operator stop');
  // Retirements are judged below by their own rules, so runRows reads the launches without them (DH-2315).
  const { runs, intents } = runRows(rows.filter(row => row.retired !== true));
  const historical = historicalRetirements(rows);
  const retired = new Set([...retiredRefinements(rows), ...historical.keys()]);
  if (intents.size || [...runs].some(([id, run]) => run.started && !run.ended && !retired.has(id)))
    conflict('Unresolved journal launch');
  const settled = new Set(), launches = new Map(), logs = new Map(), results = new Map(), unfinished = new Set();
  for (const row of rows) {
    if (row.deliveryLaunch && (!row.deliveryLaunch.task || !row.deliveryLaunch.branch)) conflict('Incomplete launch evidence');
    if ((row.launch || row.log || row.stopped || row.operatorStop || row.verdict) && !row.run) conflict('Unnamed launch or stop');
    if (row.stopped && !rows.some(result => result.run === row.run && result.verdict && result.artifacts))
      conflict('Unresolved stop without a run result');
    if (row.deliveryLaunch && row.run) {
      const prior = launches.get(row.run);
      if (prior && prior !== row.deliveryLaunch.task) conflict('Conflicting host launch tasks');
      launches.set(row.run, row.deliveryLaunch.task);
    }
    if (row.run && row.verdict) results.set(row.run, row);
    // A log the journal names under the former state folder is the same file in the current one (DH-2178).
    if (row.log && row.run) logs.set(path.dirname(row.log) === path.join(project, STATE_DIRS[1]) ? statePath(project, path.basename(row.log)) : row.log, row.run);
    if (row.run && (['passed', 'blocked', 'interrupted', 'failed'].includes(row.verdict) || retired.has(row.run))) settled.add(row.run);
  }
  checkHandoffs(rows, settled);
  for (const [id, run] of runs) {
    if ((run.paused && !historical.has(id)) || (run.started && !settled.has(id))) conflict('Unresolved run or stop');
  }
  for (const [id, row] of results) {
    if (currentWorkflow(row.workflow) !== 'hornbook-task' || historical.has(id)) continue;
    if (!launches.has(id)) conflict('Task result lacks host launch evidence');
    if (!row.artifacts) conflict('Cannot verify the task run record');
    let record;
    try {
      const file = path.join(row.artifacts, 'run-record.json');
      record = JSON.parse(readRegular(file).bytes);
      if (row.verdict === 'passed' && fs.lstatSync(path.join(row.artifacts, 'implement-stop.json'), { throwIfNoEntry: false }))
        conflict('Unexpected implementation stop');
    } catch { conflict('Cannot verify local task result'); }
    if (record?.run !== id || record.verdict !== row.verdict || (record.unfinished && !SETTLED_UNFINISHED.includes(record.unfinished)) ||
        record.provenance?.criteriaSnapshot?.id !== launches.get(id) || (record.operatorStop && !record.operatorStopResolution))
      conflict('Conflicting local task result or stop');
    if (record.unfinished) unfinished.add(launches.get(id));
  }
  for (const task of unfinished) if (!['DONE', 'CLOSED'].includes(taskStage(project, task))) conflict('Conflicting local task result or stop');
  let inventory;
  try {
    inventory = taskLaunchInventory(project, null, (dir, args) => {
      const result = archonJson(dir, args);
      if (result.scopeFallback) throw new Error();
      return result;
    }).concat(otherEngineTaskRows(project, null));
  } catch { conflict('Cannot verify Archon inventory'); }
  for (const [id, row] of historical) {
    const listed = inventory.find(run => run.id === id);
    if (!listed) conflict(`Archon does not list retired run ${id}`);
    if (listed.status !== row.archonStatus) conflict(`Archon lists retired run ${id} as ${listed.status}, not ${row.archonStatus} as retired`);
  }
  let ledgerIds;
  for (const run of inventory) {
    // Another project's finished build in a shared Archon home: hb cannot attribute it and the ledger lacks its task (DH-2174).
    const named = taskIdInRun(run.user_message);
    if (named && TERMINAL_RUN.includes(run.status) && run.attributionUnknown && !run.possibleConflict && currentWorkflow(run.workflow_name) === 'hornbook-task') {
      if (ledgerIds === undefined) ledgerIds = ledgerTaskIds(project);
      if (ledgerIds && !ledgerIds.has(named)) continue;
    }
    if (ACTIVE.includes(run.status) || run.status === 'paused' || run.possibleConflict) conflict('Active or uncertain Archon run');
    const stop = stops.get(run.id);
    if (isOperatorStop(run) || (stop && currentWorkflow(stop.workflow) !== currentWorkflow(run.workflow_name)) ||
        (stop?.operatorStopResolution === 'abandoned' && run.status !== 'cancelled'))
      conflict('Unresolved or conflicting Archon operator stop');
    if (currentWorkflow(run.workflow_name) === 'hornbook-task' && !historical.has(run.id) &&
        (!launches.has(run.id) || !settled.has(run.id) || taskIdInRun(run.user_message) !== launches.get(run.id)))
      conflict('Archon build lacks a matching host launch and result');
  }
  const state = statePath(project);
  for (const name of fs.readdirSync(state).filter(name => /^last-run-.*\.log$/.test(name))) {
    const log = path.join(state, name);
    const text = readRegular(log).bytes.toString();
    if (/^last-run-\d+(?:-[a-f0-9]{16})?\.log$/.test(name) && !logs.has(log)) {
      const ids = new Set(Array.from(text.matchAll(new RegExp(RUN_ID, 'g')), match => match[1]));
      if (ids.size !== 1) conflict('Unresolved foreground launch log');
      const [id] = ids;
      const journal = integrations.get(id);
      const run = inventory.find(r => r.id === id);
      if (!run || run.attributionUnknown || !settled.has(id) || currentWorkflow((results.get(id) ?? historical.get(id))?.workflow) !== currentWorkflow(run.workflow_name)
          || (currentWorkflow(run.workflow_name) === 'hornbook-integrate' && (!journal?.message || journal.message !== run.user_message)))
        conflict('Unresolved foreground launch log');
      continue;
    }
    const pid = Number(text.match(/^supervisor-pid (\d+)$/m)?.[1]);
    const dead = Number.isSafeInteger(pid) && pid > 0 && (supervisorProcess(pid).state === 'dead' || laterProgram(pid, fs.statSync(log).mtimeMs));
    const run = logs.get(log);
    // A launch that started no run (DH-2178): its log names none, and its supervisor is dead or, with no pid line, it is over an hour old.
    if (!run && !RUN_ID.test(text) && (dead || (!/^supervisor-pid /m.test(text) && Date.now() - Number(fs.statSync(log).mtimeMs) > 3600e3))) continue;
    // Older releases wrote no exit line, and a killed supervisor writes none: a dead one and a settled run suffice (DH-2163, DH-2178).
    if (!run || !dead || (!/^archon exited /m.test(text) && !historical.has(run) && !rows.some(row => row.run === run && settledRunLine(row))))
      conflict('Unresolved host launch log');
  }
}

function persist(review, recheck) {
  const file = review.acknowledgement, dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(dir) !== dir) conflict('Unsafe acknowledgement directory');
  if (process.platform === 'win32') windowsPrivacy(true, dir);
  else if (fs.statSync(dir).mode & 0o077) conflict('Acknowledgement directory must be private');
  const tmp = path.join(dir, randomUUID());
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, reviewText(review, tmp));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    if (fs.lstatSync(file, { throwIfNoEntry: false })) journalIdentity(file);
    recheck();
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function recoverRunJournal(project, opts) {
  const actor = opts.as, expected = opts['expect-journal'];
  const apply = expected !== undefined;
  if (apply !== !!opts['confirm-reconciled'] || apply !== !!opts['confirm-inactive-everywhere'])
    throw new Error('apply requires --expect-journal, --confirm-reconciled and --confirm-inactive-everywhere');
  if (apply && workflowStep(project)) throw new Error('a workflow step cannot recover its protected project');
  const authority = () => authorize(project, actor, 'the run journal');
  authority();
  const initial = snapshot(project, actor);
  if (!apply) {
    reconcile(project, initial, false);
    const { ranges, length } = initial.review;
    return { length, count: ranges.length, ranges: ranges.slice(0, 10), checks, token: initial.token };
  }
  const lock = path.join(path.dirname(path.dirname(initial.review.acknowledgement)), 'delivery.lock');
  const holder = lockRecord(lock, 'run-journal', actor);
  if (holder.blocked) conflict('Cannot establish exclusive ownership');
  try { fs.writeFileSync(lock, holder.body, { flag: 'wx', mode: 0o600 }); }
  catch { conflict('Cannot exclude other writers'); }
  try {
    const recheck = () => {
      authority();
      const current = snapshot(project, actor);
      if (current.token !== expected || initial.token !== expected || readRegular(lock).bytes.toString() !== holder.body)
        conflict('Stale preview or lost exclusion');
      checkWriters(project, current.review, true);
      return current;
    };
    const current = recheck();
    reconcile(project, current, true);
    persist(current.review, recheck);
    return { acknowledgement: current.review.acknowledgement, count: current.review.ranges.length };
  } finally { holder.release(lock); }
}
