// A continuation recommendation can move on to another launch before that launch has delivered anything.
// Decide custody for each checkout first. Only the advice for a proven source uses the task's next step.
import fs from 'node:fs';
import path from 'node:path';
import { stoppedContinuation } from '../components/backlog/lib/continuation.mjs';
import { readRunJournal } from '../components/backlog/lib/run-journal.mjs';
import { routeChange, runRoute, taskScript } from './task-branch.mjs';
import { quotaCustodyRefusal } from './run-stops.mjs';
import { journalLines, settledRunLine } from './verdict-recording.mjs';
import { listedArtifactsOf } from './run-verify.mjs';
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
export function recoveryCheck(project, { ledger, receipts, runs, holds, key, foreign, ownerProblem }) {
  const same = (a, b) => typeof a === 'string' && typeof b === 'string' && key(a) === key(b);
  const tasks = new Map();
  const byRun = Map.groupBy(runs, r => r.id);
  let rows, historyOf, launches, damaged;
  function load() {
    try { rows = readRunJournal(project); }
    catch { rows = journalLines(project); damaged = true; }
    historyOf = Map.groupBy(rows, row => row.run);
    launches = Map.groupBy(rows.filter(row => row.run && build(row.workflow) && row.deliveryLaunch?.branch), row => row.deliveryLaunch.branch);
  }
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
    const listed = byRun.get(run) ?? [];
    const next = listed[0];
    if (listed.length !== 1 || next.status !== 'completed' || !build(next.workflow_name) || taskIdInRun(next.user_message) !== proof.task
      || foreign(next) || ownerProblem(next) || holds.some(h => h.run === run || h.branch === proof.branch || same(h.workingPath, next.working_path))) return false;
    const history = historyOf.get(run);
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

  function reason(wt, r, history, source, decision) {
    const run = r.id;
    const launch = source?.deliveryLaunch;
    const dir = history.findLast(row => row.artifacts)?.artifacts;
    const listed = listedArtifactsOf(r);
    const artifacts = dir || listed;
    const stop = artifact(artifacts, 'implement-stop');
    const diagnostic = artifact(artifacts, 'implement-diagnostic');
    const record = artifact(artifacts, 'run-record');
    const named = taskIdInRun(r.user_message);
    const id = launch?.task ?? named ?? record?.provenance?.criteriaSnapshot?.id ?? taskIdInRun(record?.provenance?.task);
    const prefix = `coordinator recovery for ${id ?? 'unknown task'}, run ${run}`;
    const inspect = why => `${prefix}: ${why}. Inspect the run journal and original artifacts before continuing`;
    const blocked = history.some(row => row.verdict === 'blocked');
    const signal = stop || diagnostic === unreadable || diagnostic?.coordinatorItems?.length || diagnostic?.pendingDecision
      || (blocked && launch && !diagnostic && (!record || record === unreadable))
      || (r.status === 'completed' && launch && (record?.continuation?.mode === 'resume' || history.some(row => row.recovery === 'resume')))
      || history.some(row => row.stopCause === 'question') || record?.problems?.some(p => /^review not started: coordinator/.test(p));
    if (launch && dir && listed && !same(dir, listed)) return inspect('the journal and run listing name different artifacts');
    if (!signal && (!id || !blocked)) return null;
    decision.watch = true;
    // Raw receipts narrow the search. Only the task script can confirm a current answer.
    if (!signal && !receipts.some(([, receipt]) => receipt.type === 'interpretation' && receipt.run === run)) return null;
    if (damaged) return inspect('run journal proof is unavailable');
    if (named && named !== id) return inspect('task and launch disagree');
    if (history.some(row => row.deliveryLaunch && ['task', 'version', 'claimReceipt', 'claimBaseline', 'actor', 'branch'].some(k => row.deliveryLaunch[k] !== launch?.[k])))
      return inspect('the journal contains conflicting launch proofs');
    const show = taskAt(id);
    if (!show) return inspect('current claim evidence is unavailable');
    const { version, derived, interpretations = [] } = show;
    const { claim, stage } = derived;
    if (claim === null || ['DONE', 'CLOSED'].includes(stage)) return null;
    if (!claim?.receipt || !claim.actor?.id || !claim.baseline) return inspect('claim evidence is incomplete');
    const actor = claim.actor.id;
    if (launch?.task === id && (typeof launch.claimReceipt === 'string' && launch.claimReceipt.trim() && launch.claimReceipt !== claim.receipt
      || fullVersion(launch.version) && launch.version !== version)) return null;
    // An older run's only surviving evidence of the stop can be the PO's answer.
    if (!signal && !interpretations.some(d => d.run === run && d.taskVersion === version)) return null;
    const matches = proof => proof?.task === id && proof.version === version && proof.actor === actor
      && proof.claimReceipt === claim.receipt && proof.claimBaseline === claim.baseline && proof.branch && proof.baseline && proof.release;
    if (!matches(launch)) return inspect('managed launch or claim proof is missing or inconsistent');
    if (!uuid(run) || !build(r.workflow_name) || named !== id || !same(r.working_path, wt.path)
      || launch.branch !== wt.branch || byRun.get(run)?.length !== 1)
      return inspect('the run listing is missing or disagrees with the launch and checkout');
    if ((r.checkout_baseline ? r.checkout_baseline.commit : record?.baseline) !== launch.baseline)
      return inspect('the checkout baseline is missing or disagrees with the launch');
    const route = runRoute(project);
    if (routeChange(route, launch)) return inspect('workflow route changed');
    if (quotaCustodyRefusal(project, run)) return inspect('quota custody is unresolved');
    if (r.status === 'completed' && settled(source)) return null;
    const later = rows.slice(rows.findIndex(row => row.run === run && row.deliveryLaunch) + 1);
    if (later.some(row => uuid(row.run) && row.run !== run && build(row.workflow) && matches(row.deliveryLaunch)
      && !routeChange(route, row.deliveryLaunch) && settled(row))) return null;
    if (r.status === 'completed') return inspect('the resumed run has not settled');

    const adoptions = later.filter(row => row.deliveryLaunch?.continuation?.mode === 'adopt' && row.deliveryLaunch.continuation.sourceRun === run);
    const adoption = adoptions.findLast(row => row.run);
    const started = history.findLast(row => row.recovery === 'adopt' && row.state === 'started' && row.continuedBy);
    const successor = started?.continuedBy ?? adoption?.run;
    if (successor) {
      const users = byRun.get(successor) ?? [];
      const next = users[0];
      if (uuid(successor) && successor !== run && users.length === 1 && build(next.workflow_name) && !foreign(next)
        && same(next.working_path, wt.path) && taskIdInRun(next.user_message) === id
        && (!next.adopted_from_run_id || next.adopted_from_run_id === run)
        && (!adoption || adoption.run === successor && matches(adoption.deliveryLaunch) && adoption.deliveryLaunch.branch === wt.branch
          && !routeChange(route, adoption.deliveryLaunch)))
        return `${prefix}: adopted by ${successor}. Continue with hb run --check ${successor} --as ${actor}`;
      return inspect('adoption and checkout evidence disagree');
    }
    if (adoptions.length || history.findLast(row => row.recovery === 'adopt')?.state === 'starting') return inspect('adoption has no bound run');
    if (diagnostic === unreadable || !diagnostic) return inspect('implement-diagnostic.json is missing or unreadable');
    if (!stop || stop === unreadable || !Array.isArray(stop.remaining)) return inspect('implement-stop.json is missing or unreadable');
    const items = stop.coordinatorItems ?? diagnostic.coordinatorItems;
    if (!Array.isArray(items) || !items.length || items.some(q => typeof q !== 'string' || !q.trim() || !stop.remaining.includes(q))
      || stop.remaining.some(q => /^coordinator:/i.test(q) && !items.includes(q))
      || diagnostic.coordinatorItems?.some(q => !items.includes(q))) return inspect('the exact pending items are inconsistent');
    if (record?.run !== run || record.status !== r.status || !same(record.workingPath, wt.path)
      || record.verdict !== 'blocked' || record.unfinished || history.findLast(row => row.verdict)?.verdict !== 'blocked')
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
    if (!rows) load();
    // An older engine can omit a run or its working path. Its launch can still tie a
    // blocked source to this exact branch, including one another run now shares.
    const candidates = [...users];
    for (const { run } of launches.get(wt.branch) ?? []) {
      if (!candidates.some(r => r.id === run)) candidates.push(byRun.get(run)?.[0] ?? { id: run });
    }
    const decision = { watch: false };
    for (const r of candidates) {
      const history = historyOf.get(r.id) ?? [];
      if (r.status && !['failed', 'cancelled', 'completed'].includes(r.status)) continue;
      if (!build(r.workflow_name) && !history.some(row => build(row.workflow)) && (r.workflow_name || !taskIdInRun(r.user_message))) continue;
      const source = history.findLast(row => build(row.workflow) && row.deliveryLaunch);
      const branch = source?.deliveryLaunch.branch;
      if (r.status !== 'completed') decision.watch = true;
      try {
        const why = foreign(r) ?? reason(wt, r, history, source, decision);
        if (why) return { watch: true, why, branch };
      } catch {
        return { watch: true, branch, why: `inspect coordinator recovery for run ${r.id}: task or run evidence could not be verified` };
      }
    }
    return decision;
  };
}
