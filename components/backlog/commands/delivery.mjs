// hb task commands for building and landing: claim, next, heartbeat, release, refresh, direct, landed, pause, resume, holds, the integration fence and evidence (DH-2298).
// Shared state and helpers come from task.mjs, which imports this module: read them only inside functions, never at load.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchFailure, git, isLockRace, lockRetry, refs, staleRefs } from '../lib/ledger.mjs';
import { claimChecks, parallelSettings, outsideRepository, passedOver, pathHolders, proposalOrder, refuse, taskRuns, withId } from '../lib/groom.mjs';
import { CLOSED, STAGE, activeClaim, approves, confirmationDue, countedReceipts, effectiveRoles, deriveTask, directGaps, ended, landed, liveBranch, makeActor, repairNext, validateReceipt, withOwner } from '../lib/state.mjs';
import { scrub } from '../lib/jev.mjs';
import { nextStep } from '../lib/next-step.mjs';
import { decisionOf } from '../lib/acceptance.mjs';
import { blobPath, readEvidence, sha256 as bytesDigest } from '../lib/evidence.mjs';
import { showState, statePath, stateRel } from '../lib/names.mjs';
import { readRunJournal } from '../lib/run-journal.mjs';
import { forgetRemoteMemo, guardWorkflowWrite, originRoute, pushWorkflowRefs, quietHostedTrace, workflowRef } from '../lib/remotes.mjs';
import { activeRelease, assertTaskTarget, branchMismatches, call, chatLimits, chatWords, checkDependency, checksNoneDeclaration, checksNoneRefusal, control, coordinatorFor, decides, defaultBranch, guardReadOnly, guardWrite, holderOf, load, mainCheckout, mismatchText, newReceipt, otherCase, out, ownerHolder, ownerInForce, parallelProposal, print, printNext, remoteGit, resumeOwners, roleFor, routeName, routeRef, sharedNotes, shareLine, stepView, TARGET_FIELDS, task, write } from '../task.mjs';
import { retypeTask } from '../lib/task-args.mjs';
import { laneHolding, ordinaryPumpLane, reachedOrigin, takenBackWays } from '../lib/pump-landing.mjs';

// Why this actor can neither give nor take back the yes to landing this task now, or null.
function yesRefusal(model, id, actor) {
  const t = model.tasks.get(id);
  if (!t) return `there is no such task${otherCase(model, id)}`;
  if (!coordinatorFor(model, t, actor.id)) return `${actor.id} may not say it; only its coordinator (${holderOf(model, t, 'coordinator') || 'none'}) or a delegate of theirs may`;
  const d = model.derived(id);
  if (d.stage !== 'VERIFY') return `it is ${d.stage}, not VERIFY; a yes is given to a reviewed change`;
  return d.condition === 'PAUSED' ? 'it is paused; its PO resumes it first' : null;
}

// hb task land-yes <id> --take-back (DH-3133): ends the yes to the reviewed commit. The lane that may hold the task is in
// the main checkout, also when the command runs in a linked worktree.
function takeYesBack(opts) {
  const [id] = opts._, reason = typeof opts.reason === 'string' ? opts.reason.replace(/\s+/g, ' ').trim() : '';
  if (opts._.length !== 1 || id.includes('@') || !reason) throw new Error('usage: land-yes <id> --take-back --reason "<why>" --as <coordinator>');
  const actor = makeActor(opts, call.env);
  const readLane = (head) => { try { return { lane: laneHolding(mainCheckout(), id, head) }; } catch (e) { return { lane: null, unread: e.message }; } };
  let head;
  const res = write(opts, actor, (model) => {
    const no = (why) => refuse(`nothing recorded:\n  ${id}: ${why}`);
    const why = yesRefusal(model, id, actor);
    if (why) throw no(why);
    const d = model.derived(id);
    if (!d.landYes) throw no(`there is no yes to its reviewed commit ${d.reviewedHead ?? '(not known here)'}, so none can be taken back`);
    head = d.reviewedHead;
    const { lane } = readLane(head);
    if (lane && reachedOrigin(lane)) throw no(`lane ${lane.id} that holds it is already pushed, so the yes can no longer stop its landing`);
    return { message: `${actor.id} takes back the yes to landing ${id}`, changes: [newReceipt('land-yes', id, { head, takenBack: true, reason }, actor, 'coordinator')] };
  });
  // Read again: the lane may have been pushed just before the record was written.
  const { lane, unread } = readLane(head), yes = `hb task land-yes ${id}@${head} --as ${actor.id}`;
  const next = unread ? `give it again with ${yes}. The open lane could not be read (${unread}): hb lane status shows whether one holds ${id}`
    : !lane || (lane.beforeYes && !reachedOrigin(lane)) ? `give it again with ${yes}`
      : reachedOrigin(lane) ? `but lane ${lane.id} was pushed at the same moment, so ${id} lands with it`
        : ordinaryPumpLane(lane) ? `lane ${lane.id} holds it and is not pushed meanwhile: ${takenBackWays(yes, { checking: true })}`
          : `lane ${lane.id} holds it, was prepared by hand and lands without a yes: to stop it, run hb lane drop once no check runs. Give the yes again with ${yes}`;
  print(opts, { id, commit: head, takenBack: true, reason, lane: lane?.id ?? null, ...(unread && { laneUnread: unread }), ledger: res.commit ?? null }, `${id} waits for a yes again; ${next}`);
}

const retiredNote = (model, t) => {
  const fields = TARGET_FIELDS.filter((field) => liveBranch(model.hb, t.meta[field]) !== t.meta[field]);
  return fields.length ? `note: ${t.id} names the retired branch ${model.hb.legacyIntegration} as ${fields.join(' and ')}; using ${model.hb.integration}` : null;
};

// --- tasks delivered outside the workflows ---

// Who may record a task directly, by name: its PO, its owner and the delegates either recorded. A role nobody holds is left
// out, and '' says that nobody holds one.
function directHolders(model, t) {
  const { po, owner } = effectiveRoles(model, t);
  const holders = [po.holder && `its PO (${po.holder})`, owner.holder && `its owner (${owner.holder})`].filter(Boolean);
  if (!holders.length) return '';
  const held = new Set([po, owner].flatMap((r) => r.holder.split(',').map((x) => x.trim())));
  const delegates = [...new Set([...po.actors, ...owner.actors])].filter((id) => !held.has(id));
  return `${holders.join(', ')} or a delegate ${holders.length > 1 ? 'either' : 'they'} recorded${delegates.length ? ` (${delegates.join(', ')})` : ''}`;
}

// What the ledger alone says about recording a task directly: whether the actor may, and what stands in the way. The
// record and its --preflight share it, so both give the same answer (issue #461).
function directStanding(model, id, actor) {
  const t = model.tasks.get(id);
  if (!t) return { gaps: [`there is no such task${otherCase(model, id)}`] };
  const role = roleFor(model, t, 'po', actor.id) ? 'po' : roleFor(model, withOwner(model, t), 'owner', actor.id) ? 'owner' : null;
  const kids = model.children.get(id);
  if (kids) {
    const open = kids.filter((k) => !ended(model.derived(k).stage));
    return { t, role, parent: true, gaps: [open.length ? `it is a parent with children not done (${open.join(', ')}); record those instead` : 'it is a parent whose children have all ended'] };
  }
  const { valid } = countedReceipts(model, id), d = model.derived(id), gaps = [];
  const holders = role ? '' : directHolders(model, t);
  if (!role) gaps.push(`${actor.id} may not record it; ${holders ? `only ${holders} may` : 'nobody holds its PO or owner role, and only they or their delegate may'}`);
  if (d.stage === CLOSED) gaps.push('it is CLOSED');
  else if (STAGE[d.stage] >= STAGE.ACCEPTANCE) gaps.push(`it is already ${d.stage}`);
  if (d.condition === 'PAUSED') gaps.push('it is paused; it is resumed first');
  if (d.claim && d.claim.actor.id !== actor.id) gaps.push(`it is claimed by ${d.claim.actor.id}; that claim is released first`);
  return { t, d, valid, role, over: d.stage === CLOSED || STAGE[d.stage] >= STAGE.ACCEPTANCE, gaps };
}
// Whoever the ledger names as a builder of the task.
const recordedBuilders = (valid) => [...valid.filter((r) => r.type === 'claim').map((r) => r.actor.id), ...valid.filter((r) => r.type === 'run').flatMap((r) => [r.claimant, ...(r.implementers ?? [])])].filter(Boolean);

// Whether the standing lets the actor record the task: every other gap can still be closed.
const mayRecord = (s) => !!s?.role && !s.parent && !s.over;
// The unmet dependencies of each task named in one direct command. One record covers the whole batch, so a dependency it
// delivers is met by that write: a task joins once everything it waits for lands, or is delivered with it, and tasks that
// wait for each other never join.
function directWaits(model, standings) {
  const delivered = new Set();
  const waits = (id) => standings.get(id).d.unmetDependencies().filter((reason) => {
    const dep = /^dependency (\S+) is (?!in a cycle)/.exec(reason)?.[1];
    // A parent whose children are all closed is CLOSED: nothing was delivered.
    const met = (x) => delivered.has(x) || (model.children.has(x) && model.derived(x).stage !== CLOSED && model.children.get(x).every((k) => met(k) || landed(model.derived(k).stage) || ended(model.derived(k).stage)));
    return !dep || !met(dep);
  });
  for (let size = -1; size !== delivered.size;) {
    size = delivered.size;
    for (const [id, s] of standings) if (mayRecord(s) && !waits(id).length) delivered.add(id);
  }
  return waits;
}

// hb task direct --preflight: the standing of each task before a range, a review or checks exist. It reads the ledger only.
function directPreflight(opts, actor) {
  const model = load(opts), standings = new Map(opts._.map((id) => [id, directStanding(model, id, actor)]));
  const waits = directWaits(model, standings);
  let ask = false; // whether another actor could record one of them
  const tasks = [...standings].map(([id, { t, d, valid, role = null, over, gaps }]) => {
    if (d && !role && !over && (holderOf(model, t, 'po') || ownerHolder(model, t))) ask = true;
    let judged = null; // the range the code findings were judged for
    if (d) {
      // The range is not known yet: the newest review the record could take names the one it would be asked for.
      const builders = new Set(recordedBuilders(valid));
      const review = valid.filter((r) => approves(r) && r.base && r.head && r.actor.id !== actor.id && !builders.has(r.actor.id)).at(-1);
      if (review) judged = { base: review.base, head: review.head };
      gaps.push(...directGaps(t, valid, builders, judged ?? undefined, d.settled, d.kept), ...waits(id));
    }
    return { id, eligible: mayRecord(standings.get(id)), role, po: t ? holderOf(model, t, 'po') || null : null, owner: t ? ownerHolder(model, t) || null : null, judged, gaps };
  });
  const eligible = tasks.every((x) => x.eligible);
  print(opts, { actor: actor.id, eligible, ledger: model.commit ?? null, tasks }, [
    ...tasks.flatMap((x) => [`${x.id}: ${x.eligible ? `${actor.id} may record it as ${x.role}` : x.gaps[0]}`, ...x.gaps.slice(x.eligible ? 0 : 1).map((g) => `  open: ${g}`),
      ...(x.judged ? [`  code findings judged for ${x.judged.base.slice(0, 12)}..${x.judged.head.slice(0, 12)}, the range of the newest approving review the record could take; for another range the record may answer differently`] : [])]),
    ...(ask ? ['Ask a holder named above to record it. Another actor may only once a person with that role appoints it, by a handover or a delegation.'] : []),
    'Nothing was written and no permission is given. The record itself still needs each task\'s range on its integration branch, who built it, an independent approving review of that range, passed checks, the owner\'s authorisation and no unfinished run.',
  ].join('\n'));
  if (!eligible) call.status = 1;
}

// --- refreshing a task branch after a release ---

// The release a commit's ledger.json names, in either state folder; null when the ref or file is missing or says none.
function releaseAt(ref, cwd = call.project) {
  const shown = showState((spec) => git(cwd, ['show', spec], { allowFail: true }), ref, 'ledger.json');
  if (!shown.ok) return null;
  try {
    const release = JSON.parse(shown.out).release;
    return typeof release === 'string' && release ? release : null;
  } catch { return null; }
}

// Read a literal branch into the tracking namespace of the selected route.
function fetchBranch(branch, route = call.route) {
  if (route.key) assertTaskTarget('task', 'integration', branch);
  const publicProof = call.route.key && !route.key;
  const request = (args, refs) => route.run(git, call.project, args, refs, publicProof ? quietHostedTrace : undefined);
  const listed = request(['ls-remote', '--exit-code'], [`refs/heads/${branch}`]);
  if (listed.status === 2) return { missing: true };
  const detail = (res) => publicProof ? 'Git did not complete the request; check origin access' : res.err || `git exited ${res.status}`;
  if (!listed.ok) return { error: fetchFailure(branch, detail(listed), route) };
  const ref = route.ref(branch);
  const args = ['fetch', '-q', ...(publicProof ? ['--recurse-submodules=no', '--no-tags'] : [])];
  const res = lockRetry(() => request(args, [`+refs/heads/${branch}:${ref}`]));
  if (!res.ok) return { error: fetchFailure(branch, detail(res), route) };
  staleRefs(call.project);
  return { ref };
}

const refreshRoute = (id, integration, dir) => call.route.key
  ? `Inspect the task and integration refs on ${routeName()}, resolve the merge under your existing authority, and verify the private destination before pushing.`
  : [
    'git fetch origin',
    `git worktree add --detach "${dir}" origin/hb/task/${id}`,
    `git -C "${dir}" merge --no-edit origin/${integration}`,
    'resolve the conflicting files, git add them and git commit --no-edit',
    `git -C "${dir}" push origin HEAD:refs/heads/hb/task/${id}`,
    `git worktree remove --force "${dir}"`,
  ].join('\n');

// One stderr note when a claim restarted an existing task branch, found it already at the integration head, or left it
// in place for a build of the task that has no recorded end (DH-2327).
function restartNote(branch, restart) {
  if (!restart) return;
  const s = (x) => x.slice(0, 12);
  if (restart.held) {
    const why = restart.held.length
      ? restart.held.map((r) => `${r.run ? `run ${r.run}` : 'a launch Archon has not named yet'} is ${r.paused ? 'paused' : 'live'}`).join(', ')
      : "hb's run records could not be read";
    return out('stderr', `note: ${branch} has no commits of its own but stays at ${s(restart.from)}, because ${why}; this claim's baseline is ${s(restart.from)}\n`);
  }
  out('stderr', restart.from === restart.to
    ? `note: ${branch} is already at the head of ${restart.base}, ${s(restart.to)}; this claim's baseline is ${s(restart.to)}\n`
    : `note: ${branch} had no commits of its own; moved it from ${s(restart.from)} to the head of ${restart.base}, ${s(restart.to)}; this claim's baseline is ${s(restart.to)}\n`);
}

// The task's runs with no recorded end, as taskRuns reads them; a missing record file is no runs, and null means the
// file exists but cannot be read.
function openRuns(id) {
  const project = mainCheckout();
  return fs.existsSync(statePath(project, 'runs.jsonl')) ? taskRuns(project, id) : [];
}

// next --parallel <n>: a read that proposes up to n tasks that can run at once. It writes nothing and needs no actor.
function proposeParallel(opts) {
  if (!/^[1-9]\d*$/.test(opts.parallel)) throw new Error(`--parallel needs a positive whole number, not "${opts.parallel}"`);
  const n = Number(opts.parallel);
  let places;
  if (opts.economyPlaces !== undefined) {
    places = JSON.parse(opts.economyPlaces);
    const roles = ['build', 'small-fix'];
    if (!roles.every(role => Number.isSafeInteger(places?.[role]) && places[role] >= 0)
      || !Array.isArray(places.uncapped) || !places.uncapped.every(role => roles.includes(role))) {
      throw new Error('--economy-places needs nonnegative build and small-fix counts and the uncapped roles');
    }
  }
  const model = load(opts);
  const actor = opts.as || call.env.HB_ACTOR ? makeActor(opts, call.env) : null;
  const { max, inFlight, noRun, free, reason, tasks, skipped, heldBack } = parallelProposal(model, actor, n, places);
  for (const c of noRun ?? []) out('stderr', `note: ${c.id} claimed by ${c.actor}, no run, quiet for ${c.quietMinutes} min${c.holds ? '' : ' (over 6 hours, so it holds no build place; its claim and paths stay)'}: heartbeat, resume or release it\n`);
  if (n > free) out('stderr', `note: --parallel ${n} exceeds the ${free} free slots (parallel.max ${max}; in flight: ${inFlight.join(', ') || 'none'})\n`);
  // The line says why the task is proposed: what it unblocks, its written priority and the size of its run text.
  const mismatches = tasks.flatMap((p) => branchMismatches(model, model.tasks.get(p.id)));
  const lines = tasks.map((p) => `${p.id} ${p.title} (unblocks ${p.unblocks}, ${p.priority ?? 'no priority'}, ${(p.chars / 1000).toFixed(1)}k)${p.shared.length ? ` (shares ${p.shared.map((s) => `${s.path} with ${s.with}`).join(', ')})` : ''}`);
  // Nothing proposed: the reason, then why each task was passed over; a task that only missed the cap reads "has no free slot".
  // Then each path entry that held a task back and that READY tasks share (DH-1405).
  const held = (heldBack ?? []).map(shareLine);
  const text = tasks.length ? [...lines, ...mismatches.map(mismatchText), ...held, 'claim each task under its own --as name: hb task claim <id> --as <host>:<name>'].join('\n')
    : [reason, ...skipped.map((s) => (s.reason === 'no free slot' ? `${s.id} has no free slot` : s.reason)), ...held].join('\n');
  print(opts, { ledger: model.commit, max, inFlight, ...(noRun && { noRun }), free, reason, tasks, skipped, ...(mismatches.length && { mismatches }), ...(heldBack && { heldBack }) }, text);
}

// Why `id` may not start on the reviewed branch of `on` (hb task claim --on, DH-2850), or null.
function earlyStartFault(model, id, on) {
  const t = task(model, id), first = model.tasks.get(on);
  if (!first) return `the backlog has no task ${on}`;
  if (model.children.has(on)) return `${on} is a parent task and has no branch of its own`;
  const d = model.derived(on);
  if (landed(d.stage)) return `${on} is at ${d.stage} and has landed: claim ${id} without --on`;
  if (d.stage !== 'VERIFY') return `${on} is at ${d.stage}, and a task starts only on a reviewed one, at VERIFY`;
  if (d.condition === 'PAUSED') return `${on} is paused`;
  const target = (x) => liveBranch(model.hb, x.meta.integration) || 'main';
  if (target(first) !== target(t)) return `${on} lands on ${target(first)} and ${id} on ${target(t)}`;
  if (d.startedOn && !landed(model.derived(d.startedOn.task).stage)) return `${on} was itself started on ${d.startedOn.task}, which has not landed`;
  const waits = (model.derived(id).gates.find((g) => g.into === 'IMPLEMENTING')?.reasons ?? []).filter((x) => x.startsWith('dependency') && !x.startsWith(`dependency ${on} `));
  return waits.length ? `it also waits for another task: ${waits.join('; ')}` : null;
}

// Where a claim with --on starts: the commit, and the push that brings the task branch there. A branch that already
// holds this start and later work keeps both. Reads the branches from the workflow remote.
function earlyStart(model, id, on, base, prior, actor) {
  const refused = (why) => refuse(`${id} cannot start on ${on}: ${why}; nothing was claimed`);
  const [branch, firstBranch] = [`hb/task/${id}`, `hb/task/${on}`];
  const own = model.refs.get(workflowRef(model, branch)) ?? null;
  const specs = [base, firstBranch, ...(own ? [branch] : [])].map((b) => `+refs/heads/${b}:${routeRef(b)}`);
  const fetched = lockRetry(() => remoteGit(['fetch', '-q'], specs));
  if (!fetched.ok) throw new Error(fetchFailure(`${firstBranch} and ${base}`, fetched.err, call.route));
  staleRefs(call.project);
  const at = (b) => git(call.project, ['rev-parse', routeRef(b)]).out;
  const [baseSha, start, taskSha] = [at(base), at(firstBranch), own && at(branch)];
  const holds = (a, b) => {
    const res = git(call.project, ['merge-base', '--is-ancestor', a, b], { allowFail: true });
    if (res.status !== 0 && res.status !== 1) throw new Error(`cannot compare ${a.slice(0, 12)} with ${b.slice(0, 12)}: ${res.err || `git exited ${res.status}`}`);
    return res.status === 0;
  };
  const before = prior.findLast((c) => c.on === on)?.baseline;
  // The start this branch already holds: the one of an earlier claim, or the first task's head.
  const kept = taskSha && [before, start].find((c) => c && holds(c, taskSha));
  const ownWork = taskSha && taskSha !== before && !holds(taskSha, start) && !holds(taskSha, baseSha);
  if (kept && ownWork) return { baseline: kept };
  if (ownWork) throw refused(`${branch} holds commits of its own that were not built on ${firstBranch} of ${on}`);
  const reviewed = model.derived(on).inputs.taskBranch;
  if (start !== reviewed) throw new Error(`${firstBranch} moved from ${reviewed.slice(0, 12)} to ${start.slice(0, 12)} while ${id} was claimed; nothing was claimed. Run the command again.`);
  const [release, baseRelease] = [releaseAt(start), releaseAt(baseSha)];
  if (release !== baseRelease) {
    // The way on: the landing hb names to the first task's coordinator, then the plain claim (DH-3087).
    const [lander] = effectiveRoles(model, task(model, on)).coordinator.actors;
    const { lines } = nextStep(stepView(model, on, lander ? makeActor({ as: lander }, {}) : null));
    throw refuse([refused(`${firstBranch} holds harness release ${release ?? 'none'} and ${base} holds ${baseRelease ?? 'none'}; land ${on} first`).message,
      lander ? `${lander}, the coordinator of ${on}, lands it:` : `nobody coordinates ${on} yet:`, ...lines.map((l) => `  ${l}`),
      `then claim ${id} without --on:`, `  hb task claim ${id} --as ${actor.id}`].join('\n'));
  }
  if (!taskSha) return { baseline: start, extraRefs: [`${start}:refs/heads/${branch}`], leases: [`refs/heads/${branch}:`] };
  if (taskSha === start) return { baseline: start };
  // A paused or live build started from the branch's head, so that head stays (DH-2327).
  const open = openRuns(id);
  if (open === null || open.length) {
    if (kept) return { baseline: kept, restart: { from: taskSha, held: open ?? [] } };
    throw refused(`${branch} stays at ${taskSha.slice(0, 12)}, because a build of ${id} has not ended`);
  }
  return { baseline: start, extraRefs: [`${start}:refs/heads/${branch}`], leases: [`refs/heads/${branch}:${taskSha}`] };
}

// Whether git shows that `start` does not contain `head`. An object git does not hold is not in the history just fetched,
// except in a clone whose history is cut off, which cannot tell.
function startsWithout(head, start) {
  const { status } = git(call.project, ['merge-base', '--is-ancestor', head, start], { allowFail: true });
  if (status === 0) return false;
  return git(call.project, ['rev-parse', '--is-shallow-repository'], { allowFail: true }).out !== 'true';
}

// `on` is the first task of hb task claim --on; `hint` names that command where it would help, for the claim command
// alone: hb task next and the pump keep their lines.
function claimPlan(model, id, actor, settings, { on, hint } = {}) {
  const t = task(model, id);
  const d = model.derived(id);
  if (on !== undefined) {
    const fault = earlyStartFault(model, id, on);
    if (fault) throw refuse(`${id} cannot start on ${on}: ${fault}; nothing was claimed`);
  }
  let shared;
  try { shared = claimChecks(model, t, actor, pathHolders(model), settings.exclusive, on); } catch (e) {
    if (!e.refusal) throw e;
    const first = hint && /: dependency (\S+) is VERIFY$/.exec(e.message)?.[1];
    throw refuse(withId(id, first ? `${e.message}; to start on its reviewed branch before it lands: hb task claim ${id} --on ${first} --as ${actor.id}` : e.message));
  }
  const current = d.claim;
  const paths = t.meta.paths ?? [];
  const branch = `hb/task/${id}`;
  const remoteBranch = model.refs.get(workflowRef(model, branch)) ?? null;
  const list = model.receipts.get(id) ?? [];
  const priorClaims = list.filter((r) => r.type === 'claim');
  let baseline, extraRefs = [], leases = [], restart, startedOn = on;
  // A task naming the retired branch is claimed on the project's integration branch (DH-1301).
  const base = liveBranch(model.hb, t.meta.integration) || 'main';
  if (!current) assertTaskTarget(id, 'integration', base,
    `Have the PO or recorded delegate run hb task scope-change ${id} --reason "<reason>" --regrill --as <po-or-delegate>, then edit integration and any malformed baseline and run hb task save ${id} --as <po-or-delegate>. Re-groom the task and obtain READY approval again before claiming.`);
  if (current) {
    if (on !== undefined && current.on !== on) throw refuse(`${id} cannot start on ${on}: ${current.actor.id} already holds it from ${current.baseline.slice(0, 12)}; nothing was claimed`);
    ({ baseline, on: startedOn } = current);
  } else if (on !== undefined) ({ baseline, extraRefs = [], leases = [], restart } = earlyStart(model, id, on, base, priorClaims, actor));
  else if (remoteBranch) {
    // A released claim can leave the task branch on an older integration head. Read both heads, then move the
    // branch only when it has no commit of its own. A missing origin/<base> fails here, as it does on a first
    // claim, rather than reusing the old baseline.
    const specs = [`+refs/heads/${branch}:${routeRef(branch)}`, `+refs/heads/${base}:${routeRef(base)}`];
    const fetched = lockRetry(() => remoteGit(['fetch', '-q'], specs));
    if (!fetched.ok) throw new Error(fetchFailure(`${branch} and ${base}`, fetched.err, call.route));
    staleRefs(call.project);
    const taskSha = git(call.project, ['rev-parse', routeRef(branch)]).out;
    const baseSha = git(call.project, ['rev-parse', routeRef(base)]).out;
    // Contained means the branch has no commit the integration branch lacks: it can fast-forward to that head.
    const anc = taskSha === baseSha ? { status: 0 } : git(call.project, ['merge-base', '--is-ancestor', taskSha, baseSha], { allowFail: true });
    if (anc.status !== 0 && anc.status !== 1) throw new Error(`cannot compare ${taskSha.slice(0, 12)} with ${routeName()}/${base}: ${anc.err || `git exited ${anc.status}`}`);
    // A paused or live build of the task started from this head and has not pushed its commits yet: moving the branch
    // would leave them on no branch, so the claim keeps it (DH-2327).
    const held = anc.status === 0 && taskSha !== baseSha ? openRuns(id) : [];
    if (held === null || held.length) {
      baseline = taskSha;
      restart = { from: taskSha, to: taskSha, base, held: held ?? [] };
    } else if (anc.status === 0) {
      baseline = baseSha;
      restart = { from: taskSha, to: baseSha, base };
      if (taskSha !== baseSha) {
        extraRefs = [`${baseSha}:refs/heads/${branch}`];   // fast-forward; no "+", which would drop the lease
        leases = [`refs/heads/${branch}:${taskSha}`];      // lease on the head just read
      }
    } else {
      if (!priorClaims.length) throw refuse(`${branch} exists on ${routeName()} but ${id} has no claim history; the coordinator resolves it`);
      // The last start on another task's branch stays while this branch holds it; a branch made again since then began
      // with the claim after it (DH-2850).
      const early = priorClaims.findLastIndex((r) => r.on);
      if (early >= 0 && git(call.project, ['merge-base', '--is-ancestor', priorClaims[early].baseline, taskSha], { allowFail: true }).ok) ({ baseline, on: startedOn } = priorClaims[early]);
      else baseline = (priorClaims[early + 1] ?? priorClaims[0]).baseline;
    }
  } else {
    const specs = [`+refs/heads/${base}:${routeRef(base)}`];
    const fetched = lockRetry(() => remoteGit(['fetch', '-q'], specs));
    if (!fetched.ok) throw new Error(call.route.key || isLockRace(fetched.err) ? fetchFailure(base, fetched.err, call.route) : `git fetch -q origin ${specs.join(' ')}: ${fetched.err}`);
    staleRefs(call.project);
    baseline = git(call.project, ['rev-parse', routeRef(base)]).out;
    extraRefs = [`${baseline}:refs/heads/${branch}`];
    leases = [`refs/heads/${branch}:`];
  }
  // A branch that starts without a reviewed commit holds none of what that review found, so the claim names the commit and
  // the finding kept over the change of hands ends there. The branch as pushed below, or as just fetched, decides.
  const start = current ? null : extraRefs[0]?.split(':')[0] ?? git(call.project, ['rev-parse', routeRef(branch)]).out;
  const missing = current ? [] : [...new Set(countedReceipts(model, id).kept.map((e) => e.source.head))].filter((head) => startsWithout(head, start));
  return { message: `${actor.id} claims ${id}`, changes: [newReceipt('claim', id, { taskVersion: t.version, branch, baseline, paths, ...(startedOn && { on: startedOn }), ...(missing.length && { missing }) }, actor, 'implementer')], extraRefs, leases, shared, restart, note: retiredNote(model, t) };
}

const plain = (message) => Object.assign(new Error(message), { plain: true });

export default {

  claim(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    let shared = [], restart, mismatches = [], note, receipt;
    const res = write(opts, actor, (model) => {
      // Read first, so an invalid setting fails on any ledger.
      const settings = parallelSettings(model.hb);
      checkDependency(model, id, opts.on, (on) => retypeTask(opts, call.typed, { on }), 'claimed');
      const plan = claimPlan(model, id, actor, settings, { on: opts.on, hint: true });
      ({ shared, restart, note } = plan);
      [[receipt]] = plan.changes;
      mismatches = branchMismatches(model, task(model, id));
      return plan;
    });
    if (note) out('stderr', `${note}\n`);
    for (const m of mismatches) out('stderr', `warning: ${mismatchText(m)}\n`);
    restartNote(`hb/task/${id}`, restart);
    sharedNotes(id, shared);
    print(opts, { id, ledger: res.commit, branch: `hb/task/${id}`, receipt, ...(mismatches.length && { mismatches }) }, `${actor.id} claimed ${id} on hb/task/${id}${receipt.on ? `, started on the reviewed branch of ${receipt.on} at ${receipt.baseline.slice(0, 12)}; it lands after ${receipt.on}` : ''}`);
    printNext(opts, [id], actor, res.after);
  },

  next(opts) {
    if (opts.parallel !== undefined) return proposeParallel(opts);
    const actor = makeActor(opts, call.env);
    let shared = [], restart, mismatches = [], note;
    const res = write(opts, actor, (model) => {
      const settings = parallelSettings(model.hb);
      const refused = new Map();
      for (const { task: t } of proposalOrder(model)) {
        const d = model.derived(t.id);
        if (d.claim || (STAGE[d.stage] > STAGE.READY && !confirmationDue(d) && !repairNext(d))) continue;
        if (d.startHold) continue; // passedOver names the hold
        try {
          const plan = claimPlan(model, t.id, actor, settings);
          ({ shared, restart, note } = plan);
          mismatches = branchMismatches(model, t);
          return { ...plan, result: t.id };
        } catch (e) { if (!e.refusal) throw e; refused.set(t.id, e.message); }
      }
      const lines = passedOver(model, actor, settings.exclusive, { refused }).map((l) => l.reason);
      throw Object.assign(plain(`no task is available for this actor\n${lines.join('\n') || 'no unfinished task'}`), { refusal: true });
    });
    if (note) out('stderr', `${note}\n`);
    for (const m of mismatches) out('stderr', `warning: ${mismatchText(m)}\n`);
    restartNote(`hb/task/${res.result}`, restart);
    sharedNotes(res.result, shared);
    print(opts, { id: res.result, ledger: res.commit, ...(mismatches.length && { mismatches }) }, `${actor.id} claimed ${res.result}`);
    printNext(opts, [res.result], actor, res.after);
  },

  heartbeat(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    write(opts, actor, (model) => {
      const c = model.derived(id).claim;
      if (!c || c.actor.id !== actor.id) throw new Error(`${actor.id} does not hold ${id}`);
      return { message: `Heartbeat ${id}`, changes: [newReceipt('heartbeat', id, {}, actor, 'implementer')] };
    });
    print(opts, { id }, `lease renewed for ${id}`);
  },

  release(opts) {
    const id = opts._[0];
    const actor = makeActor(opts, call.env);
    if (!opts.reason) throw new Error('release needs --reason');
    const res = write(opts, actor, (model) => {
      const t = task(model, id);
      // Read from the receipts, so a claim kept on a task that has since become a parent can be released.
      const { valid, legacy } = countedReceipts(model, id);
      const c = activeClaim(valid, legacy).claim;
      if (!c) throw new Error(`${id} has no active claim`);
      if (actor.id !== c.actor.id && !roleFor(model, t, 'po', actor.id) && !coordinatorFor(model, t, actor.id)) throw new Error(`${actor.id} may not release ${id}`);
      const receipt = newReceipt('release', id, { reason: opts.reason, released: c.actor.id }, actor, actor.id === c.actor.id ? 'implementer' : 'coordinator');
      return { message: `Release ${id}`, changes: [receipt], result: receipt[0] };
    });
    const finished = countedReceipts(res.after, id).finished.has(res.result);
    const stage = res.after.derived(id).stage;
    print(opts, { id, ledger: res.commit, finished, stage }, finished ? `released ${id}; it stays ${stage} and its finished work is kept`
      : `released ${id}; it needs a new PO decision (ready) before it can be claimed again`);
    printNext(opts, [id], actor, res.after);
  },

  // Brings a stale task branch up to the workflow remote's task-specific integration target after a release: a merge in a temporary
  // worktree, pushed without force by the claimant, coordinator or PO. --no-push keeps the merge and prints the push.
  // --drift also merges a target that holds newer commits on the same release (DH-1549); automatic callers never pass it.
  refresh(opts) {
    const id = opts._[0];
    if (!id) throw new Error('usage: refresh <id> [--drift] [--no-push] --as <actor>');
    if (opts.dryRun) throw new Error('refresh writes no ledger; use --no-push to merge without pushing');
    if (opts.ref) throw new Error('refresh reads the current backlog and the active release; --ref is not allowed');
    if (!opts.noPush) {
      guardWorkflowWrite(call);
      guardReadOnly();
    }
    const actor = makeActor(opts, call.env);
    const model = load(opts);
    const t = task(model, id);
    const d = model.derived(id);
    const integration = liveBranch(model.hb, t.meta.integration) || 'main';
    const branch = `hb/task/${id}`;
    const reply = (outcome, data, text) => print(opts, { id, stage: d.stage, integration, outcome, ...data }, text);

    // A parent has no branch of its own, and a task at VERIFY or later is integrated already: neither is refreshed.
    if (d.children.length) return reply('ineligible', { children: d.children.map((c) => c.id) }, `${id} is a parent task and has no branch of its own; nothing was merged. Refresh a child task instead.`);
    if (STAGE[d.stage] >= STAGE.VERIFY) return reply('integrates', {}, `${id} is ${d.stage}; it integrates as it is, so nothing was merged; its branch is refreshed only at IMPLEMENTING or REVIEW.`);
    if (!['IMPLEMENTING', 'REVIEW'].includes(d.stage)) return reply('ineligible', {}, `${id} is ${d.stage}; a task branch is refreshed only at IMPLEMENTING or REVIEW, so nothing was merged.`);

    readRunJournal(call.project, id);
    const active = activeRelease();
    if (!active) throw new Error(`cannot read the active release from ${stateRel(call.project, 'active.json')}; nothing was merged. Run hb doctor, activate a release, then run this command again.`);

    const remote = fetchBranch(branch);
    if (remote.missing) throw new Error(`${routeName()} has no ${branch}; nothing was merged. Claim ${id} with hb task claim ${id} --as ${actor.id}, then run this command again.`);
    if (remote.error) throw new Error(`${remote.error}; nothing was merged.`);
    const head = git(call.project, ['rev-parse', remote.ref]).out;
    const branchRelease = releaseAt(head);
    if (!branchRelease) throw new Error(`${branch} has no readable ${stateRel(call.project, 'ledger.json')} naming a release; nothing was merged. Restore the harness files on the branch, or claim ${id} again.`);
    const drift = branchRelease === active;
    if (drift && !opts.drift) return reply('no-op', { release: active, head }, `${id} needs no refresh: ${branch} already names the active harness ${active}; nothing was merged or pushed. To merge newer ${integration} commits on the same release, run hb task refresh ${id} --drift.`);

    // A merge would bring the integration branch in beside the first task's commits, and the review range would then
    // cover both tasks (DH-2850).
    const first = d.startedOn && model.derived(d.startedOn.task);
    if (first && !landed(first.stage) && !ended(first.stage)) throw refuse(`${id} was started on ${first.id}, which is at ${first.stage} and has not landed; nothing was merged. Land ${first.id} first, then run this command again.`);

    // Who may push this branch: its claimant, its coordinator or its PO, and no one else.
    const allowed = [d.claim?.actor.id, ...effectiveRoles(model, t).po.actors, ...effectiveRoles(model, t).coordinator.actors].filter(Boolean);
    const mayPush = allowed.includes(actor.id) || coordinatorFor(model, t, actor.id);
    const who = allowed.length ? `only ${allowed.join(', ')} may` : 'no claimant, coordinator or PO is recorded, so no one may';
    if (!opts.noPush && !mayPush) throw refuse(`${actor.id} may not push ${branch}: ${who}. Run hb task refresh ${id} --no-push to inspect the merge without pushing it; nothing was merged.`);

    const target = fetchBranch(integration);
    if (target.missing) throw new Error(`${routeName()} has no ${integration}; nothing was merged. Push that branch or correct ${id}'s integration field, then run this command again.`);
    if (target.error) throw new Error(`${target.error}; nothing was merged.`);
    const targetHead = git(call.project, ['rev-parse', target.ref]).out;
    const targetRelease = releaseAt(targetHead);
    if (targetRelease !== active) {
      throw refuse(`${branch} names harness ${branchRelease}, and the active release is ${active}, but ${routeName()}/${integration} names ${targetRelease ?? 'no harness release'}, so merging it would not bring the branch up to date; nothing was merged. Push the activation of ${active} to ${integration}, then run hb task refresh ${id} again.`);
    }
    // Merging would change nothing here, but the branch's ledger would stay stale: report it rather than push a no-op.
    if (git(call.project, ['merge-base', '--is-ancestor', targetHead, head], { allowFail: true }).ok) {
      if (drift) return reply('no-op', { release: active, head }, `${id} needs no refresh: ${branch} names the active harness ${active} and already contains ${routeName()}/${integration}; nothing was merged or pushed.`);
      throw new Error(`${branch} already contains ${routeName()}/${integration}, but its ledger names ${branchRelease} rather than the active ${active}; nothing was merged or pushed. Move the branch to the active release, or claim ${id} again.`);
    }

    const dir = path.join(os.tmpdir(), `hb-refresh-${id}-${process.pid}-${randomBytes(3).toString('hex')}`);
    const added = git(call.project, ['worktree', 'add', '-q', '--detach', dir, call.route.key ? head : remote.ref], { allowFail: true });
    forgetRemoteMemo();
    if (!added.ok) throw new Error(`cannot create a temporary worktree at ${dir}: ${added.err || `git exited ${added.status}`}; nothing was merged or pushed.`);
    const drop = () => {
      const res = git(call.project, ['worktree', 'remove', '--force', dir], { allowFail: true });
      if (!res.ok) out('stderr', `note: could not remove the temporary worktree ${dir}: ${res.err || `git exited ${res.status}`}\n`);
    };
    const merged = git(dir, ['merge', '--no-edit', call.route.key ? targetHead : target.ref], { allowFail: true });
    if (!merged.ok) {
      const files = git(dir, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--diff-filter=U'], { allowFail: true }).out.split('\n').filter(Boolean);
      drop();
      // hb pump matches the words "conflicts in" to skip this one task: keep them.
      const repair = mayPush ? `Let the conflict workflow resolve it on the task branch:\nhb run hornbook-conflict --task ${id} --as ${actor.id}\nOr resolve it by hand:` : 'Resolve it by hand:';
      if (files.length) throw new Error(`merging ${routeName()}/${integration} into ${branch} conflicts in ${files.join(', ')}; nothing was pushed and ${branch} is unchanged. ${repair}\n${refreshRoute(id, integration, dir)}`);
      throw new Error(`merging ${routeName()}/${integration} into ${branch} failed: ${merged.err || `git exited ${merged.status}`}; nothing was pushed and ${branch} is unchanged.`);
    }
    const to = git(dir, ['rev-parse', 'HEAD']).out;
    const mergedRelease = releaseAt('HEAD', dir);
    if (mergedRelease !== active) {
      throw new Error(`merged ${routeName()}/${integration} into ${branch} in ${dir}, but the result names harness ${mergedRelease ?? 'none'} rather than the active ${active}; nothing was pushed. Inspect ${dir}, or claim ${id} again.`);
    }
    const pushCommand = call.route.key ? `verify the private destination ${routeName()} from ${dir} before pushing HEAD to refs/heads/${branch}`
      : `git -C "${dir}" push origin HEAD:refs/heads/${branch}`;
    const pushNote = mayPush ? '' : `\nOnly the claimant, coordinator or PO may push it (${allowed.join(', ') || 'none recorded'}); ${actor.id} may not.`;
    const removeCommand = `git worktree remove --force "${dir}"`;
    if (opts.noPush) return reply('no-push', { release: { from: branchRelease, to: active }, from: head, to, worktree: dir }, `${id} refreshed in ${dir}: merged ${routeName()}/${integration} into ${branch} (${branchRelease} -> ${active}); nothing was pushed.${pushNote}\nInspect it with: git -C "${dir}" log --oneline -3\nPush it with: ${pushCommand}\nRemove it with: ${removeCommand}`);
    let pushed;
    try {
      pushed = lockRetry(() => pushWorkflowRefs(call.project, git, [], [`HEAD:refs/heads/${branch}`], { cwd: dir, route: call.route, env: call.env }));
    }
    catch (e) {
      if (!call.route.key) throw e;
      throw new Error(`${e.message}; the merged result is kept at ${dir}`);
    }
    if (!pushed.ok) {
      throw new Error(`pushed nothing: git could not push ${to.slice(0, 12)} to ${branch}: ${call.route.detail(pushed.err) || `git exited ${pushed.status}`}; ${routeName()}/${branch} is unchanged and the merged result is kept at ${dir}. Fix the cause, then push it with: ${pushCommand}\nThen remove it with: ${removeCommand}. Rerunning hb task refresh ${id} instead merges again from the branch's unchanged head.`);
    }
    // The branch moved: update the local copy so a later read in this checkout sees the new head.
    let updated;
    try { updated = fetchBranch(branch); }
    catch (e) { updated = { error: e.message }; }
    if (!updated.ref) out('stderr', `note: pushed ${branch}, but its local copy could not be updated: ${updated.error ?? `the branch is missing from ${routeName()}`}\n`);
    drop();
    return reply('pushed', { release: { from: branchRelease, to: active }, from: head, to }, `${id} refreshed: merged ${routeName()}/${integration} into ${branch} (${branchRelease} -> ${active}) and pushed ${head.slice(0, 12)} -> ${to.slice(0, 12)} without force.`);
  },

  // Tasks delivered outside the workflows, on the owner's explicit instruction or in an emergency repair; never a way
  // past a failing gate. It skips the groom, the separate READY approval, the claim and the run, and nothing else: each
  // task needs a Description, settled material findings, its own range ending on its integration branch, an
  // approving review of that head on the ledger by someone other than the actor and its implementers, and passed checks
  // on that head or on an integration commit that contains it. One ledger write records them all, marked direct, and
  // each task goes to ACCEPTANCE for its owner. The tasks of unfinished runs come only from hb, in-process (call.live).
  // With --repo and --branch, one task whose every path lies outside this repository is recorded with commits of that
  // sibling checkout: each commit check reads it and its freshly fetched origin/<branch> instead of this repository (DH-1817).
  direct(opts) {
    const actor = makeActor(opts, call.env);
    const usage = 'usage: direct <id> --range <base>..<head> --implementer <actor>[,<actor>] [--repo <sibling checkout> --branch <branch>] | direct --from <file of "<id> <base> <head> <implementer>[,<implementer>]" lines>, with --checks <file> --channel "<the owner\'s authorisation and where it was given>" --as <PO, owner or a delegate>';
    if (opts.preflight) {
      if (!opts._.length || ['range', 'from', 'implementer', 'checks', 'channel', 'repo', 'branch'].some((k) => opts[k] !== undefined)) throw new Error('usage: direct --preflight <id>... --as <who would record it>; it takes no range, checks or channel');
      const undeclared = checksNoneDeclaration();
      if (undeclared) throw refuse(checksNoneRefusal(undeclared));
      return directPreflight(opts, actor);
    }
    if ((opts.range === undefined) === (opts.from === undefined) || (opts.range !== undefined ? opts._.length !== 1 : opts._.length > 0 || opts.implementer !== undefined)
      || !opts.checks || !String(opts.channel ?? '').trim() || opts.review !== undefined || opts.integrated !== undefined
      || ((opts.repo !== undefined || opts.branch !== undefined) && (opts.range === undefined || !String(opts.repo ?? '').trim() || !String(opts.branch ?? '').trim()))) throw new Error(usage);
    const none = checksNoneDeclaration();
    if (none) throw refuse(checksNoneRefusal(none));
    if (opts.range !== undefined && !opts.implementer) throw refuse(`${opts._[0]}: no implementer named; give --implementer <actor>[,<actor>], whoever built the change`);
    if (!Array.isArray(call.live)) throw refuse('direct needs the tasks of the runs that have not ended, which hb task direct reads from Archon; run it as hb task direct, not through the script alone');
    const read = (file, what) => { try { return fs.readFileSync(path.resolve(call.cwd, file), 'utf8'); } catch (e) { throw refuse(`cannot read the ${what} file ${file}: ${e.message}`); } };
    const range = opts.range !== undefined && /^(\S+)\.\.(\S+)$/.exec(opts.range);
    if (opts.range !== undefined && !range) throw refuse(`--range is <base>..<head>, not ${opts.range}`);
    const entries = range ? [[opts._[0], range[1], range[2], opts.implementer]] : read(opts.from, '--from').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/\s+/));
    // Each task names whoever built it, so neither they nor the actor can be its reviewer.
    const malformed = entries.filter((e) => e.length !== 4 || e[3].split(',').some((a) => !/^[a-z]+:\S+$/.test(a)));
    if (!entries.length || malformed.length) throw refuse(`each --from line is "<id> <base> <head> <implementer>[,<implementer>]", the implementers whoever built the change${malformed.length ? `, not "${malformed[0].join(' ')}"` : '; the file lists no task'}`);
    const ids = entries.map(([id]) => id);
    if (new Set(ids).size !== ids.length) throw refuse('a task is named twice');
    let ran;
    try { ran = JSON.parse(read(opts.checks, 'checks')); } catch (e) { if (e.refusal) throw e; ran = null; }
    const checks = Array.isArray(ran?.checks) ? ran.checks.map(({ name, command, exitCode } = {}) => ({ name, command, exitCode })) : [];
    if (typeof ran?.commit !== 'string' || !checks.length || checks.some((c) => typeof c.name !== 'string' || !c.name.trim() || typeof c.command !== 'string' || !c.command.trim() || !Number.isInteger(c.exitCode))) {
      throw refuse(`the checks file ${opts.checks} is JSON {"commit": "<the commit they ran on>", "checks": [{"name": "...", "command": "...", "exitCode": 0}]}`);
    }
    const failed = checks.filter((c) => c.exitCode !== 0);
    if (failed.length) throw refuse(`checks ${failed.map((c) => `${c.name} (exit ${c.exitCode})`).join(', ')} did not pass; direct records passed checks only`);
    const root = fs.realpathSync(call.project);
    let repo = call.project, repository = null;
    if (opts.repo !== undefined) {
      const dir = path.resolve(call.cwd, opts.repo);
      if (!fs.existsSync(dir) || !git(dir, ['rev-parse', '--is-inside-work-tree'], { allowFail: true }).ok) throw refuse(`${opts.repo} is not a git checkout; --repo names the sibling checkout that holds the change`);
      if (!outsideRepository(root, dir)) throw refuse(`${opts.repo} lies inside this repository; --repo names a sibling checkout outside it`);
      repo = dir;
      // The origin URL as configured, without a user or password: a token there must not reach the ledger.
      const url = git(dir, ['config', '--get', 'remote.origin.url'], { allowFail: true }).out;
      let shown = url;
      try { const u = new URL(url); if (u.username || u.password) { u.username = ''; u.password = ''; shown = u.href; } } catch { /* a path or scp-style address has no password */ }
      repository = { path: opts.repo, url: shown };
    }
    const where = repository ? ` of ${repository.path}` : '';
    const sha = (rev) => git(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], { allowFail: true }).out || null;
    const ancestor = (a, b) => git(repo, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok;
    const fetched = new Set();
    const res = write(opts, actor, (model) => {
      const problems = [], changes = [];
      const standings = new Map(ids.map((id) => [id, directStanding(model, id, actor)]));
      const waits = directWaits(model, standings);
      for (const [id, baseRev, headRev, built] of entries) {
        const no = (why) => problems.push(`${id}: ${why}`);
        const { t, d, valid, role, parent, gaps } = standings.get(id);
        gaps.forEach(no);
        if (!t || parent) continue;
        // Asked here: once recorded, the task has landed and its dependencies no longer hold it back (DH-3111).
        waits(id).forEach(no);
        if (call.live.includes(id)) no('it is in a run that has not ended; let the run end or cancel it first');
        const named = [...new Set(built.split(','))];
        const implementers = new Set([...named, ...recordedBuilders(valid)]);
        // DH-1723's classification: a sibling record is for a task whose every path lies outside this repository.
        if (repository && !(t.meta.paths?.length && t.meta.paths.every((p) => outsideRepository(root, p)))) { no(`it is not external: --repo records only a task whose every path lies outside this repository, and ${t.meta.paths?.length ? 'its paths do not' : 'it names no paths'}`); continue; }
        const integration = repository ? opts.branch : liveBranch(model.hb, t.meta.integration) || defaultBranch(model);
        if (!fetched.has(integration)) {
          const f = lockRetry(() => git(repo, ['fetch', '-q', 'origin', `+refs/heads/${integration}:refs/remotes/origin/${integration}`], { allowFail: true }));
          if (!f.ok) throw new Error(fetchFailure(`${integration}${where}`, f.err));
          // The stage check below reads the ref listing, so it is listed again to see the tip the admission checks see.
          if (!repository) staleRefs(call.project);
          fetched.add(integration);
        }
        const tip = (repository ? sha(`refs/remotes/origin/${integration}`) : refs(call.project).get(`refs/remotes/origin/${integration}`)) ?? `refs/remotes/origin/${integration}`;
        const [base, head, checked] = [sha(baseRev), sha(headRev), sha(ran.commit)];
        for (const gap of directGaps(t, valid, implementers, base && head ? { base, head } : undefined, d.settled, d.kept)) no(gap);
        if (!base || !head) { no(`${!base ? baseRev : headRev} is not a commit in ${repository ? repository.path : 'this repository'}`); continue; }
        if (!ancestor(head, tip)) no(`its head ${head.slice(0, 12)} is not on origin/${integration}${where}, ${repository ? 'the branch --branch names' : 'its integration branch'}`);
        if (base === head || !ancestor(base, head)) no(`its range ${base.slice(0, 12)}..${head.slice(0, 12)} is empty, or its base is not an ancestor of its head`);
        // The review covers exactly this range, as the normal gate's review covers the batch from its baseline.
        const review = valid.filter((r) => approves(r) && r.base === base && r.head === head && r.actor.id !== actor.id && !implementers.has(r.actor.id)).at(-1);
        if (!review) no(`no approving review of ${base.slice(0, 12)}..${head.slice(0, 12)} on the ledger by anyone but ${actor.id} and its implementers (${[...implementers].join(', ')}); the reviewer records one with: hb task record ${id} review --file <file holding {"base": "${base}", "head": "${head}", "verdict": "approve", "findings": []}> --as <reviewer>`);
        if (!checked || !(checked === head || (ancestor(head, checked) && ancestor(checked, tip)))) no(`the checks ran on ${ran.commit}, which is neither its head nor a commit on origin/${integration}${where} that contains it`);
        if (problems.some((p) => p.startsWith(`${id}: `))) continue;
        const files = git(repo, ['diff', '--name-only', base, head]).out.split('\n').filter(Boolean);
        changes.push(newReceipt('direct', id, { route: 'direct', taskVersion: t.version, integrated: head, integration, ...(repository && { repository }), range: { base, head }, files, implementers: named,
          review: { receipt: review.file, reviewer: review.actor.id }, checks, checksCommit: checked, channel: String(opts.channel).trim(), ...ownerInForce(model, t) }, actor, role));
      }
      if (problems.length) throw refuse(`nothing recorded:\n  ${problems.join('\n  ')}`);
      // What only the recorded task can show is read on the model the write would leave.
      const check = (after) => {
        const short = ids.map((id) => after.derived(id)).filter((d) => d.stage !== 'ACCEPTANCE');
        if (short.length) throw refuse(`nothing recorded:\n  ${short.map((d) => `${d.id}: it would be ${d.stage}, not ACCEPTANCE: ${d.gates.find((g) => !g.ok)?.reasons.join('; ') ?? 'no gate says why'}`).join('\n  ')}`);
      };
      return { message: `${actor.id} records ${ids.join(', ')} as delivered directly`, changes, check };
    });
    print(opts, { ids, route: 'direct', ledger: res.commit ?? null },
      `recorded ${ids.join(', ')} as delivered directly, outside the workflows; each is at ACCEPTANCE for its owner: hb task accept <id> --channel "<words>" --as <owner>`);
  },

  // Where an accepted task's change later arrived, such as a staging branch merged to main by pull request: one `landing`
  // receipt per task in one write, by its coordinator or PO. It records what happened and proves only that the commit is on
  // origin's freshly fetched branch; a squash or rebase merge makes new commits, so the actor names the one on that branch.
  // On a private workflow route the receipt goes to the private ledger and the public commit must also contain the
  // accepted integration commit (test `contains`); with --same-tree it must instead have the tree of that commit or of a
  // later commit of the private integration branch that contains it (test `same-tree`), as one release commit per
  // release has. The receipt names its test and the private commit `compared`.
  // The stage, version, claim and acceptance stay as they were. Repeating a record (task, branch, commit) writes nothing,
  // also when origin's branch was deleted or rewritten since.
  landed(opts) {
    const ids = [...new Set(opts._)];
    const [branch, commit, channel] = [opts.on, opts.commit, opts.channel].map((v) => String(v ?? '').trim());
    if (!ids.length || !branch || !commit || !channel) throw new Error('usage: landed <id>... --on <branch> --commit <full commit id> [--pr <url>] --channel "<the words and where they were said>" [--same-tree] --as <coordinator or PO>');
    const actor = makeActor(opts, call.env);
    const bad = [];
    if (!/^[0-9a-f]{40}$/.test(commit)) bad.push(`--commit is a full 40-character commit id, not ${commit}`);
    if (opts.pr !== undefined && !/^https?:\/\/\S+$/.test(opts.pr)) bad.push(`--pr is an http or https URL, not ${opts.pr}`);
    if (!git(call.project, ['check-ref-format', `refs/heads/${branch}`], { allowFail: true }).ok) bad.push(`--on is a branch name, not ${branch}`);
    if (opts.sameTree && !call.route.key) bad.push('--same-tree is accepted only on a private workflow route; on this route the commit on origin is the integrated one');
    if (bad.length) throw refuse(`nothing recorded:\n  ${bad.join('\n  ')}`);
    // A read-only process is refused before the fetch moves a remote-tracking ref.
    guardWrite();
    // The proof is origin's branch as just fetched, never a local copy of it.
    const remote = fetchBranch(branch, originRoute);
    if (remote.error) throw new Error(`${remote.error}; nothing recorded`);
    const cause = remote.missing ? [`origin has no ${branch}`]
      : git(call.project, ['merge-base', '--is-ancestor', commit, remote.ref], { allowFail: true }).ok ? [] : [`${commit} is not on origin/${branch} after a fetch`];
    // The same-tree test reads each named task's private integration branch, fetched once here so the write only compares.
    const fetched = new Map();
    if (opts.sameTree) {
      const model = load(opts);
      for (const id of ids) {
        const decision = model.tasks.get(id) && decisionOf(model, id);
        const integration = decision && countedReceipts(model, id).valid.find((r) => r.file === decision.verify)?.integration;
        if (!integration || fetched.has(integration)) continue;
        const res = fetchBranch(integration);
        if (res.error) throw new Error(`${res.error}; nothing recorded`);
        if (res.missing) throw refuse(`nothing recorded:\n  ${id}: ${routeName()} has no ${integration}, the integration branch of its accepted verify, so the same-tree test has nothing to compare`);
        fetched.set(integration, res.ref);
      }
    }
    const treeOf = (rev) => git(call.project, ['rev-parse', '--verify', '-q', `${rev}^{tree}`], { allowFail: true }).out;
    const publicTree = opts.sameTree && treeOf(commit);
    let fresh = [];
    let repeated = [];
    const res = write(opts, actor, (model) => {
      const problems = [];
      fresh = [];
      repeated = [];
      for (const id of ids) {
        const no = (why) => problems.push(`${id}: ${why}`);
        const t = model.tasks.get(id);
        if (!t) { no(`there is no such task${otherCase(model, id)}`); continue; }
        const role = coordinatorFor(model, t, actor.id) ? 'coordinator' : roleFor(model, t, 'po', actor.id) ? 'po' : null;
        if (!role) no(`${actor.id} may not record it; only its coordinator (${holderOf(model, t, 'coordinator') || 'none'}), its PO (${holderOf(model, t, 'po') || 'none'}) or a delegate of either may`);
        const d = model.derived(id);
        if (d.stage !== 'DONE') { no(`it is ${d.stage}, not DONE; a landing is recorded after the owner's acceptance`); continue; }
        if (d.condition === 'PAUSED') { no('it is paused; its PO resumes it first'); continue; }
        const decision = decisionOf(model, id);
        const { valid } = countedReceipts(model, id);
        const verify = decision && valid.find((r) => r.file === decision.verify);
        if (!verify) { no('no owner acceptance of a counted verify or direct record'); continue; }
        if (!role) continue;
        if (valid.some((r) => r.type === 'landing' && r.verify === verify.file && r.branch === branch && r.landed === commit)) { repeated.push(id); continue; }
        // On a private workflow route the public commit must contain the exact accepted private result (DH-1076): the
        // actor's words alone never prove where an unrelated, squashed or rebased publication came from.
        const integrated = /^[0-9a-f]{40}$/.test(verify.integrated ?? '') ? verify.integrated : null;
        let compared = integrated;
        if (call.route.key && opts.sameTree) {
          // The accepted commit, then each later commit of the private integration branch descending from it, oldest first.
          const tip = fetched.get(verify.integration);
          const later = integrated && tip && git(call.project, ['merge-base', '--is-ancestor', integrated, tip], { allowFail: true }).ok
            ? git(call.project, ['log', '--reverse', '--ancestry-path', '--format=%H %T', `${integrated}..${tip}`]).out.split('\n').filter(Boolean).map((l) => l.split(' ')) : [];
          const candidates = integrated ? [[integrated, treeOf(integrated)], ...later] : [];
          compared = publicTree ? candidates.find(([, tree]) => tree === publicTree)?.[0] : undefined;
          if (!compared) {
            no(`the tree of ${commit} on origin/${branch} matches neither its accepted integration commit ${String(verify.integrated ?? 'none').slice(0, 12)} nor a later commit of ${routeName()}/${verify.integration} that contains it; the same-tree test needs the whole tree of the accepted work`);
            continue;
          }
        } else if (call.route.key && !(integrated && git(call.project, ['merge-base', '--is-ancestor', integrated, commit], { allowFail: true }).ok)) {
          no(`${commit} on origin/${branch} does not contain its accepted integration commit ${String(verify.integrated ?? 'none').slice(0, 12)}; on a private workflow route a landing names a public commit that holds the exact accepted result, or one with its tree when run with --same-tree`);
          continue;
        }
        fresh.push({ id, change: newReceipt('landing', id, { branch, commit, verify: verify.file, integrated: verify.integrated, channel, ...(opts.pr !== undefined && { pr: opts.pr }), ...(call.route.key && { test: opts.sameTree ? 'same-tree' : 'contains', compared }) }, actor, role) });
      }
      // Origin's branch matters only to a task not yet recorded: an identical repeat stays a no-op whatever the branch became.
      if (repeated.length < ids.length) problems.unshift(...cause);
      if (problems.length) throw refuse(`nothing recorded:\n  ${problems.join('\n  ')}`);
      if (!fresh.length) return null;
      // A receipt the model would not count is refused here, not written and ignored.
      const check = (after) => {
        for (const { id, change: [file] } of fresh) {
          const { valid, ignored } = countedReceipts(after, id);
          if (!valid.some((r) => r.file === file)) throw refuse(`nothing recorded:\n  ${id}: the landing would not count${ignored.find((i) => i.receipt === file) ? `: ${ignored.find((i) => i.receipt === file).reason}` : ''}`);
        }
      };
      return { message: `${actor.id} records the landing of ${fresh.map((f) => f.id).join(', ')} on ${branch}`, changes: fresh.map((f) => f.change), check };
    });
    const written = fresh.map((f) => f.id);
    print(opts, { ids, branch, commit, written, alreadyRecorded: repeated, ledger: res.commit ?? null },
      `${written.length ? `recorded the landing of ${written.join(', ')} on ${branch} at ${commit.slice(0, 12)}` : 'nothing written'}${repeated.length ? `${written.length ? '; ' : ': '}${repeated.join(', ')} already recorded` : ''}`);
  },

  pause(opts) { control(opts, 'checkpoint', { condition: 'PAUSED', reason: opts.reason }); },
  // A resume that would leave the task paused is refused and nothing is written: recorded, it would be ignored, and
  // exit 0 would read as a resumed task (DH-433).
  resume(opts) {
    const said = chatWords(opts);
    control(opts, 'resume', (model, id, actor) => {
      chatLimits(model, id, actor, said);
      // The project's human owner is pinned for one agent-owned task its own handovers name no resumer for (DH-1071).
      const pin = id !== '*' && resumeOwners(model, model.tasks.get(id)).project;
      return { channel: opts.channel ?? said?.source, ...ownerInForce(model, model.tasks.get(id)), ...(pin && { projectOwner: pin }), ...(said && { said }) };
    }, undefined, (after, id, actor) => {
      if (said && after.derived(id).condition === 'PAUSED') throw refuse(`limit (b): ${said.person} may not resume ${id}: a paused task is resumed by its PO, its owner, a person the PO delegated, or, while the task's po and owner are both agents, the human owner its latest accepted handover names or, without one, the project's human owner; nothing recorded and ${id} stays paused`);
      if (id !== '*' && after.derived(id).condition === 'PAUSED') throw new Error(`${actor.id} may not resume ${id}: a paused task is resumed by its PO, its owner, a person the PO delegated, or, while the task's po and owner are both agents, the human owner its latest accepted handover names or, without one, the project's human owner; nothing recorded and ${id} stays paused. A doubt about a landing needs no pause: its coordinator takes the yes back with hb task land-yes ${id} --take-back --reason "<why>" and gives it again without a person`);
    });
  },
  // The coordinator's yes to landing (DH-2970): with pump.landAfterYes the pump lands a task only after it. It names the
  // reviewed commit, so work reviewed later needs one of its own; it is no acceptance and no gate reads it.
  'land-yes'(opts) {
    if (opts.takeBack) return takeYesBack(opts);
    if (opts.reason !== undefined) throw new Error('--reason goes with --take-back: land-yes <id> --take-back --reason "<why>" --as <coordinator>');
    const named = opts._.map((w) => { const [, id, commit] = /^([^@]+)@([0-9a-f]{7,40})$/i.exec(w) ?? []; return { id, commit: commit?.toLowerCase() }; });
    if (!named.length || named.some((n) => !n.id)) throw new Error('usage: land-yes <id>@<reviewed commit>... --as <coordinator>');
    const actor = makeActor(opts, call.env);
    let fresh;
    const res = write(opts, actor, (model) => {
      const problems = [];
      fresh = new Map();
      for (const { id, commit } of named) {
        const no = (why) => problems.push(`${id}: ${why}`);
        const why = yesRefusal(model, id, actor);
        if (why) { no(why); continue; }
        const d = model.derived(id);
        if (!d.reviewedHead?.startsWith(commit)) no(`${commit} is not its reviewed commit, which is ${d.reviewedHead ?? 'not known here'}`);
        else if (!d.landYes) fresh.set(id, newReceipt('land-yes', id, { head: d.reviewedHead }, actor, 'coordinator'));
      }
      if (problems.length) throw refuse(`nothing recorded:\n  ${problems.join('\n  ')}`);
      return fresh.size ? { message: `${actor.id} says yes to landing ${[...fresh.keys()].join(', ')}`, changes: [...fresh.values()] } : null;
    });
    const ids = [...new Set(named.map((n) => n.id))], written = [...fresh.keys()];
    print(opts, { ids, written, ledger: res.commit ?? null },
      written.length ? `${written.join(', ')} may land at the commit named; work reviewed later needs a yes of its own` : `nothing written: ${ids.join(', ')} already has this yes`);
  },
  // A start hold (DH-2146): the pump's READY approval and the automatic choice of the next task to claim (hb task next, the
  // brief's claim plan) leave a held REFINING or READY task alone until --clear, or until the --until task is DONE or CLOSED.
  'start-hold'(opts) {
    const id = opts._[0];
    const reason = typeof opts.reason === 'string' ? opts.reason.replace(/\s+/g, ' ').trim() : '';
    if (!id || !reason || opts.until === '') throw new Error('usage: start-hold <id> --reason "<why>" [--until <task>] [--clear] --as <coordinator or PO>');
    const cleared = !!opts.clear;
    const until = cleared || opts.until === undefined ? undefined : String(opts.until);
    const actor = makeActor(opts, call.env);
    write(opts, actor, (model) => {
      const d = model.derived(task(model, id).id);
      // A receipt written while the task is paused would not count (validReceipts), so none is written.
      if (d.condition === 'PAUSED') throw refuse(`${id} is paused; a start hold is recorded only after its PO resumes it with hb task resume ${id} --channel "<words>" --as <po>`);
      // A hold is lifted at any stage, so one left from before a claim never outlives the reason for it.
      if (!cleared && !['REFINING', 'READY'].includes(d.stage)) throw refuse(`${id} is ${d.stage}; a start hold is recorded only on a REFINING or READY task`);
      if (until === id) throw refuse(`${id} cannot be held until itself`);
      if (until !== undefined && !model.tasks.has(until)) throw refuse(`--until names no task ${until}${otherCase(model, until)}`);
      decides(model, id, actor, ['coordinator', 'po'], 'hold the start of');
      return { message: `${cleared ? 'Clear the start hold of' : 'Hold the start of'} ${id}`, changes: [newReceipt('start-hold', id, { reason, ...(until !== undefined && { until }), ...(cleared && { cleared: true }) }, actor, coordinatorFor(model, task(model, id), actor.id) ? 'coordinator' : 'po')] };
    });
    print(opts, { id, type: 'start-hold', reason, until: until ?? null, cleared }, cleared ? `cleared the start hold of ${id}`
      : `${id} is held from the pump's READY approval and the automatic claim (${reason})${until ? ` until ${until} is DONE` : ''}; clear it with hb task start-hold ${id} --clear --reason "<why>"`);
  },

  // Somebody checked why a paused or held task waits and the reason still holds (DH-2978), so hb brief leaves the task out
  // of its long waits for a week. It moves nothing: the pause or hold, its reason and its start stay as they are.
  'still-waits'(opts) {
    const id = opts._[0];
    const reason = typeof opts.reason === 'string' ? opts.reason.replace(/\s+/g, ' ').trim() : '';
    if (!id || !reason) throw new Error('usage: still-waits <id> --reason "<one sentence>" --as <coordinator or PO>');
    const actor = makeActor(opts, call.env);
    write(opts, actor, (model) => {
      const d = model.derived(task(model, id).id);
      decides(model, id, actor, ['coordinator', 'po'], 'record a check of why it waits for');
      if (ended(d.stage) || !(d.condition === 'PAUSED' || d.groomHold || d.startHold)) throw refuse(`${id} is neither paused nor held, so it has no reason to check; nothing recorded`);
      return { message: `Check why ${id} waits`, changes: [newReceipt('still-waits', id, { reason }, actor, coordinatorFor(model, task(model, id), actor.id) ? 'coordinator' : 'po')] };
    });
    print(opts, { id, type: 'still-waits', reason }, `recorded that ${id} still waits (${reason}); hb brief names it again after a week`);
  },

  // Who accepted that an upgrade moves tasks to another stage, and why (DH-3062). hb upgrade runs this with the script of the
  // release it is about to activate, since the active one may not know the record. `ledger` is the commit whose stages it compared:
  // on any other the listed facts may differ. A repeat by the same person for the same reason adds no record.
  'accept-upgrade'(opts) {
    if (typeof opts.file !== 'string') throw new Error('usage: accept-upgrade --file <what hb upgrade --accept wrote> --as <coordinator or PO>');
    const { ledger, ...data } = JSON.parse(fs.readFileSync(opts.file, 'utf8'));
    data.reason = scrub(data.reason).replace(/\s+/g, ' ').trim();
    const actor = makeActor(opts, call.env);
    const res = write(opts, actor, (model) => {
      if (model.commit !== ledger) throw new Error('the backlog changed while the upgrade compared it; nothing was recorded or activated. Run the same command again: it stays valid while the listed changes are the same');
      const tasks = data.tasks.map(({ id }) => task(model, id));
      for (const t of tasks) if (holderOf(model, t, 'coordinator') || holderOf(model, t, 'po')) decides(model, t.id, actor, ['coordinator', 'po'], 'accept the move of');
      if (model.receipts.get('*')?.some((r) => r.type === 'upgrade-accepted' && r.fingerprint === data.fingerprint && r.actor?.id === actor.id && r.reason === data.reason)) return null;
      const role = ['coordinator', 'po'].find((name) => tasks.some((t) => roleFor(model, t, name, actor.id))) ?? null;
      return { message: `Accept that ${data.to} moves ${tasks.map((t) => t.id).join(', ')}`, changes: [newReceipt('upgrade-accepted', '*', data, actor, role)] };
    });
    print(opts, { type: 'upgrade-accepted', ...data }, res.unchanged ? 'already recorded' : `recorded that ${actor.id} accepted ${data.tasks.length} moved task(s)`);
  },

  // Prepare an object only; the host pushes it together with the integration ref under leases.
  'integration-fence'(opts) {
    guardWrite();
    if (!/^[0-9a-f]{40}$/.test(opts.base ?? '') || !/^[0-9a-f]{16}$/.test(opts.attempt ?? '')) throw new Error('integration-fence needs a full --base and a 16-digit --attempt');
    const tree = git(call.project, ['rev-parse', `${opts.base}^{tree}`]).out;
    const env = { GIT_AUTHOR_NAME: 'Hornbook', GIT_AUTHOR_EMAIL: 'hornbook@localhost', GIT_COMMITTER_NAME: 'Hornbook', GIT_COMMITTER_EMAIL: 'hornbook@localhost' };
    const commit = git(call.project, ['commit-tree', tree, '-p', opts.base, '-m', `Integration fence ${opts.attempt}`], { env }).out;
    print(opts, { base: opts.base, fence: commit }, commit);
  },

  // Read only: would a verify receipt for base..head pass the ACCEPTANCE range conditions? Exit 0 either way.
  'integration-check'(opts) {
    const check = (model, { id, base, head }) => {
      task(model, id);
      const d = deriveTask(model, id, { repo: call.project, probe: { base, head } });
      return { ledger: model.commit, id, stage: d.stage, ...d.probe, reviewedHead: d.reviewedHead, batchBaseline: d.batchBaseline };
    };
    const commit = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
    if (opts.batch !== undefined) {
      if (!opts.json || opts._.length || opts.base !== undefined || opts.head !== undefined || opts.ref !== undefined || opts.noFetch)
        throw new Error('usage: integration-check --batch JSON --json');
      if (Buffer.byteLength(opts.batch) > 20 * 1024) throw new Error('integration-check batch exceeds 20 KiB');
      let ranges;
      try { ranges = JSON.parse(opts.batch); } catch { throw new Error('invalid integration-check batch JSON'); }
      if (!Array.isArray(ranges) || !ranges.length || ranges.length > 128 ||
          ranges.some(r => typeof r?.id !== 'string' || !r.id.trim() || !commit(r.base) || !commit(r.head) || Object.keys(r).length !== 3))
        throw new Error('integration-check batch needs 1 to 128 ranges with id, base and head (full commits)');
      const model = load(opts);
      const results = ranges.map(r => ({ base: r.base, head: r.head, ...check(model, r) }));
      return print(opts, { ledger: model.commit, results });
    }
    const [id] = opts._;
    for (const k of ['base', 'head']) if (!commit(opts[k])) throw new Error(`--${k} must be a full commit id`);
    const data = check(load(opts), { id, base: opts.base, head: opts.head });
    print(opts, data, (x) => (x.ok ? `${id}: ${opts.base.slice(0, 12)}..${opts.head.slice(0, 12)} may be integrated` : [`${id}: not ready to integrate:`, ...x.problems.map((p) => `  ${p}`)].join('\n')));
  },

  // Keep chosen text files with a task on the ledger (DH-1548), so a decision can cite evidence/<id>/<sha256> after the
  // scratch copy is gone: add with --file (repeatable), to one task or to several in one commit (DH-3186), list (read only), or
  // print one file with --show <sha256>.
  evidence(opts) {
    const [id, ...extra] = opts._;
    const files = opts.file ?? [];
    if (!id || (extra.length && !files.length) || (files.length && opts.show !== undefined)) throw new Error('usage: evidence <id>... --file <path> [--file <path>...] --as <actor> | evidence <id> [--json] | evidence <id> --show <sha256>');
    if (!files.length) {
      const model = load(opts);
      task(model, id);
      const list = (model.receipts.get(id) ?? []).filter((r) => r.type === 'evidence' && !validateReceipt(r).length)
        .flatMap((r) => r.files.map((f) => ({ reference: blobPath(id, f.sha256), name: f.name, bytes: f.bytes, sha256: f.sha256, actor: r.actor.id, date: r.at })));
      if (opts.show === undefined) {
        return print(opts, { id, ledger: model.commit, evidence: list }, list.length ? list.map((e) => `${e.reference} ${e.name} ${e.bytes} bytes, ${e.actor} ${e.date}`).join('\n') : `${id} has no retained evidence`);
      }
      const text = list.some((e) => e.sha256 === opts.show) ? model.files.get(blobPath(id, opts.show)) : undefined;
      if (text === undefined) throw new Error(`${id} has retained no evidence ${opts.show}; hb task evidence ${id} lists what it has`);
      if (bytesDigest(Buffer.from(text, 'utf8')) !== opts.show) throw new Error(`${blobPath(id, opts.show)} does not match its digest; it is not printed`);
      out('stdout', text);
      return;
    }
    const actor = makeActor(opts, call.env);
    // Every file is read and checked before the ledger is, so a refusal writes nothing and never quotes the content.
    const kept = readEvidence(files.map((f) => path.resolve(call.cwd, f)));
    const ids = [...new Set(opts._)];
    const several = ids.length > 1;
    const listed = kept.map(({ name, bytes, sha256 }) => ({ name, bytes, sha256 }));
    const res = write(opts, actor, (model) => {
      const problems = [];
      const changes = [];
      for (const one of ids) {
        const t = several ? model.tasks.get(one) : task(model, one);
        if (!t) { problems.push(`${one}: there is no such task${otherCase(model, one)}`); continue; }
        const role = coordinatorFor(model, t, actor.id) ? 'coordinator' : roleFor(model, t, 'po', actor.id) ? 'po' : roleFor(model, t, 'owner', actor.id) ? 'owner' : null;
        if (!role) {
          const may = `only the coordinator (${holderOf(model, t, 'coordinator') || 'unset'}), the PO (${holderOf(model, t, 'po') || 'unset'}), the owner (${ownerHolder(model, t) || 'unset'}) or a delegate they recorded may`;
          problems.push(several ? `${one}: ${actor.id} may not add evidence to it; ${may}` : `${actor.id} may not add evidence to ${one}; ${may}`);
          continue;
        }
        changes.push(...kept.map((f) => [blobPath(one, f.sha256), f.text]), newReceipt('evidence', one, { files: listed }, actor, role));
      }
      if (problems.length) throw refuse(several ? `nothing recorded:\n  ${problems.join('\n  ')}` : problems[0]);
      return { message: `Keep evidence for ${ids.join(', ')}`, result: listed, changes };
    });
    const tasks = ids.map((one) => ({ id: one, evidence: res.result.map((f) => ({ reference: blobPath(one, f.sha256), ...f })) }));
    print(opts, several ? { ledger: res.commit, tasks } : { id, ledger: res.commit, evidence: tasks[0].evidence },
      tasks.flatMap((t) => t.evidence.map((e) => `${e.reference} ${e.name} ${e.bytes} bytes`)).join('\n'));
  },
};
