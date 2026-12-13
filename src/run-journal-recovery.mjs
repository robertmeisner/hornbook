import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { runRows } from '../components/backlog/lib/groom.mjs';
import { journalIdentity, journalReview, reviewText, scanJournal } from '../components/backlog/lib/run-journal.mjs';
import { workflowStep } from './agent-session.mjs';
import { archonJson, operatorStops, otherEngineTaskRows } from './archon.mjs';
import { authorize, directory, readRegular, windowsPrivacy } from './delivery-lock-recovery.mjs';
import { currentWorkflow, statePath } from './names.mjs';
import { ACTIVE, lockProcess, lockRecord, taskIdInRun, taskLaunchInventory } from './task-launch.mjs';
import { git, sha256 } from './util.mjs';

const checks = 'Independently reconcile original host launches, Archon history, run and stop records and ledger decisions. '
  + 'Stop all writers across checkouts, hosts and containers. Keep work blocked if any evidence is uncertain.';
const conflict = reason => { throw new Error(reason + '. ' + checks); };

function snapshot(project, actor) {
  const file = statePath(project, 'runs.jsonl');
  const identity = journalIdentity(file);
  const { bytes, info } = readRegular(file);
  const { rows, ranges } = scanJournal(bytes);
  if (!ranges.length) throw new Error('no damaged journal entries to review');
  const review = journalReview(project, bytes, ranges, actor);
  if (directory(project) !== path.dirname(path.dirname(review.acknowledgement))) conflict('Unsafe project directory');
  if (identity !== review.identity) conflict('Journal replaced while reading');
  return { review, rows, bytes, token: sha256(JSON.stringify([review, String(info.ctimeNs)])) };
}

function checkWriters(project, review, held) {
  const dir = path.dirname(path.dirname(review.acknowledgement));
  if (fs.readdirSync(dir).some(name => /^(start-|build-|launch-|admission|delivery\.lock\.)|\.takeover$/.test(name) || (!held && name === 'delivery.lock')))
    conflict('Outstanding launch or delivery reservation');
  const locks = git(project, 'for-each-ref', '--count=1', '--format=%(refname)', 'refs/hb/record/');
  if (!locks.ok || locks.stdout.trim()) conflict('Cannot rule out an active run recorder');
}

function reconcile(project, { review, rows, bytes }, held) {
  checkWriters(project, review, held);
  if ([...operatorStops(project).values()].some(row => !row.operatorStopResolution)) conflict('Unresolved operator stop');
  const { runs, intents } = runRows(bytes.toString());
  if (intents.size || [...runs.values()].some(run => run.started && !run.ended))
    conflict('Unresolved journal launch');
  const settled = new Set(), launches = new Map(), logs = new Set(), results = new Map();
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
    if (row.log && row.run) logs.add(row.log);
    if (row.run && (['passed', 'blocked', 'interrupted', 'failed'].includes(row.verdict) || row.retired)) settled.add(row.run);
  }
  for (const [id, run] of runs) {
    if (run.paused || (run.started && !settled.has(id))) conflict('Unresolved run or stop');
  }
  for (const [id, row] of results) {
    if (currentWorkflow(row.workflow) !== 'hornbook-task') continue;
    if (!launches.has(id)) conflict('Task result lacks host launch evidence');
    if (!row.artifacts) conflict('Cannot verify the task run record');
    let record;
    try {
      const file = path.join(row.artifacts, 'run-record.json');
      record = JSON.parse(readRegular(file).bytes);
      if (row.verdict === 'passed' && fs.lstatSync(path.join(row.artifacts, 'implement-stop.json'), { throwIfNoEntry: false }))
        conflict('Unexpected implementation stop');
    } catch { conflict('Cannot verify local task result'); }
    if (record?.run !== id || record.verdict !== row.verdict || record.unfinished ||
        record.provenance?.criteriaSnapshot?.id !== launches.get(id) || (record.operatorStop && !record.operatorStopResolution))
      conflict('Conflicting local task result or stop');
  }
  const state = statePath(project);
  for (const name of fs.readdirSync(state).filter(name => /^last-run-.*\.log$/.test(name))) {
    const log = path.join(state, name);
    const text = readRegular(log).bytes.toString();
    const pid = Number(text.match(/^supervisor-pid (\d+)$/m)?.[1]);
    if (!logs.has(log) || !/^archon exited /m.test(text) || !Number.isSafeInteger(pid) || pid <= 0 || lockProcess(pid).state !== 'dead')
      conflict('Unresolved host launch log');
  }
  let inventory;
  try {
    inventory = taskLaunchInventory(project, null, (dir, args) => {
      const result = archonJson(dir, args);
      if (result.scopeFallback) throw new Error();
      return result;
    }).concat(otherEngineTaskRows(project, null));
  } catch { conflict('Cannot verify Archon inventory'); }
  for (const run of inventory) {
    if (ACTIVE.includes(run.status) || run.status === 'paused' || run.possibleConflict) conflict('Active or uncertain Archon run');
    if (currentWorkflow(run.workflow_name) === 'hornbook-task' &&
        (!launches.has(run.id) || !settled.has(run.id) || taskIdInRun(run.user_message) !== launches.get(run.id)))
      conflict('Archon build lacks a matching host launch and result');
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
