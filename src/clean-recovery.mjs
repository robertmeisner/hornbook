// A continuation recommendation can move on to another launch before that launch has delivered anything.
// Decide custody for each checkout first. Only the advice for a proven source uses the task's next step.
import fs from 'node:fs';
import path from 'node:path';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { journalLines, listedArtifactsOf, quotaCustodyRefusal, routeChange, runRoute, settledRunLine, taskScript } from './archon.mjs';
import { currentWorkflow } from './names.mjs';
import { taskIdInRun } from './task-launch.mjs';

const build = name => currentWorkflow(name) === 'hornbook-task';
const uuid = value => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const fullVersion = value => /^[0-9a-f]{64}$/.test(value);
const matchesLaunch = (p, run, proof) => p?.run === run && build(p.workflow) && taskIdInRun(p.task) === proof.task
  && p.criteriaSnapshot?.id === proof.task && p.criteriaSnapshot.version === proof.version.slice(0, 12)
  && ['branch', 'baseline', 'claimBaseline', 'release'].every(k => p[k] === proof[k]);
const unreadable = Symbol('unreadable');
function artifact(dir, name) {
  if (!dir) return null;
  try {
    const data = JSON.parse(fs.readFileSync(path.join(dir, name + '.json'), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : unreadable;
  } catch (e) { return e.code === 'ENOENT' ? null : unreadable; }
}

// The ledger id is the one the plan fetched, or the one the removal's lock just verified.
export function recoveryCheck(project, { ledger, runs, holds, key, foreign, ownerProblem }) {
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && key(a) === key(b);
  const tasks = new Map();
  function taskAt(id) {
    if (!ledger || !id) return null;
    if (!tasks.has(id)) {
      const env = { ...process.env, HB_TASK_CACHE: 'read', HB_PROJECT: path.resolve(project) };
      delete env.GIT_DIR;
      const show = taskScript(project, ['show', id, '--ref', ledger, '--json'], { env });
      if (show.ledger !== ledger || show.id !== id || !fullVersion(show.version) || show.derived?.version !== show.version) return null;
      tasks.set(id, show);
    }
    return tasks.get(id);
  }

  // A resume opens the same run again. A verdict from before it, a held recording or a refused
  // delivery cannot release the earlier checkout, even if Archon already says completed.
  function settled(row) {
    const { run, deliveryLaunch: proof } = row;
    const listed = runs.filter(other => other.id === run);
    const next = listed[0];
    if (listed.length !== 1 || next.status !== 'completed' || !build(next.workflow_name) || taskIdInRun(next.user_message) !== proof.task
      || foreign(next) || ownerProblem(next) || holds.some(h => h.run === run || h.branch === proof.branch || same(h.workingPath, next.working_path))) return false;
    const history = rows.filter(item => item.run === run);
    if (history.find(item => item.deliveryLaunch) !== row) return false;
    const last = history.findLast(item => item.verdict || item.retired || item.recovery || item.deliveryLaunch);
    if (settledRunLine(last)?.verdict !== 'passed' || !Number.isFinite(Date.parse(last.at)) || last.stopped || last.outcome
      || history.some(item => item.recovery && item.attempt > (last.attempt ?? 0))) return false;
    const listedDir = listedArtifactsOf(next);
    const dir = last.artifacts ?? listedDir;
    if (listedDir && !same(dir, listedDir)) return false;
    const result = artifact(dir, 'run-record');
    return result?.run === run && result.status === 'completed' && result.verdict === 'passed' && !result.unfinished
      && !result.stopped && !result.operatorStop && matchesLaunch(result.provenance, run, proof)
      && (result.attempt ?? 0) === (last.attempt ?? 0) && (!result.workingPath || same(result.workingPath, next.working_path))
      && [next.completed_at, result.completedAt].every(time => time == null || Date.parse(time) === Date.parse(last.at))
      && !quotaCustodyRefusal(project, run, { settlement: true });
  }

  let rows;
  function reason(wt, r) {
    const run = r.id;
    const history = rows.filter(row => row.run === run);
    const launch = history.findLast(row => build(row.workflow) && row.deliveryLaunch)?.deliveryLaunch;
    const dir = history.findLast(row => row.artifacts)?.artifacts;
    const listed = listedArtifactsOf(r);
    const artifacts = dir || listed;
    const stop = artifact(artifacts, 'implement-stop');
    const diagnostic = artifact(artifacts, 'implement-diagnostic');
    const record = artifact(artifacts, 'run-record');
    const id = taskIdInRun(r.user_message) ?? launch?.task ?? record?.provenance?.criteriaSnapshot?.id ?? taskIdInRun(record?.provenance?.task);
    const prefix = `coordinator recovery for ${id ?? 'unknown task'}, run ${run}`;
    const inspect = why => `${prefix}: ${why}. Inspect the run journal and original artifacts before continuing`;
    const signal = stop || diagnostic === unreadable || diagnostic?.coordinatorItems || diagnostic?.pendingDecision
      || history.some(row => row.stopCause === 'question') || record?.problems?.some(p => /^review not started: coordinator/.test(p));
    if (!signal && (!launch || diagnostic || !history.some(row => row.verdict === 'blocked'))) return null;
    const show = taskAt(id);
    if (!show) return inspect('current claim evidence is unavailable');
    const { version, derived, interpretations = [] } = show;
    const { claim, stage } = derived;
    if (claim === null || ['DONE', 'CLOSED'].includes(stage)) return null;
    if (!claim?.receipt || !claim.actor?.id || !claim.baseline) return inspect('claim evidence is incomplete');
    const actor = claim.actor.id;
    if (launch?.task === id && (launch.claimReceipt && launch.claimReceipt !== claim.receipt
      || fullVersion(launch.version) && launch.version !== version)) return null;
    if (!signal && record && record !== unreadable && !interpretations.some(d => d.run === run)) return null;
    const matches = proof => proof?.task === id && proof.version === version && proof.actor === actor
      && proof.claimReceipt === claim.receipt && proof.claimBaseline === claim.baseline && proof.branch && proof.baseline && proof.release;
    if (!matches(launch)) return inspect('managed launch or claim proof is missing or inconsistent');
    if (!uuid(run) || !build(r.workflow_name) || taskIdInRun(r.user_message) !== id || !same(r.working_path, wt.path)
      || launch.branch !== wt.branch || (r.checkout_baseline && r.checkout_baseline.commit !== launch.baseline)
      || runs.filter(other => other.id === run).length !== 1 || dir && listed && !same(dir, listed))
      return inspect('run, artifacts or checkout disagree with the launch');
    const route = runRoute(project);
    if (routeChange(route, launch)) return inspect('workflow route changed');
    try { readRunJournal(project); } catch { return inspect('run journal proof is unavailable'); }
    if (quotaCustodyRefusal(project, run)) return inspect('quota custody is unresolved');
    const later = rows.slice(rows.findIndex(row => row.run === run && row.deliveryLaunch) + 1);
    if (later.some(row => uuid(row.run) && row.run !== run && build(row.workflow) && matches(row.deliveryLaunch)
      && !routeChange(route, row.deliveryLaunch) && settled(row))) return null;

    const adoption = later.findLast(row => row.deliveryLaunch?.continuation?.mode === 'adopt' && row.deliveryLaunch.continuation.sourceRun === run);
    const started = history.findLast(row => row.recovery === 'adopt' && row.state === 'started' && row.continuedBy);
    const successor = started?.continuedBy ?? adoption?.run;
    if (successor) {
      const users = runs.filter(other => other.id === successor);
      const next = users[0];
      if (uuid(successor) && successor !== run && users.length === 1 && build(next.workflow_name) && !foreign(next)
        && same(next.working_path, wt.path) && taskIdInRun(next.user_message) === id
        && (!adoption || adoption.run === successor && matches(adoption.deliveryLaunch) && adoption.deliveryLaunch.branch === wt.branch))
        return `${prefix}: adopted by ${successor}. Continue with hb run --check ${successor} --as ${actor}`;
      return inspect('adoption and checkout evidence disagree');
    }
    if (adoption || history.findLast(row => row.recovery === 'adopt')?.state === 'starting') return inspect('adoption has no bound run');
    if (diagnostic === unreadable || !diagnostic) return inspect('implement-diagnostic.json is missing or unreadable');
    if (!stop || stop === unreadable || !Array.isArray(stop.remaining)) return inspect('implement-stop.json is missing or unreadable');
    const items = stop.coordinatorItems ?? diagnostic.coordinatorItems;
    if (!Array.isArray(items) || !items.length || items.some(q => typeof q !== 'string' || !q.trim())
      || diagnostic.coordinatorItems?.some(q => !items.includes(q))) return inspect('the exact pending items are inconsistent');
    if (record?.run !== run || record.status !== r.status || !same(record.workingPath, wt.path)
      || record.provenance?.criteriaSnapshot?.id !== id || record.verdict !== 'blocked' || record.unfinished)
      return inspect('the run record is missing, unfinished or inconsistent');
    if (!matchesLaunch(artifact(artifacts, 'provenance'), run, launch) || !matchesLaunch(record.provenance, run, launch))
      return inspect('provenance and launch disagree');
    if (r.status !== 'failed' || !['IMPLEMENTING', 'REVIEW'].includes(stage) || !derived.gates?.some(g => g.into === 'IMPLEMENTING' && g.ok)
      || ownerProblem(r) || !/^Backlog task /.test(r.user_message)) return inspect('the source is not ready to continue');
    const advice = stoppedContinuation(project, { id, version, claim, decisions: interpretations });
    if (advice?.run !== run) return inspect('a replacement has not settled');
    if (advice.action === 'resume') return `${prefix}: resume with hb run --resume ${run} --as ${actor}`;
    if (advice.action === 'fresh') return `${prefix}: start fresh with ${advice.nextAction}`;
    if (advice.reason.startsWith('unanswered coordinator items:')) return `${prefix}: see the pending question with hb task next-step ${id} --as ${actor}`;
    return inspect('continuation needs review');
  }

  return (wt, users) => {
    let watch = false;
    for (const r of users) {
      if (!['failed', 'cancelled', 'completed'].includes(r.status) || r.workflow_name && !build(r.workflow_name)) continue;
      rows ??= journalLines(project);
      if (!build(r.workflow_name) && !taskIdInRun(r.user_message) && !rows.some(row => row.run === r.id && build(row.workflow))) continue;
      if (r.status === 'completed' && rows.findLast(row => row.run === r.id && row.verdict)?.verdict === 'passed') continue;
      watch = true;
      try {
        const why = foreign(r) ?? reason(wt, r);
        if (why) return { watch, why };
      } catch {
        return { watch, why: `inspect coordinator recovery for run ${r.id}: task or run evidence could not be verified` };
      }
    }
    return { watch };
  };
}
