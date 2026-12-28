import { readRunJournal } from './run-journal.mjs';
// Local advice only; hb run --resume rechecks live ownership, release, provenance and spend under its record lock.
import fs from 'node:fs';
import path from 'node:path';
import { git } from './ledger.mjs';
import { statePath, stateRel, currentWorkflow } from './names.mjs';
import { creditsLine, creditsOf } from './provider-credits.mjs';
import { codexRefresh } from './codex-refresh.mjs';
import { refusalOf, refusalRoutes } from './provider-refusal.mjs';

// The error of a failed step without Archon's beginning: "Bash node 'x' failed [exit 1]: ..." or, since Archon 0.20.2,
// "Bash node 'x' failed [exit 1] running 'bash': ..." (DH-2739).
export const stepCause = (error) => String(error ?? '').replace(/^(?:\w+ )?node '[^']*' failed(?: \[exit -?\d+\])?(?: running '[^']*')?: /i, '');

// The step whose failure ended a run, with its red check or its error; the later ones failed only because of it.
export function failedStep(record) {
  const step = Object.keys(record.nodes ?? {}).find((n) => record.nodes[n] === 'failed');
  const check = ['verify', 'final-gate'].includes(step) && record.failedChecks?.find((c) => c.startsWith('check '));
  const error = check || stepCause(record.nodeErrors?.[step]).replace(/[\s.]+$/, '');
  return step ? `${step} failed${error ? `: ${error}` : ''}` : '';
}

// The log of a check setup that failed after an approving review: a fix's in its round's folder, the last gate's at the top.
// The gate's own file says so, because a long setup output pushes its FAIL line out of the recorded error.
function failedSetup(record) {
  const [, round] = /^(?:save-review-r(\d+)|final-gate) failed/.exec(failedStep(record)) ?? [null, null];
  if (round === null || !record.artifacts) return null;
  const dir = round ? path.join(record.artifacts, 'post-fix', String(round - 1)) : record.artifacts;
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'check-setup.json'), 'utf8')).exitCode === 0 ? null : path.join(dir, 'check-setup.log'); } catch { return null; }
}

// What kept a finished build from being judged, or null: its review step failed, or the setup of the checks after an
// approving review. Only the same run takes that work further; a new run builds again. A review the provider refused has
// ways on of its own. hb deliver decides by this when it sees the run end, and every later call here (DH-2665, DH-2739).
export function unjudgedBuild(record) {
  const failed = failedStep(record), setup = failedSetup(record);
  if (!(setup || /^review-r\d+ failed/.test(failed)) || record.status !== 'failed' || record.stopped || record.providerRefusal) return null;
  return `${setup ? `the setup of its checks failed (log: ${setup}): ` : ''}${failed}`;
}

// How a run that waits for a usage limit goes on before the reset time; only a build can be resumed. The run check, the
// pump and the task's next step all print this one sentence (DH-2860).
export const quotaWays = (run, workflow, claimant = '<claimant>') => `${currentWorkflow(workflow) === 'hornbook-task' ? `go on as soon as the account is free again: hb run --resume ${run} --as ${claimant}; or ` : ''}give the run up: hb run --cancel ${run} --as <you>`;

// A hornbook-task run recorded interrupted (by its record or a journal line) whose implement step wrote neither
// implement-diagnostic.json nor implement-stop.json was stopped before it did any work: nothing is left to continue (DH-1718).
export function nothingToContinue(rows, run) {
  const artifacts = rows.filter((r) => r.run === run && currentWorkflow(r.workflow) === 'hornbook-task' && r.artifacts).at(-1)?.artifacts;
  if (!artifacts) return false;
  const missing = (file) => { try { fs.readFileSync(path.join(artifacts, file)); return false; } catch (e) { return e.code === 'ENOENT'; } };
  let record;
  try { record = JSON.parse(fs.readFileSync(path.join(artifacts, 'run-record.json'), 'utf8')); } catch { return false; }
  return record?.run === run && (record.verdict === 'interrupted' || rows.some((r) => r.run === run && r.verdict === 'interrupted'))
    && missing('implement-diagnostic.json') && missing('implement-stop.json');
}

// Runs that never began are left out as if they had not been launched: those the caller names in skip (DH-2646), and those
// hb run --check recorded as launch-failed that wrote no provenance (DH-2765).
// With the task's stage and the head of its branch, a finished build that nothing could judge is continued too (DH-2739).
export function stoppedContinuation(project, { id, version, claim, decisions = [], inspectProofless, skip, stage, taskHead } = {}) {
  const actor = claim?.actor?.id ?? '<claimant>';
  const inspect = `inspect ${stateRel(project, 'runs.jsonl')} and hb ui; hb task status ${id}`;
  const blocked = (reason, run = null, nextAction = inspect) => ({ action: 'blocked', run, reason, nextAction });
  const fresh = (reason, run) => ({ action: 'fresh', run, reason, nextAction: `hb run hornbook-task --task ${id} --as ${actor}` });
  const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  const knownStops = Array.isArray(decisions) ? [...new Set(decisions.filter((d) => d?.taskVersion === version && typeof d.run === 'string' && d.run
    && typeof d.question === 'string' && d.question.trim() && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim())).map((d) => d.run))] : [];
  const missingJournal = () => knownStops.length ? blocked(`run journal proof is unavailable for known coordinator stop ${knownStops.join(', ')}; current ledger decisions do not replace its launch proof`, knownStops.length === 1 ? knownStops[0] : null,
    `inspect the original host records and restore ${stateRel(project, 'runs.jsonl')} before continuing; hb task status ${id}`) : null;
  let rows;
  try { rows = readRunJournal(project, id).filter((r) => !skip?.has(r.run)); }
  catch (error) { return blocked(error.message, null, 'ask the coordinator to inspect the original host records privately'); }
  const unstarted = new Set(rows.filter((r) => r.verdict === 'launch-failed').map((r) => r.run)
    .filter((run) => !rows.some((r) => r.run === run && r.artifacts && fs.existsSync(path.join(r.artifacts, 'provenance.json')))));
  rows = rows.filter((r) => !unstarted.has(r.run));
  const launches = new Map();
  for (const row of rows) {
    if (row.run && currentWorkflow(row.workflow) === 'hornbook-task' && row.deliveryLaunch?.task === id) launches.set(row.run, row.deliveryLaunch);
  }
  for (const row of rows.filter((r) => currentWorkflow(r.workflow) === 'hornbook-task' && r.artifacts && !launches.has(r.run))) {
    let record;
    try { record = read(path.join(row.artifacts, 'run-record.json')); }
    catch { /* an unproven run cannot be attributed to this task without its record */ }
    const provenance = record?.provenance;
    const legacy = inspectProofless && row.run && record?.run === row.run
      && currentWorkflow(provenance?.workflow) === 'hornbook-task' && provenance.criteriaSnapshot === undefined
      && typeof provenance.task === 'string' && provenance.task.startsWith(`Backlog task ${id} `);
    if (provenance?.criteriaSnapshot?.id !== id && !legacy) continue;
    const recovery = inspectProofless?.(row);
    if (recovery?.action === 'stale') continue;
    return recovery || blocked('a task run has no managed host launch proof; restore its evidence before retrying', row.run);
  }
  if (!launches.size) return missingJournal();
  const sources = [...launches].map(([run, proof]) => {
    const artifacts = rows.filter((r) => r.run === run && currentWorkflow(r.workflow) === 'hornbook-task' && r.artifacts).at(-1)?.artifacts;
    try { return { run, proof, artifacts, record: read(path.join(artifacts, 'run-record.json')) }; }
    catch { return { run, proof, artifacts }; }
  });
  const source = sources.at(-1), { run, proof, artifacts, record } = source;
  if (!record || record.run !== run || record.provenance?.criteriaSnapshot?.id !== id) return blocked('the latest source has no usable run record; no older run is selected', run, `hb run --check ${run} --as ${actor}`);
  // A later successful build supersedes an older stop; a failed attempt never silently settles another failed one.
  if (record.status === 'completed' && record.verdict === 'passed') return null;
  const attempt = rows.findLastIndex((r) => r.run === run && r.recovery && ['starting', 'started'].includes(r.state));
  const since = rows.slice(attempt + 1).filter((r) => r.run === run);
  // A record paused on a usage limit counts until the run ends or, resumed, pauses again; the check that writes it also adds
  // a journal line with the verdict `paused`. Stop files beside it are of an earlier pause (DH-2860).
  if (record.quotaPaused && !since.some((r) => (r.verdict && r.verdict !== 'paused') || r.retired) && (attempt < 0 || since.some((r) => r.quotaStop?.state === 'paused'))) {
    return blocked('the build is paused on a provider usage limit', run, quotaWays(run, 'hornbook-task', actor));
  }
  if (attempt >= 0 && !since.some((r) => r.verdict || r.state === 'failed')) return blocked('a continuation attempt is already recorded; wait or check it before another continuation', run, `hb run --wait ${run} --as ${actor}`);
  // A provider can reject the very first turn, before there is an implementation report.
  const refresh = codexRefresh(record);
  const errors = refresh?.source.nodeErrors ?? record.nodeErrors;
  // A refused source is never retried by delivery itself: the coordinator picks a route (DH-1721).
  const refusal = refusalOf(errors);
  if (refusal) return blocked(`the source run stopped on a provider refusal at ${refusal.step}: "${refusal.message}"; ${refusalRoutes({ task: id, actor })}`, run, `hb run hornbook-task --task ${id} --as ${actor}`);
  // A source that found no credits is blocked on the account, not on its stop evidence, which it never wrote (DH-2421).
  const credits = creditsOf(errors);
  if (credits) return blocked(`the source run stopped because the ${creditsLine(credits, actor)}`, run, `hb run hornbook-task --task ${id} --as ${actor}`);
  const spent = record.stopped || rows.some((r) => r.run === run && r.stopped);
  if (refresh && record.status === 'failed' && !spent) return blocked(refresh.reason, run, refresh.nextAction);
  let stop, diagnostic;
  try {
    diagnostic = read(path.join(artifacts, 'implement-diagnostic.json'));
    try { stop = read(path.join(artifacts, 'implement-stop.json')); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  } catch { return nothingToContinue(rows, run) ? null : blocked('the source stop evidence is unavailable', run); }
  // Why a source cannot continue on the active release, or null: a moved release, builder or lock fingerprint (DH-2312).
  const movedFrom = (provenance, release, active) => active.release !== release ? `the source started on release ${release}, but the active release is ${active.release}`
    : provenance.lockFingerprint && active.lockFingerprint && provenance.lockFingerprint !== active.lockFingerprint
      || provenance.builder?.fingerprint && active.builder?.fingerprint && provenance.builder.fingerprint !== active.builder.fingerprint
      ? `the source started on release ${release}, whose builder or lock fingerprint differs from the active release` : null;
  // Why hb run --resume would refuse this source, or null. A moved release comes as { moved }, because an answered stop
  // names its open items before it.
  const sourceRefusal = () => {
    if (record.status !== 'failed') return blocked(`the recorded source is ${record.status}; --resume continues a failed run only`, run, `hb run --check ${run} --as ${actor}`);
    if (!claim?.receipt || proof.claimReceipt !== claim.receipt || proof.actor !== actor || proof.claimBaseline !== claim.baseline) return blocked('the source claim or claimant changed; recovery never creates or transfers a claim', run);
    let provenance, active;
    try { provenance = read(path.join(artifacts, 'provenance.json')); active = read(statePath(project, 'active.json')); }
    catch { return blocked('the source provenance or active release is unavailable', run); }
    if (!provenance || typeof provenance !== 'object' || Array.isArray(provenance) || !active || typeof active !== 'object' || Array.isArray(active)) return blocked('the source provenance or active release is malformed', run);
    const mismatched = provenance.run !== run || currentWorkflow(provenance.workflow) !== 'hornbook-task' || provenance.criteriaSnapshot?.id !== id
      || provenance.criteriaSnapshot?.version !== version.slice(0, 12)
      || ['branch', 'baseline', 'claimBaseline', 'release'].some((key) => !proof[key] || provenance[key] !== proof[key]);
    if (mismatched) return blocked('the source provenance and launch proof disagree', run);
    // A moved release or fingerprint does not refuse yet: the spend-stop, adoption and open-item routes come first (DH-2312).
    const moved = movedFrom(provenance, proof.release, active);
    if (spent) return blocked('the source was spend-stopped; preserve its limit record and resolve the limit before a fresh run', run);
    const adopted = rows.find((r) => r.deliveryLaunch?.continuation?.mode === 'adopt' && r.deliveryLaunch.continuation.sourceRun === run);
    if (adopted) return blocked(`the source was adopted as ${adopted.run ?? 'an unbound launch'}; continue that attempt instead`, run);
    if (moved) return { moved };
    const worktree = record.workingPath;
    try {
      if (typeof worktree !== 'string' || !fs.existsSync(worktree) || git(worktree, ['branch', '--show-current'], { allowFail: true }).out !== proof.branch) return blocked('the recorded worktree is unavailable or on another branch; restore it or explicitly start over', run);
    } catch { return blocked('the recorded worktree cannot be checked', run); }
    return null;
  };
  if (!stop && diagnostic?.blocked !== true) {
    const unjudged = stage === 'REVIEW' && taskHead && proof.version === version && unjudgedBuild({ ...record, artifacts });
    if (!unjudged || sourceRefusal() || git(record.workingPath, ['rev-parse', 'HEAD'], { allowFail: true }).out !== taskHead) return null;
    return { action: 'resume', run, reason: `the build is finished, but ${unjudged}. Fix that first; the resume goes on with this run and does not build again` };
  }
  // A fast-lane check that ended the build leaves its fullRoute text and no stop (gate.mjs): under a new claim a fresh build follows (DH-1991).
  if (!stop && typeof diagnostic.fullRoute === 'string' && diagnostic.fullRoute.trim() && diagnostic.coordinatorItems === undefined) {
    return proof.claimReceipt === claim?.receipt ? blocked(diagnostic.fullRoute, run, `hb task fast-lane ${id} --full --as <coordinator-or-po>`) : null;
  }
  if (!stop || !Array.isArray(stop.remaining) || stop.remaining.some((item) => typeof item !== 'string' || !/^\s*(coordinator|run|verify):\s*\S/i.test(item))) return blocked('the saved coordinator stop is unavailable or malformed; restore its artifacts before continuing', run);
  const questions = stop?.coordinatorItems ?? diagnostic?.coordinatorItems;
  if (!Array.isArray(questions) || !questions.length || questions.some((q) => typeof q !== 'string' || !q.trim())) return blocked('the exact coordinator items are unavailable', run);
  const answer = (source, question) => (Array.isArray(decisions) ? decisions : []).find((d) => d && d.taskVersion === version && d.run === source && d.question === question
    && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim()));
  // Every item answered and one by a criterion interpretation: only a fresh run's implement step applies it.
  const interpreted = (source, items) => Array.isArray(items) && items.length > 0 && items.every((q) => answer(source, q)) && items.some((q) => Number.isInteger(answer(source, q).criterion));
  const itemsOf = (dir) => {
    try { return read(path.join(dir, 'implement-stop.json')).coordinatorItems ?? read(path.join(dir, 'implement-diagnostic.json')).coordinatorItems; } catch { return null; }
  };
  // A resumed stop that failed the commits gate with every item answered was sent to a fresh run (gate.mjs resumedStop).
  const implementLeft = (dir) => { try { return read(path.join(dir, 'implement-diagnostic.json')).implementLeft === true; } catch { return false; } };
  // An answered source on a moved release was sent to a start-over run, so a later stop continues by its own answers.
  const movedAnswered = (s) => {
    let provenance, active;
    try { provenance = read(path.join(s.artifacts, 'provenance.json')); active = read(statePath(project, 'active.json')); } catch { return false; }
    const items = itemsOf(s.artifacts);
    return !!provenance && !!active && !!movedFrom(provenance, s.proof.release, active) && Array.isArray(items) && items.length > 0 && items.every((q) => answer(s.run, q));
  };
  const otherStops = sources.slice(0, -1).filter((s) => s.proof.version === version && s.proof.claimReceipt === claim?.receipt && s.record?.status === 'failed'
    && fs.existsSync(path.join(s.artifacts, 'implement-stop.json')) && !interpreted(s.run, itemsOf(s.artifacts)) && !implementLeft(s.artifacts) && !movedAnswered(s));
  if (otherStops.length) return blocked(`more than one stopped source could belong to this claim: ${[...otherStops.map((s) => s.run), run].join(', ')}; check each run before choosing`, run);
  if (proof.version !== version) return fresh('the task version changed; the old run cannot resume; use a fresh run after current READY and claim gates pass', run);
  // A run paused at the decision wait is not a stopped run: it continues in place once every item is answered.
  if (record.status === 'paused') {
    const open = questions.filter((question) => !answer(run, question));
    const next = `hb run --answer ${run} --as ${actor}`;
    return blocked(open.length
      ? `the run is paused for a coordinator decision; unanswered items: ${open.join('; ')}; the PO records each with hb task interpret ${id} --run ${run} --question '<item>'`
      : 'the run is paused for a coordinator decision and every item is answered; answer the wait to continue the same run', run, next);
  }
  // hb run hornbook-task applies its own gates in place of the resume-only checks below.
  if (!spent && diagnostic?.implementLeft === true && questions.every((q) => answer(run, q))) return fresh('every exact coordinator item is answered, but the resumed run failed the commits gate: the implement step has work left, and --resume reruns the gates only, so a fresh run runs that step and pins the answers', run);
  if (!spent && interpreted(run, questions)) return fresh('every exact coordinator item is answered and one by a criterion interpretation, which only the implement step applies; --resume reruns the gates only, so a fresh run pins the answers and applies them', run);
  const unanswered = () => {
    if (!Array.isArray(decisions)) return blocked('the recorded decisions are unavailable', run);
    const open = questions.filter((question) => !decisions.some((d) => d && d.taskVersion === version && d.run === run && d.question === question
      && (typeof d.answer === 'string' && d.answer.trim() || typeof d.done === 'string' && d.done.trim())));
    return open.length ? blocked(`unanswered coordinator items: ${open.join('; ')}; the PO records each exact decision with hb task interpret ${id} --run ${run}`, run, `hb task show ${id}`) : null;
  };
  const refused = sourceRefusal();
  // Recovery never moves a run between releases, so an answered source on another release starts over without its old worktree.
  if (refused?.moved) return unanswered() || fresh(`${refused.moved}; recovery never moves a run between releases, so start over: the new run keeps the task branch's commits and the recorded answers`, run);
  if (refused) return refused;
  const open = unanswered();
  if (open) return open;
  if (Array.isArray(stop?.remaining) && stop.remaining.some((item) => /^\s*run:/i.test(item))) return blocked('implementation work remains; --resume cannot rerun implementation; inspect the work and use --adopt or an explicit fresh run', run);
  return { action: 'resume', run, reason: 'all exact coordinator items are answered; continuation rechecks the recovery gates' };
}
