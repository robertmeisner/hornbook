// hb task commands for reading the backlog: brief, start, next-step, list, sizes, report, show, status, who and history (DH-2298).
// Shared state and helpers come from task.mjs, which imports this module: read them only inside functions, never at load.
import { takenBackStep } from '../lib/pump-landing.mjs';
import { roleSources } from '../lib/role-sources.mjs';
import { declinesOf } from '../lib/declines.mjs';
import { authorizationForm } from '../lib/handover.mjs';
import { fastLaneSettings } from '../lib/fast-lane.mjs';
import { taskSizeText } from '../lib/task-size-line.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { STATUSES, openQuestions, settleLine, shellArg, sizeWord, runBudget, taskAims, taskCheckFinding } from '../lib/format.mjs';
import { git } from '../lib/ledger.mjs';
import { byOrdinal, claimChecks, parallelSettings, pathClaim, pathHolders, pathOverlap, priorityOf, proposalOrder, readyPathCounts, startHoldText } from '../lib/groom.mjs';
import { lastGroomSplit } from '../lib/split.mjs';
import { endedStore } from '../lib/brief-ended.mjs';
import { buildSplits, splitText } from '../lib/build-split.mjs';
import { gapText, landingGaps, landingLists, unknownText } from '../lib/landing-gap.mjs';
import { CLOSED, admissionSetting, countedReceipts, effectiveRoles, ended, failedMergeText, historyFetchText, keepQuotesSetting, liveBranch, makeActor, matchesResponsibility, noOwner, projectOwner, pumpConfirmSetting, quotesForm, repairDue, repairNext, roleDefaults, taskDecisions, continuingVersions, withOwner, dependencyWaits } from '../lib/state.mjs';
import { APART, CHANNEL_SUMMARY, COMBINE, DEFAULT, LANE_QUESTION, NAMES, OWNER_QUESTION, RECORDING, ROLES, firstTask, nextStep, stepText, ownerLines, resumePerson, resumersText, startHoldLine, takeoverLines, unsettledLines, wordsForm } from '../lib/next-step.mjs';
import { acceptedChangeOf, decisionOf } from '../lib/acceptance.mjs';
import { manifestName, statePath } from '../lib/names.mjs';
import { branchMismatches, cache, call, callerGroups, callerOf, checksNoneDeclaration, fastLaneProposalOf, harness, hasGoalFit, idOrder, load, loadLocal, mismatchText, openTasks, out, ownerHolder, print, resumeOwners, shareLine, sizeOf, stepView, task, acceptanceCheck, acceptanceWait } from '../task.mjs';
import { checkText, waitText } from '../lib/after-landing-wait.mjs';
import { ageText, longWaitLines, longWaits } from '../lib/long-waits.mjs';
import { ADD_CHECK, NO_CHECK_FINISHED } from '../lib/no-checks.mjs';

// Files and changed lines of a range, with code, tests and docs apart. A rename is one file, its lines counted from the
// new path; a binary file counts as a file with no lines. Null when git cannot diff the range.
const KIND = (p) => (p.startsWith('test/') || p.includes('.test.') ? 'tests' : p.endsWith('.md') ? 'docs' : 'code');

// The counts of `git diff --numstat -z` output: one file per record, a rename included.
export function numstatCounts(text) {
  const lines = { code: 0, tests: 0, docs: 0 };
  const parts = text.split('\0');
  let files = 0;
  for (let i = 0; i < parts.length; i++) {
    const m = /^([\d-]+)\t([\d-]+)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    let file = m[3];
    // A rename is a record with an empty path, then the old path and the new one; the category is the new path's.
    if (file === '') { file = parts[i + 2]; i += 2; }
    files += 1;
    lines[KIND(file)] += (m[1] === '-' ? 0 : Number(m[1])) + (m[2] === '-' ? 0 : Number(m[2]));
  }
  return { files, lines };
}

export function delivered(project, base, head) {
  const res = git(project, ['diff', '--numstat', '-z', base, head], { allowFail: true });
  return res.ok ? numstatCounts(res.out) : null;
}

// The kept counts of `sizes --counts`, by `<base>..<head>`: an unreadable or malformed file is an empty one, and an
// entry that is not whole counts is read as absent. The file is written whole through a renamed temporary file, and a
// failed write keeps nothing, as the counts are only a saving.
const wholeCount = (n) => Number.isInteger(n) && n >= 0;

function readCounts(file) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; }
}

function keptCounts(entry) {
  const l = entry?.lines;
  return wholeCount(entry?.files) && wholeCount(l?.code) && wholeCount(l?.tests) && wholeCount(l?.docs) ? { files: entry.files, lines: { code: l.code, tests: l.tests, docs: l.docs } } : null;
}

function writeCounts(file, counts) {
  const tmp = `${file}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, `${JSON.stringify(counts)}\n`); fs.renameSync(tmp, file); } catch { try { fs.rmSync(tmp, { force: true }); } catch { /* nothing kept */ } }
}

const sizeLine = (t) => `${t.id.padEnd(8)} ${t.class} ${t.chars} characters, ${t.criteria} criteria, ${t.steps} plan steps, ${t.paths} paths; `
  + `delivered ${t.files ?? 'unknown'} files, code ${t.lines.code ?? 'unknown'}, tests ${t.lines.tests ?? 'unknown'}, docs ${t.lines.docs ?? 'unknown'}; `
  + `groom rounds ${t.groomRounds}, review rounds ${t.reviewRounds ?? 'unknown'}` + (t.finding ? `; ${t.finding}` : '');

const callerLabel = (c) => (c.name === null && c.key === null ? 'unknown' : `${c.name ?? '-'}/${c.key ?? '-'}`);

const linkText = (d) => [
  ...(d.closed ? [`closed as ${d.closed.kind}${d.closed.duplicateOf ? ` of ${d.closed.duplicateOf}` : ''} by ${d.closed.by} at ${d.closed.at}: ${d.closed.reason} (it was ${d.closed.from}; reopen: hb task reopen ${d.id} --channel "<words>" --as <po>)`] : []),
  ...(d.children.length ? [`parent of ${d.children.map((c) => `${c.id} ${c.stage}`).join(', ')}; its stage follows its children`] : []),
  ...(d.parent ? [`child of ${d.parent}`] : []),
  ...(d.route === 'direct' ? [`delivered directly, outside the workflows: ${d.direct.receipt}${d.direct.repository ? ` in ${d.direct.repository.path} (${d.direct.integration})` : ''}; range ${d.direct.range.base}..${d.direct.range.head}; implementers ${d.direct.implementers.join(', ')}; review ${d.direct.review}; checks on ${d.direct.checksCommit}: ${d.direct.checks.map((c) => `${c.name} (${c.command}) exit ${c.exitCode}`).join(', ')}; files: ${d.direct.files.join(', ') || 'none'}`] : []),
].map((l) => `${l}\n`).join('');

const gateText = (d) => d.gates.map((g) => `  ${g.ok ? 'ok  ' : 'todo'} ${g.into}${g.legacy ? ' (legacy, unverified)' : ''}${g.direct ? ' (direct)' : ''}${g.reasons.length ? `: ${g.reasons.join('; ')}` : ''}`).join('\n');

// The line under the stage for roles a handover moved (DH-2647): each holder with its roles and the handover's receipt;
// empty while every field, or the project default behind an empty owner field, still holds.
function movedRoles(model, t, roles) {
  const { meta } = withOwner(model, t);
  const moved = new Map();
  for (const [role, { holder, via }] of Object.entries(roles)) {
    if (holder !== (meta[role] ?? '')) moved.set(via[holder], { holder, roles: [...(moved.get(via[holder])?.roles ?? []), role] });
  }
  return moved.size ? `roles now: ${[...moved].map(([receipt, m]) => `${m.holder} is ${m.roles.join(', ')} by ${receipt}; `).join('')}for these roles the handover counts, not the fields above\n` : '';
}

// The fields of a task that name the retired branch, read as the project's integration branch (DH-1301): its stored
// fields stay, and claim, groom and build use `liveBaseline` and `liveIntegration`, each set only when it differs.
function liveTargets(model, t) {
  const live = {};
  for (const [field, key] of [['baseline', 'liveBaseline'], ['integration', 'liveIntegration']]) {
    const now = liveBranch(model.hb, t.meta[field]);
    if (now !== t.meta[field]) live[key] = now;
  }
  return live;
}

// The tasks connected to `t` (hb task show --related, DH-928), once each in ordinal order: named by id in its title or
// section text, listed in its dependencies, or open with paths that overlap its own. Every id must be on the ledger.
// An overlap counts when it blocks, or is shared while the other claim holds paths (pathClaim); `paths` are the entries
// of the other task that overlap. A task saved with no paths has no `paths` relation.
function relatedTasks(model, t) {
  const text = [t.meta.title, ...Object.values(t.sections).flatMap((s) => (Array.isArray(s) ? s.map((c) => c.text) : [s]))].join('\n');
  const named = new Set(text.match(/\b[A-Z][A-Z0-9]*-\d+(?:\.\d+)*\b/g));
  const deps = new Set([].concat(t.meta.dependencies ?? []));
  const { exclusive } = parallelSettings(model.hb);
  return byOrdinal(model).flatMap((o) => {
    if (o.id === t.id) return [];
    const d = model.derived(o.id);
    const why = [named.has(o.id) && 'named', deps.has(o.id) && 'dependency'].filter(Boolean);
    let grade = {};
    if (!ended(d.stage) && d.condition !== 'SUPERSEDED') {
      const held = pathClaim(model, o.id);
      const over = pathOverlap(held ? held.paths ?? [] : o.meta.paths ?? [], t.meta.paths ?? [], exclusive);
      if (over.blocking.length) grade = { overlap: 'blocking', paths: [...new Set(over.blocking.map(([x]) => x))] };
      else if (held && over.shared.length) grade = { overlap: 'shared', paths: [...new Set(over.shared)] };
      if (grade.overlap) why.push('paths');
    }
    return why.length ? [{ id: o.id, title: o.meta.title, stage: d.stage, claim: d.claim?.actor.id ?? null, why, ...grade }] : [];
  });
}

// --- brief: the read-only state a new coordination session needs ---

// The task stages `next` answers for, in the order the derived stage lists them.
const NEXT_STAGES = ['READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'];

const ids = (list) => (list.length ? list.join(', ') : 'none');

// The one next action of a task, from its stage and derived state (acceptance point #2); `wait` is its after-landing
// wait at ACCEPTANCE (DH-2359), if any.
function nextAction(model, t, d, wait) {
  const id = t.id;
  if (d.condition === 'PAUSED') return 'paused: resume needs the PO, owner or a delegated human';
  // A parent's stage follows its children and has no gates of its own; its action is to follow them.
  if (model.children.has(id)) return `parent: follow ${model.children.get(id).join(', ')}`;
  if (d.stage === 'READY') {
    if (d.startHold && !d.claim) return `waits: ${startHoldLine(id, d.startHold)}`;
    const dependency = d.gates.find((g) => g.into === 'IMPLEMENTING')?.reasons.find((r) => r.startsWith('dependency'));
    return dependency ? `waits: ${dependency}` : `claim: hb task claim ${id} --as <you>`;
  }
  if (d.stage === 'IMPLEMENTING') {
    return d.claim ? `run: hb run hornbook-task --task ${id} --as ${d.claim.actor.id}` : `claim: hb task claim ${id} --as <you> (finished work kept)`;
  }
  if (d.stage === 'REVIEW') {
    // A claimed task owing only repair evidence for accepted findings, or a build of a merge that still fails a check, gets
    // its repair build (DH-1705, DH-3149).
    if (d.claim && repairDue(d)) {
      const build = `hb run hornbook-task --task ${id} --as ${d.claim.actor.id}`, later = d.repairOwed?.build;
      if (!later) return `repair: ${build}`;
      // What a build of the merge left behind is said with the command, and a delivery to try again before it (DH-3161).
      const history = failedMergeText(d.repairOwed);
      return later.retry ? `repair: ${history}; if that is refused too, ${build}` : `repair: ${build} (${history})`;
    }
    if (!d.claim && repairNext(d)) return `claim: hb task claim ${id} --as <you> (${d.repairOwed ? failedMergeText(d.repairOwed) : 'accepted findings to repair'})`;
    // Findings kept over a change of hands were weighed already: they wait for the build and its review (DH-3060).
    if (d.open.code.length || d.open.owed.some((f) => !f.kept)) return `adjudicate: hb run hornbook-adjudicate --task ${id} --subject code --as <coordinator>`;
    return `review: ${d.gates.find((g) => g.into === 'VERIFY')?.reasons[0] ?? 'review the task branch'}`;
  }
  if (d.historyFetch) return `waits: ${historyFetchText(d.historyFetch)}`;
  const back = d.stage === 'VERIFY' && takenBackStep(id, d);
  if (back) return back;
  if (d.stage === 'VERIFY' && checksNoneDeclaration()) return NO_CHECK_FINISHED;
  // A reviewed fast-lane task waits on the coordinator's diff attestation while its command would not refuse (DH-1812).
  if (d.stage === 'VERIFY' && d.fastLane?.next) return `attest: inspect the diff and attest it with ${d.fastLane.next}`;
  if (d.stage === 'VERIFY') return `verify: integrate into ${liveBranch(model.hb, t.meta.integration) || 'main'} and record verify`;
  if (wait) return `waits: ${waitText(wait)}`;
  return ownerHolder(model, t) ? `accept: ${ownerHolder(model, t)} runs hb task accept ${id} or reject` : `accept: ${noOwner(model)}`;
}

// The coordinator's route for a pause a person lifts in the chat (DH-1116): its agent coordinator by field or handover
// records the person's decision; empty when no person or no agent coordinator qualifies.
function chatResume(model, id) {
  const t = task(model, id);
  const roles = effectiveRoles(model, t);
  const coordinator = roles.coordinator.holder;
  const resumers = resumeOwners(model, t);
  const person = resumePerson(roles.po.holder, roles.owner.holder, resumers.handover ?? resumers.project);
  return person && coordinator && !coordinator.startsWith('human:')
    ? ` When ${person} says in the chat to resume it, its coordinator records it: \`hb task resume ${id} ${wordsForm(person, coordinator, quotesForm(model))}\`.` : '';
}

// What to do when the reason of a pause has ended: who may resume the task, and the command that records their decision.
export function resumeText(model, id) {
  const t = task(model, id);
  const roles = effectiveRoles(model, t);
  const resumers = resumeOwners(model, t);
  const words = quotesForm(model) === 'summary' ? CHANNEL_SUMMARY : '<their words and where they said them>';
  return `${resumersText({ po: roles.po.holder, owner: roles.owner.holder, handoverOwner: resumers.handover ?? resumers.project })}.${
    chatResume(model, id) || ` They record it: \`hb task resume ${id} --channel "${words}" --as <that person>\`.`}`;
}

// The repair build is named first only at REVIEW, where branch findings are owed; findings owed later are integration
// findings, which keep the adjudication route alone (DH-1705).
const repairBuild = (d) => d.stage === 'REVIEW' ? `, repair it with hb run hornbook-task --task ${d.id} --as <claimant>; if its repair is not code` : ' whose repair is not code';

// The counted checkpoint that paused a task last.
const latestPause = (model, id) => countedReceipts(model, id).valid.filter((r) => r.type === 'checkpoint' && r.condition === 'PAUSED').at(-1);

function actionableTask(model, d) {
  const receipts = model.receipts.get(d.id) ?? [];
  const ref = (file) => model.files.has(file) ? [{ kind: 'ledger', value: `${model.commit}:${file}` }] : [];
  const blockers = [];
  if (d.condition === 'PAUSED') {
    const pause = latestPause(model, d.id);
    blockers.push({ message: `Task ${d.id} is paused${pause?.reason ? `: ${pause.reason}` : ''}`, references: pause ? ref(pause.file) : [] });
  }
  if (d.children.length) {
    for (const child of d.children) for (const blocker of actionableTask(model, model.derived(child.id)).blockers) blockers.push({ ...blocker, message: `${child.id}: ${blocker.message}` });
  } else {
    const gate = d.gates.find((g) => !g.ok);
    for (const reason of gate?.reasons ?? []) {
      const references = receipts.filter((r) => reason.includes(r.file)).flatMap((r) => ref(r.file));
      blockers.push({ message: reason, references });
    }
    for (const finding of [...d.open.task, ...d.open.code, ...(d.repairs ?? []).filter((r) => !r.repair)]) {
      if (!blockers.some((b) => b.message.includes(`${finding.receipt}#${finding.finding}`)))
        blockers.push({ message: `${finding.receipt}#${finding.finding}: ${finding.text || 'finding requires attention'}`, references: ref(finding.receipt) });
    }
  }
  const gate = d.gates.find((g) => !g.ok);
  const next_action = d.condition === 'PAUSED' ? `The PO, owner or delegated human must resume ${d.id} with hb task resume ${d.id} --channel "<channel>" --as <actor>; inspect hb task history --task ${d.id}.${chatResume(model, d.id)}${d.children.length ? ` Follow the status of children ${d.children.map((c) => c.id).join(', ')}.` : ''}`
    : d.children.length ? `Follow the status of children ${d.children.map((c) => c.id).join(', ')} with hb task status <id> --json.`
      : ended(d.stage) ? null : gate ? `For the ${gate.into} gate, inspect hb task status ${d.id} and hb task history --task ${d.id}; supply the missing evidence.${d.open.owed?.length ? ` For an accepted finding${repairBuild(d)}, run hb run hornbook-adjudicate --task ${d.id} --subject code --as <coordinator>.` : ''}` : null;
  const references = [...new Map(blockers.flatMap((b) => b.references).map((r) => [r.value, r])).values()];
  return { blockers, next_action, references };
}

// The READY tasks a coordinator may claim, in ordinal order, with the claim rules that need no actor.
function claimable(model) {
  const out = [];
  for (const t of byOrdinal(model)) {
    if (model.children.has(t.id)) continue;
    const d = model.derived(t.id);
    if (d.stage !== 'READY' || d.claim || d.condition === 'PAUSED' || d.startHold) continue;
    if (d.gates.find((g) => g.into === 'IMPLEMENTING')?.reasons.some((r) => r.startsWith('dependency'))) continue;
    out.push(t);
  }
  return out;
}

// What to claim, run in parallel and refine next (acceptance point #3).
function briefPlan(model) {
  const settings = parallelSettings(model.hb);
  const candidates = claimable(model);
  const holders = pathHolders(model);
  const parallel = [], picked = [];
  for (const t of candidates) {
    const paths = t.meta.paths ?? [];
    if ([...holders, ...picked].some((h) => pathOverlap(paths, h.paths ?? [], settings.exclusive).blocking.length)) continue;
    parallel.push(t.id);
    picked.push({ paths });
  }
  const refine = byOrdinal(model).filter((t) => { const d = model.derived(t.id); return d.stage === 'REFINING' && !d.groomHold; }).map((t) => t.id).slice(0, 5);
  return { claim: candidates.map((t) => t.id).slice(0, 5), parallel, refine };
}

// A paused task's READY approval counts for nothing until a person lifts the pause, so it is not asked for (DH-1773).
// An unclaimed, unpaused task at REFINING with no children whose last groom left split drafts at its version waits for
// hb task split, not for the READY approval hb task ready would refuse (DH-1274, DH-1909); runs.jsonl is read once.
// A task whose after-landing check still waits (`waits`, DH-2359) is not asked to be accepted yet.
function briefDecisions(model, ordered, waits = new Map()) {
  const runsFile = call && statePath(call.project, 'runs.jsonl'); // briefOf called in-process has no project and no runs
  let runs;
  const read = () => (runs ??= fs.readFileSync(runsFile, 'utf8'));
  // The lane's settings per word of taskSize and the release's checks: none declaration, read once and only when a REFINING task asks; briefOf
  // called in-process has no project, so it offers no fast lane.
  let checksNone;
  const limits = {};
  const laneOf = (t) => { const size = sizeWord(model.hb, t.meta); return (limits[size] ??= fastLaneSettings(model.hb, size)); };
  const declared = () => (checksNone ??= [checksNoneDeclaration()])[0];
  return ordered.flatMap((t) => {
    const d = model.derived(t.id);
    const split = d.stage === 'REFINING' && d.condition !== 'PAUSED' && !d.claim && !model.children.get(t.id)
      && lastGroomSplit(countedReceipts(model, t.id).valid, t.id, t.version, runsFile, read);
    const decisions = taskDecisions(model, t, d).filter((x) => !(x.kind === 'po-approval' && (d.condition === 'PAUSED' || split)) && !(x.kind === 'acceptance' && waits.has(t.id)));
    // DH-2401: the pump grooms no task at REFINING with an eligible, unanswered fast-lane offer; it waits on the coordinator.
    if (call && d.stage === 'REFINING' && fastLaneProposalOf(model, t, d, laneOf(t), laneOf(t).enabled && declared())?.eligible) {
      decisions.push({ task: t.id, kind: 'fast-lane', text: `inspect the fast-lane offer; ${LANE_QUESTION}; accept it with hb task fast-lane ${t.id} --attest observable --as <coordinator> or take the full route with hb task fast-lane ${t.id} --full --as <coordinator>` });
    }
    return split ? [...decisions, { task: t.id, kind: 'split', run: split.run, count: split.count,
      text: `split into its ${split.count} children with hb task split ${t.id} --run ${split.run} --as <coordinator>` }] : decisions;
  });
}

// The decisions a coordinator takes, by the outcome hb task report names them with.
const OFFERS = { 'fast-lane': 'Fast lane', split: 'Split' };

// Every receipt, in ledger order.
function receiptsInOrder(model) {
  return [...model.receipts.entries()].flatMap(([task, list]) => list.map((r) => ({ task, r })))
    .sort((a, b) => a.r.order - b.r.order || (a.r.file < b.r.file ? -1 : a.r.file > b.r.file ? 1 : 0));
}

// The fast lane's state, for hb brief and the start screen of whoever may select the lane.
function fastLaneLine(model) {
  if (checksNoneDeclaration()) return `fast lane: closed while the project has no check: ${ADD_CHECK}`;
  const f = fastLaneSettings(model.hb);
  return f.enabled ? `fast lane: enabled${f.auto ? '; auto selection on' : ''}` : `fast lane: off (${f.reason})`;
}
const taskSizeLine = (model) => `task size: ${taskSizeText(model.hb)}`;

// The full brief of the backlog: the JSON of acceptance point #1, its text and its short form. With `ended`, the store of
// finished tasks (lib/brief-ended.mjs, DH-2294), every helper reads the model through its view and the store is saved once.
export function briefOf(base, { ended } = {}) {
  const model = ended ? ended.view(base) : base;
  const ordered = byOrdinal(model);
  // Closed tasks are counted on their own, so no stage's count holds them.
  const stages = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  let closed = 0;
  const open = new Set(); // neither DONE nor CLOSED; paused tasks and parents with open children are in it
  for (const t of ordered) {
    const { stage } = model.derived(t.id);
    if (stage === CLOSED) closed += 1; else stages[stage] += 1;
    if (stage !== 'DONE' && stage !== CLOSED) open.add(t.id);
  }
  const claims = ordered.flatMap((t) => {
    const c = pathClaim(model, t.id);
    if (!c) return [];
    const lease = model.lease(t.id);
    return [{ task: t.id, actor: c.actor, branch: c.branch, paths: c.paths, since: c.at,
      lastActivity: lease?.lastActivity ?? null, expires: lease?.expires ?? null, expired: lease?.expired ?? false, legacy: c.legacy,
      paused: model.derived(t.id).condition === 'PAUSED' }];
  });
  // The ACCEPTANCE tasks whose after-landing check cannot be made yet (DH-2359): they wait, and are no decision.
  const waits = new Map(ordered.flatMap((t) => { const w = acceptanceWait(model, t.id); return w ? [[t.id, w]] : []; }));
  const waiting = [...waits].map(([task, w]) => ({ task, ...w }));
  const next = ordered.flatMap((t) => {
    const d = model.derived(t.id);
    return NEXT_STAGES.includes(d.stage) ? [{ id: t.id, stage: d.stage, action: nextAction(model, t, d, waits.get(t.id)), ...(d.route && { route: d.route }) }] : [];
  });
  // Tasks delivered outside the workflows (hb task direct), DONE ones included, counted on a line of their own.
  const direct = ordered.filter((t) => model.derived(t.id).route === 'direct').map((t) => t.id);
  const directOpen = direct.filter((id) => open.has(id));
  const plan = briefPlan(model);
  // The tasks under a start hold (DH-2146): the plan leaves them out, and each is named once here.
  const held = ordered.flatMap((t) => { const h = model.derived(t.id).startHold; return h ? [{ task: t.id, ...h }] : []; });
  // The paused and held tasks whose reason nobody checked for a week (DH-2978).
  const long = longWaits(model, ordered, (id) => resumeText(model, id));
  const mismatches = [...new Set([...plan.claim, ...plan.parallel])].flatMap((id) => branchMismatches(model, model.tasks.get(id)));
  // READY tasks the pump and hb deliver would start but cannot, as no coordinator or PO may also build them (DH-2153).
  const buildSplit = buildSplits(model, ordered.map((t) => t.id), { readyOnly: true });
  // Integration branches none of whose open tasks' coordinators or POs may land there, and those without a copy here (DH-2564).
  const { landingGap, landingUnknown } = landingGaps(model, openTasks(model));
  const landingLines = [...landingGap.map(gapText), ...landingUnknown.map(unknownText)];
  const stoppedCount = buildSplit.reduce((n, g) => n + g.tasks.length, 0);
  const decisions = briefDecisions(model, ordered, waits);
  const rows = receiptsInOrder(model);
  const delegations = rows.filter(({ r }) => r.type === 'delegation')
    .map(({ r }) => ({ role: r.role ?? null, delegate: r.delegate ?? null, scope: r.scope ?? null, actor: r.actor?.id ?? null, at: r.at ?? null }));
  // The printed forms name the delegations that can still matter and count the others; the JSON keeps every one (DH-2870).
  const delegationsShown = delegations.filter((d) => d.scope === '*' || open.has(d.scope));
  const delegationsLeft = delegations.length - delegationsShown.length;
  // Path entries more than three READY tasks name: they keep those tasks from being built together (DH-1405).
  const hotFiles = [...readyPathCounts(model)].filter(([, n]) => n > 3).map(([p, n]) => ({ path: p, tasks: n }))
    .sort((a, b) => b.tasks - a.tasks || (a.path < b.path ? -1 : 1));
  const runs = rows.filter(({ r }) => r.run !== undefined)
    .map(({ task, r }) => ({ run: r.run, task: r.task ?? task, type: r.type, verdict: r.verdict ?? null, head: r.head ?? null }));

  const admission = admissionSetting(model);
  const pumpConfirm = pumpConfirmSetting(model);
  const stagesShown = [...Object.entries(stages).filter(([, n]) => n > 0).map(([s, n]) => `${s} ${n}`), ...(closed ? [`${CLOSED} ${closed}`] : [])];
  const planCount = new Set([...plan.claim, ...plan.parallel, ...plan.refine]).size;
  const planText = `claim ${ids(plan.claim)}; parallel ${ids(plan.parallel)}; refine ${ids(plan.refine)}`;
  const shortLine = (part, entries, count = entries.length) => `${part}: ${count}${entries.length ? ` — ${entries.slice(0, 3).join('; ')}` : ''}`;
  const text = [
    'backlog', `  ledger ${String(model.commit).slice(0, 12)}`, `  admission: ${admission.value} (${admission.source})`, `  pumpConfirm: ${pumpConfirm.value} (${pumpConfirm.source}${pumpConfirm.problem ? `: ${pumpConfirm.problem}` : ''})`, `  ${fastLaneLine(model)}`, `  ${taskSizeLine(model)}`,
    'stages', ...(stagesShown.length ? stagesShown.map((s) => `  ${s}`) : ['  none']),
    ...(direct.length ? [`direct ${direct.length}, delivered outside the workflows; still open: ${ids(directOpen)}`] : []),
    'claims', ...(claims.length ? claims.map((c) => `  ${c.task} ${c.actor.id} since ${c.since}${c.expired ? ' EXPIRED' : ''} last ${c.lastActivity ?? '-'} ${c.branch ?? ''}`) : ['  none']),
    'next', ...(next.length ? next.map((n) => `  ${n.id} ${n.stage}${n.route ? ' (direct)' : ''} ${n.action}`)
      : [plan.refine.length ? '  see the plan below for tasks to refine' : '  none']),
    'plan', `  claim ${ids(plan.claim)}`, `  parallel ${ids(plan.parallel)}`, `  refine ${ids(plan.refine)}`,
    ...mismatches.map((m) => `  warning: ${mismatchText(m)}`),
    ...(buildSplit.length ? ['builds stopped', ...buildSplit.map((g) => `  ${splitText(g)}`)] : []),
    ...(landingLines.length ? ['landing gaps', ...landingLines.map((l) => `  ${l}`)] : []),
    ...(held.length ? ['held', ...held.map((h) => `  ${startHoldLine(h.task, h)}`)] : []),
    ...(long.length ? ['waiting a week or longer; check that the reason still holds before you repeat it to a person', ...long.flatMap(longWaitLines).map((l) => `  ${l}`)] : []),
    ...(hotFiles.length ? ['hot files', ...hotFiles.map((h) => `  ${shareLine(h)}`)] : []),
    'decisions', ...(decisions.length ? decisions.flatMap((d) => [`  ${d.task} ${d.kind}: ${d.text}`, ...(d.settle ? [`    settle: ${d.settle}`] : [])]) : ['  none']),
    ...(waiting.length ? ['waiting', ...waiting.map((w) => `  ${w.task} ${waitText(w)}`)] : []),
    'delegations', ...(delegations.length ? delegationsShown.map((d) => `  ${d.role} ${d.delegate} scope ${d.scope} by ${d.actor} at ${d.at}`) : ['  none']),
    ...(delegationsLeft ? [`  ${delegationsLeft} delegation${delegationsLeft === 1 ? '' : 's'} of tasks DONE, CLOSED or no longer in the backlog not listed: hb task history <id> shows one task's, the Setup page of hb ui shows all`] : []),
  ].join('\n');
  const short = [
    'backlog',
    shortLine('stages', stagesShown),
    ...(direct.length ? [shortLine('direct', directOpen, direct.length)] : []),
    shortLine('next', next.map((n) => `${n.id} ${n.action}`)),
    `plan: ${planCount}${planCount ? ` — ${planText}` : ''}`,
    ...mismatches.map((m) => `warning: ${mismatchText(m)}`),
    ...(buildSplit.length ? [shortLine('builds stopped', buildSplit.map(splitText), stoppedCount)] : []),
    ...(landingLines.length ? [shortLine('landing gaps', landingLines)] : []),
    ...(held.length ? [shortLine('held', held.map((h) => startHoldText(h.task, h)))] : []),
    ...(long.length ? [shortLine('waiting a week or longer', long.map((w) => `${w.task} ${ageText(w.days)}`))] : []),
    shortLine('decisions', decisions.map((d) => `${d.task} ${d.kind}`)),
    ...(waiting.length ? [shortLine('waiting', waiting.map((w) => `${w.task} until ${w.until}`))] : []),
    shortLine('claims', claims.map((c) => `${c.task} ${c.actor.id}${c.expired ? ' EXPIRED' : ''}`)),
    shortLine('delegations', delegationsShown.map((d) => `${d.delegate} ${d.scope}`)),
  ].join('\n');
  ended?.save();
  return { ledger: model.commit, now: model.now, settings: { admission, pumpConfirm, keepQuotes: keepQuotesSetting(model) }, stages, closed, claims, next, plan, ...(mismatches.length && { mismatches }), ...(held.length && { held }), ...(long.length && { longWaits: long }), decisions, waiting, delegations, runs, text, short,
    ...(direct.length && { direct }), ...(hotFiles.length && { hotFiles }), ...(buildSplit.length && { buildSplit }),
    ...(landingGap.length && { landingGap }), ...(landingUnknown.length && { landingUnknown }) };
}

// --- start: the one screen that starts work ---

// The project's name, active release and goals, from the files a project keeps; a missing part reads as null or empty.
function projectFacts() {
  const read = (rel) => { try { return fs.readFileSync(path.join(call.project, rel), 'utf8'); } catch { return null; } };
  let name = path.basename(call.project);
  try { name = JSON.parse(read(manifestName(call.project)) ?? '{}').name || name; } catch { /* an unreadable manifest names no project */ }
  const lines = (read('docs/goals.md') ?? '').split('\n').map((l) => l.replace(/\*\*|`/g, '').trim()).filter(Boolean);
  const sentence = (l) => l.split(/(?<=\.)\s/)[0].replace(/\.$/, '');
  const goal = lines.find((l) => !l.startsWith('#') && !/^\d+\.\s/.test(l));
  return { name, release: harness().release, goal: goal ? sentence(goal).replace(/^the goal:\s*/i, '') : null, goals: lines.filter((l) => /^\d+\.\s/.test(l)).map((l) => sentence(l.replace(/^\d+\.\s*/, ''))) };
}

// What no agent does, condensed from the shipped policy; the policy itself stays the rule.
const NEVER = [
  "write receipts, the project's state folder or the generated hb-* skills by hand, or commit to backlog/ with git (a task file under backlog/tasks/ is edited, then saved with hb task save <id>)",
  'work around a refusal: it names the missing step; supply it and run the command again',
  "review or recheck a change you built, or invent a reviewer, an approval or a person's words",
  "start paid heavy runs, raise limits, publish or send data to a new service without the owner's words",
  'stop, delete or rewrite what you did not start: processes, runs, worktrees, branches',
];

// The stages in the order a session acts on them: finishing work comes before starting more.
const START_ORDER = ['ACCEPTANCE', 'VERIFY', 'REVIEW', 'IMPLEMENTING', 'READY', 'REFINING', 'IDEA'];

// The start screen's data. It reads finished tasks from the store briefOf keeps, and saves it for either (DH-2627).
function startOf(loaded, actor, store) {
  const model = store.view(loaded);
  const open = openTasks(model).filter((t) => !model.children.has(t.id));
  store.save(); // openTasks read every task, so the store is complete
  const views = open.map((t) => stepView(model, t.id, actor));
  // The roles new tasks get (config.yml role_defaults) name the project's coordinator even before any task is open.
  let defaults = {};
  try { defaults = roleDefaults(model.files); } catch { /* an invalid setting names nobody */ }
  const namesIn = (list) => Object.fromEntries(['coordinator', 'po', 'owner', 'implementer'].map((role) => [role, [...new Set([...list.map((x) => x[role]), defaults[role]].filter(Boolean))]]));
  // The screen names the holders in force; what else the answer says still reads the tasks' own fields (DH-2647).
  const named = namesIn(views), fields = namesIn(open.map((t) => t.meta));
  const noneNamed = Object.values(fields).every((names) => !names.length);
  // The owner is a person, often named after the first setup; until then the coordinator default asks for the name.
  const base = { project: projectFacts(), ledger: model.commit, actor: actor?.id ?? null, named, noneNamed, never: NEVER,
    keepsQuotes: keepQuotesSetting(model).value !== false, ownerNamed: fields.owner.length > 0, coordinatorDefault: defaults.coordinator ?? null, openTasks: open.length };
  if (!actor) return { ...base, roles: null, next: null, also: [], required: ['hb-guide'], missingSkills: [], load: ['hb-delivery (the stages and gates)'] };
  // The way to a first task depends on it; stepView reads it for every other task.
  if (!open.length) { try { base.admission = admissionSetting(model).value; } catch { /* a damaged setting is named by hb task status */ } }
  const settings = parallelSettings(model.hb);
  const holders = pathHolders(model);
  const rank = new Map(proposalOrder(model).map((p, i) => [p.task.id, i]));
  // A READY task is yours only when a claim would pass now; another claim's paths can hold it. A held one asks for no claim.
  // So is released work that waits only for the confirmation of a kept defect (DH-3087) or for the repair of accepted
  // findings (DH-3115), which hb task next offers too.
  const released = (v) => v.takeOver || (v.repair && !v.claimant);
  const claimable = (v) => {
    if (v.stage !== 'READY' && !released(v)) return true;
    try { claimChecks(model, model.tasks.get(v.id), actor, holders, settings.exclusive); return true; } catch (e) { if (e.refusal) return false; throw e; }
  };
  // A paused task is not open, but the person who may lift its pause is offered that first (DH-1021). A finished one is
  // nobody's next step, and its stored state lacks what stepView reads.
  const paused = byOrdinal(model).filter((t) => { const d = model.derived(t.id); return !model.children.has(t.id) && d.condition === 'PAUSED' && !ended(d.stage); })
    .map((t) => stepView(model, t.id, actor)).map((v) => ({ v, step: nextStep(v) })).filter(({ step }) => step.mine);
  const mine = [...paused, ...views.map((v) => ({ v, step: nextStep(v) })).filter(({ v, step }) => step.mine && (step.held || claimable(v)))]
    .sort((a, b) => START_ORDER.indexOf(a.v.stage) - START_ORDER.indexOf(b.v.stage) || (rank.get(a.v.id) ?? 1e9) - (rank.get(b.v.id) ?? 1e9));
  // A role by the task's own field; one held by a delegation is listed with the person who made it.
  const count = (role) => views.filter((v) => v.roles.has(role) && !v.via.has(role)).length;
  const roles = {
    coordinator: count('coordinator'), po: count('po'), owner: count('owner'), claims: views.filter((v) => v.roles.has('claimant')).map((v) => v.id),
    build: views.filter((v) => v.stage === 'READY' && v.roles.has('implementer') && claimable(v)).length,
    // Released work it may take over: the confirmation of a kept defect (DH-3087) or a due repair (DH-3115).
    takeOver: views.filter((v) => released(v) && claimable(v)).length,
    // The building role a handover gave, also while none of its tasks can be claimed (DH-2767).
    handedBuild: views.filter((v) => v.builderByHandover).length,
    // Only delegations that count on an open task: made by the role's human holder (delegated()).
    delegations: [...new Set(views.flatMap((v) => [...v.via]))],
    delegators: Object.fromEntries(['po', 'owner', 'coordinator'].map((role) => [role, [...new Set(views.filter((v) => v.via.has(role) && !(role === 'coordinator' && v.appointmentOwner)).map((v) => v[role]))]]).filter(([, names]) => names.length)),
    appointmentOwners: [...new Set(views.map((v) => v.appointmentOwner).filter(Boolean))],
    defaults: ['coordinator', 'po', 'owner'].filter((role) => defaults[role] === actor.id),
  };
  const appointmentView = actor.kind === 'agent' && views.find((v) => v.via.has('owner') && !v.roles.has('coordinator'));
  const wideOwner = appointmentView && (model.receipts.get('*') ?? []).some((r) => r.type === 'delegation' && r.role === 'owner' && r.scope === '*' && r.delegate === actor.id && r.actor?.kind === 'human' && r.actor.id === appointmentView.owner);
  const appointmentScope = appointmentView ? (wideOwner ? '*' : appointmentView.id) : null;
  // A held task is named only when nothing else waits on the actor (DH-2740).
  const free = mine.filter(({ step }) => !step.held);
  const [first, ...others] = free.length ? free : mine.slice(0, 1);
  const also = others.filter(({ v }) => !first.v.peers.includes(v.id)).map(({ v }) => ({ task: v.id, stage: v.stage }));
  // hb-guide first for everyone, then the required skill of every role the actor holds.
  const holds = (role) => roles[role] > 0 || roles.delegations.includes(role) || roles.defaults.includes(role);
  const builds = roles.claims.length > 0 || roles.build > 0 || roles.takeOver > 0 || roles.handedBuild > 0 || (!!defaults.implementer && matchesResponsibility(actor, defaults.implementer));
  // DH-2394: an agent no role field, default, handover, claim, delegation or appointment names by its own id (a pool:
  // value alone does not) has no settled role, though a pool may let it claim; it is not handed the builder's skill as its own.
  const unsettled = actor.kind === 'agent' && !noneNamed && !roles.claims.length && !roles.delegations.length && !roles.appointmentOwners.length
    && ![...Object.values(fields), ...Object.values(named)].flat().some((field) => String(field).split(',').map((s) => s.trim()).includes(actor.id));
  // An agent that holds none of the three roles reads how to take them over once a person says so (DH-2565). The person is
  // the project's human owner, else the one person the open tasks name as owner.
  const people = fields.owner.filter((id) => /^human:/.test(id));
  const takeover = actor.kind === 'agent' && !noneNamed && !['coordinator', 'po', 'owner'].some(holds) && {
    person: projectOwner(model) ?? (people.length === 1 ? people[0] : 'human:<name>'), form: keepQuotesSetting(model).value === false ? 'summary' : 'words',
    tasks: model.tasks.size > 0, landing: landingLists(model, open), ...(defaults.coordinator && !/^(human|pool):|,/.test(defaults.coordinator) && { recorder: defaults.coordinator }) };
  // Only the skills this project's active release installed are named; a role skill it lacks is said to be missing.
  const wanted = Object.entries(ROLE_SKILLS).filter(([role]) => (role === 'implementer' ? builds && !unsettled : holds(role))).map(([, skill]) => skill);
  const required = ['hb-guide', ...wanted.filter(installedSkill)];
  const missingSkills = wanted.filter((skill) => !installedSkill(skill));
  const load = ['hb-delivery (the stages and gates)', ...(holds('coordinator') ? ['hb-batch (several tasks at once)'] : []),
    ...(builds ? ['hb-testing (tests)'] : []), 'hb-review (when you review a change you did not build)'];
  return { ...base, appointmentScope, ...(unsettled && { unsettled: { coordinator: named.coordinator, po: named.po, owner: named.owner } }), ...(takeover && { takeover }), roles: { ...roles, implementer: builds }, ...((holds('coordinator') || holds('po')) && { fastLane: fastLaneLine(model), taskSize: taskSizeLine(model) }), next: first ? { task: first.v.id, stage: first.v.stage, lines: first.step.lines } : null, also, required, missingSkills, load };
}

// Whether the project's active release installed a skill, on either surface: the CLI may know skills the project's
// release does not have yet, and names only what the project has.
const installedSkill = (name) => [`.claude/skills/hb-delivery/skills/${name}`, `.agents/skills/${name}`, `.claude/skills/${name}`]
  .some((dir) => fs.existsSync(path.join(call.project, dir, 'SKILL.md')));

// The skill every holder of a role loads; a reviewer, which the ledger does not name, loads hb-review.
const ROLE_SKILLS = { coordinator: 'hb-coordinator', po: 'hb-po', owner: 'hb-owner', implementer: 'hb-implementer' };

// The role table, the default and the naming and recording rules: one text (lib/next-step.mjs), the same everywhere.
const ROLE_TABLE = [
  'roles:',
  ...ROLES.map(([role, decides, holder]) => `  ${role}: ${decides}; ${holder}`),
  `  ${DEFAULT}`,
  `  ${COMBINE}`,
  `  ${APART}`,
  `  ${NAMES}`,
];

// Where a project adapts the harness to itself; shipped workflows and components stay as they are.
const ADAPT = [
  'adapt the project: the checks are `checks` in the manifest, the model set is `modelSet` there (or a workflow-models.yaml beside it); after such an edit run hb build --bump patch, then hb apply (before the first activation, hb apply alone)',
  '  builds at once: the owner (a person, or the agent that is the owner) runs hb task set parallel.max <n> --channel "<why>" --as <owner>; shipped workflows and components are not edited: add your own with hb component add <id> workflows --local <dir>',
];

const ROLE_NAME = { po: 'product owner', owner: 'owner', coordinator: 'coordinator' };

const whoText = (r) => [
  r.coordinator && `coordinator of ${r.coordinator} open task(s)`, r.po && `PO of ${r.po}`, r.owner && `owner of ${r.owner}`,
  ...(r.appointmentOwners?.length ? [`coordinator by owner-backed appointment of ${r.appointmentOwners.join(', ')}`] : []),
  ...Object.entries(r.delegators ?? {}).map(([role, names]) => `${ROLE_NAME[role]} by delegation of ${names.join(', ')}`),
  r.defaults?.length && `the default ${r.defaults.join(', ')} of new tasks`,
  r.claims.length && `holds the claim on ${r.claims.join(', ')}`,
  r.handedBuild && `implementer by handover of ${r.handedBuild} open task(s)`,
  r.build && `may claim ${r.build} READY task(s)`,
  r.takeOver && `may take over ${r.takeOver} released task(s)`,
].filter(Boolean).join('; ') || 'no open task names you and you hold no claim';

// An agent with no settled role (DH-2394): the unsettled lines, then the command for each answer the person may give.
function unsettledText(s) {
  const [first, ...rest] = unsettledLines(s.actor, s.unsettled);
  const agents = [...new Set(Object.values(s.unsettled).flat())].filter((id) => !/^(human|pool):|,/.test(id));
  return [`you: ${first}`, ...rest.map((l) => `  ${l}`), 'the command for each answer:',
    ...(agents.length ? [`  you act as a holder named above: hb start --as ${agents.join(' or hb start --as ')}`] : []),
    ...(s.takeover ? takeoverLines(s.actor, s.takeover).map((l) => `  ${l}`) : []),
    `  implementer: ${s.next ? 'the next lines below claim and build' : 'no READY task waits that you may claim now'}`,
    '  reviewer: load hb-review and review only a change you did not build'];
}

// Before any command, since some forms below ask for words (DH-2871).
const SUMMARISE = "this project keeps no quotations: write a person's decision down as a summary in your own words, with who decided, when and where, in free text such as --channel or a note and wherever hb takes a summary";

// Only the interactive hb front end requests this view. The ledger, JSON and agent instructions stay the same.
function personText(s) {
  const lines = [`hb start: ${s.project.name}, release ${s.project.release}`];
  if (s.unsettled) lines.push(...unsettledText(s));
  else lines.push(`you: ${s.actor}: ${whoText(s.roles)}`);
  if (s.next) lines.push(`next, for ${s.next.task} at ${s.next.stage}:`, ...s.next.lines.map((l) => `  ${l}`));
  else if (s.noneNamed) lines.push('next: agree with your agent who will coordinate the project. See hb guide getting-started.');
  else if (!s.openTasks && (s.roles.coordinator || s.roles.defaults.includes('coordinator'))) lines.push(...firstTask(s.actor, s.admission));
  else if (s.openTasks && s.roles.owner && !s.unsettled) lines.push('next: nothing waits on you now. See hb report or open hb ui.');
  else if (!s.unsettled) lines.push('next: review the project with hb report or open hb ui.');
  if (s.also.length) lines.push(`also yours: ${s.also.map((a) => `${a.task} ${a.stage}`).join(', ')}`);
  if (!s.ownerNamed && !s.noneNamed) lines.push('The project still needs an owner. Agree on one with the coordinator.');
  if (s.project.goal) lines.push(`goal: ${s.project.goal}`);
  if (s.project.goals.length) lines.push(`goals: ${s.project.goals.join('; ')}`);
  if (!s.keepsQuotes) lines.push(SUMMARISE);
  if (s.missingSkills.length) lines.push(`Missing skills: ${s.missingSkills.join(', ')}. Ask the coordinator about hb upgrade --bump patch.`);
  return lines.join('\n');
}

function startText(s) {
  const lines = [`hb start: ${s.project.name}, release ${s.project.release}`,
    ...(s.project.goals.length && !s.project.goal ? [] : [`goal: ${s.project.goal ?? 'none written yet; the coordinator writes it at the head of docs/goals.md'}`]),
    ...(s.project.goals.length ? [`goals: ${s.project.goals.join('; ')}`] : []), ...(s.keepsQuotes ? [] : [SUMMARISE])];
  const roleless = !s.actor || s.required.length + s.missingSkills.length === 1;
  const me = s.actor ?? '<host>:<name>';
  // No role at all (a ledger made without hb apply --as): the default, recorded by the agent that sets the harness up.
  if (s.noneNamed) {
    lines.push(...ROLE_TABLE, `nobody holds a role yet. ${DEFAULT} The agent that sets the harness up records it for itself, under its own name:`,
      `  hb task role-default coordinator=${me} po=${me} implementer=pool:agents --as ${me}`, ...ownerLines(me, s.keepsQuotes ? 'words' : 'summary').map((l) => `  ${l}`), `  ${RECORDING}`, ...ADAPT);
  } else if (!s.ownerNamed) {
    // The owner is a person, still to be named: the coordinator asks the one question and records the answer.
    lines.push(...(s.actor && s.actor === s.coordinatorDefault ? ownerLines(s.actor, s.keepsQuotes ? 'words' : 'summary')
      : [`the owner is still to be named: the coordinator${s.coordinatorDefault ? ` (${s.coordinatorDefault})` : ''} asks the person "${OWNER_QUESTION}" and records the answer`]));
  }
  if (!s.actor) {
    lines.push('you: not named yet. Every command that writes names you with --as <host>:<name>.', `  ${NAMES}`, 'the backlog names:',
      ...Object.entries(s.named).map(([role, names]) => `  ${role}: ${names.join(', ') || 'none'}`),
      ...(s.noneNamed ? [] : ['  ask the person you work for which of these you are; never pick your own name or role']),
      'next:', '  hb start --as <host>:<name>');
  } else {
    if (s.unsettled) lines.push(...unsettledText(s));
    else lines.push(`you: ${s.actor}: ${whoText(s.roles)}`);
    // No role here while others hold roles: what to ask, and the commands that give this actor a role.
    if (roleless && !s.noneNamed && !s.unsettled) {
      lines.push(...ROLE_TABLE, '  ask the person you work for whether you are to coordinate, build or both', `  ${RECORDING}`, ...(s.takeover ? [] : ['  the person, for the roles new tasks get:',
        `    hb task role-default <role>=${s.actor} --channel "${s.keepsQuotes ? '<their words and where>' : CHANNEL_SUMMARY}" --as human:<name>`,
        '  or the person who holds a role, for one task or all (*):',
        `    hb task delegate <id|*> --role po|owner|coordinator --delegate ${s.actor} --channel "${s.keepsQuotes ? '<their words and where>' : CHANNEL_SUMMARY}" --as <holder>`]));
    }
    if (s.appointmentScope) lines.push(`if the owner has explicitly appointed you to coordinate existing tasks, record it: hb task appoint-coordinator ${s.appointmentScope === '*' ? "'*'" : s.appointmentScope} --delegate ${s.actor} --channel "<appointment and where>" --as ${s.actor} (limited to your human-issued owner delegation)`);
    // The coordinator of a project with no task yet: how the first one is made.
    if (!s.openTasks && (s.roles.coordinator || s.roles.defaults.includes('coordinator'))) lines.push(...firstTask(s.actor, s.admission));
    if (s.roles.po || s.roles.delegations.includes('po') || s.roles.defaults.includes('po')) {
      lines.push('your decisions as product owner: approve READY (hb task ready), decline a version (ready --decline), change scope (hb task scope-change), delegate (hb task delegate), close what the project will not do (hb task close) and bring it back (hb task reopen)');
    }
    if (s.fastLane) lines.push(s.fastLane, s.taskSize);
    if (s.next) lines.push(`next, for ${s.next.task} at ${s.next.stage}:`, ...s.next.lines.map((l) => `  ${l}`));
    else if (!roleless && s.openTasks) lines.push('next: nothing waits on you now', `  hb brief shows every task and run; hb task new "<title>" --as ${s.actor} adds work`);
    if (s.also.length) lines.push(`also yours: ${s.also.slice(0, 8).map((a) => `${a.task} ${a.stage}`).join(', ')}${s.also.length > 8 ? `, and ${s.also.length - 8} more` : ''}`);
    if (s.takeover && !s.unsettled) lines.push(...takeoverLines(s.actor, s.takeover));
  }
  const roleSkills = Object.values(ROLE_SKILLS).filter(installedSkill);
  lines.push('never:', ...s.never.map((l) => `  - ${l}`),
    s.unsettled ? "load: hb-guide first; once the person names your role, load that role's skill (hb-review to review a change you did not build)"
      : roleless ? `load: hb-guide first${roleSkills.length ? `; once the person names your role, that role's skill: ${roleSkills.join(', ')}` : ''} (hb-review to review a change you did not build)`
      : `load (required for your role): ${s.required.join(', ')}; also ${s.load.join('; ')}`,
    ...(s.missingSkills.length ? [`this project's release ${s.project.release} does not have ${s.missingSkills.join(', ')} yet: the coordinator${s.named.coordinator.length ? ` (${s.named.coordinator.join(', ')})` : ''} gets ${s.missingSkills.length > 1 ? 'them' : 'it'} with hb upgrade --bump patch; then run hb start --as ${s.actor} again`] : []),
    'more: hb brief (runs, releases, every task); hb task status <id> (what a task still needs); hb help <command>');
  return lines.join('\n');
}

// What a history row says of a person's decision: their words under `said`, or the recorder's account under `summary`.
function summaryOf(r) {
  if (r.type === 'handover') return r.authorization && authorizationForm(r.authorization) === 'summary' && { summary: { owner: r.authorization.owner, text: r.authorization.summary, source: r.authorization.source } };
  if (r.said?.summary === undefined) return r.said && { said: r.said };
  return { summary: { person: r.said.person, text: r.said.summary, source: r.said.source } };
}

export default {

  // Read only: the current state of the backlog and the next step of every task, for a new session.
  brief(opts) {
    const result = briefOf(load(opts), { ended: endedStore(cache(), { readOnly: !!opts.readOnly }) });
    if (opts.json) print(opts, result, result.text);
    else out('stdout', `${opts.short ? result.short : result.text}\n`);
  },

  // Read only: one screen that starts work: the project and its goal, the caller's roles, the one next command and
  // what never to do. The command comes from the same table every write prints its next step from.
  start(opts) {
    const actor = opts.as || call.env.HB_ACTOR ? makeActor(opts, call.env) : null;
    const data = startOf(load(opts), actor, endedStore(cache(), { readOnly: !!opts.readOnly }));
    print(opts, data, () => data.actor?.startsWith('human:') && call.env.HB_START_PERSON === data.actor ? personText(data) : startText(data));
  },

  // Read only: the next step of each named task for the actor who asks, worded as every write prints it.
  'next-step'(opts) {
    if (!opts._.length) throw new Error('usage: next-step <id>... [--as <host>:<name>]');
    const actor = opts.as || call.env.HB_ACTOR ? makeActor(opts, call.env) : null;
    const model = load(opts);
    const views = opts._.map((id) => stepView(model, id, actor));
    const steps = views.map((view) => ({ id: view.id, ...nextStep(view) }));
    print(opts, { ledger: model.commit, steps }, () => steps.flatMap((s, i) => stepText(views[i], s.lines)).join('\n'));
  },

  list(opts) {
    const store = endedStore(cache(), { readOnly: !!opts.readOnly });
    const model = store.view(load(opts));
    const ownGoalFit = (m, id) => m.derived(id).ownGoalFit;
    const row = (t, depth) => {
      const d = model.derived(t.id);
      // Read from the model: a stored task holds neither its parent nor its children.
      const children = (model.children.get(t.id) ?? []).map((id) => ({ id, stage: model.derived(id).stage }));
      return { id: t.id, title: t.meta.title, stage: d.stage, condition: d.condition, priority: priorityOf(t), regrill: d.regrill ?? null, declined: d.declined ?? null, sentBack: d.sentBack ?? null, ordinal: t.meta.ordinal ?? null, claimant: d.claim?.actor.id ?? null, coordinator: d.roles?.coordinator?.holder || null,
        labels: [].concat(t.meta.labels ?? []), parent: model.parents.get(t.id) ?? null, parent_task_id: String(t.meta.parent_task_id ?? '').trim() || null, dependencies: [].concat(t.meta.dependencies ?? []), references: [].concat(t.meta.references ?? []), children: children.map((c) => c.id), goalFit: hasGoalFit(model, t.id, ownGoalFit), ...(d.stage === 'IDEA' && { notes: (t.sections.notes.match(/^- \d{4}-\d{2}-\d{2}\b/gm) ?? []).length }), ...(d.historyFetch && { historyFetch: d.historyFetch }), groomHold: d.groomHold ?? null, startHold: d.startHold ?? null, ...(d.stage === 'VERIFY' && { reviewedHead: d.reviewedHead ?? null, landYes: d.landYes ?? null, landYesTakenBack: d.landYesTakenBack ?? null }), stageSince: d.stageSince ?? null, paused: d.paused ?? null, depth, done: children.filter((c) => c.stage === 'DONE').length, ...(d.route && { route: d.route }) };
    };
    // Without --status: top-level tasks by ordinal, each parent followed by its children. With it: leaf tasks only, flat.
    const tree = (t, depth) => [row(t, depth), ...(model.children.get(t.id) ?? []).flatMap((c) => tree(model.tasks.get(c), depth + 1))];
    // Closed tasks leave the list: --closed lists only them, --all lists every task, and --status CLOSED names them too.
    // --status takes one stage or several with commas, in any case; a name that is no stage is refused, not listed as none.
    const stages = opts.status === undefined ? null : new Set(String(opts.status).split(',').map((s) => s.trim().toUpperCase()));
    const unknown = [...(stages ?? [])].filter((s) => ![...STATUSES, CLOSED].includes(s));
    if (unknown.length) throw new Error(`--status ${unknown.join(',')} is not a stage; use one or more of ${[...STATUSES, CLOSED].join(', ')}, separated by commas`);
    const shown = (r) => (opts.all || stages?.has(CLOSED) ? true : opts.closed ? r.stage === CLOSED : r.stage !== CLOSED);
    const rows = (stages ? byOrdinal(model).map((t) => row(t, 0)).filter((r) => !r.children.length && stages.has(r.stage))
      : byOrdinal(model).filter((t) => !model.parents.has(t.id)).flatMap((t) => tree(t, 0))).filter(shown);
    const line = (r) => `${'  '.repeat(r.depth)}${r.id.padEnd(8)} ${r.stage.padEnd(12)} ${r.claimant ?? ''} ${r.title}${r.children.length ? ` (parent, ${r.done}/${r.children.length} children DONE)` : ''}${r.route === 'direct' ? ' (direct)' : ''}`;
    const mismatches = byOrdinal(model).filter((t) => { const d = model.derived(t.id); return !ended(d.stage) && d.condition !== 'SUPERSEDED'; }).flatMap((t) => branchMismatches(model, t));
    // Every task was read by now: a save after only some would drop the others.
    store.save();
    print(opts, { ledger: model.commit, settings: { integration: model.hb.integration ?? null, legacyIntegration: model.hb.legacyIntegration ?? null, legacyRetiredHead: model.hb.legacyRetiredHead ?? null }, mismatches, tasks: rows.map(({ depth, done, ...r }) => r) }, () => rows.map(line).join('\n') || 'no tasks');
  },

  // The estimate of each finished task and what its last verified range delivered, with its rounds, from the last fetched
  // ledger, without a fetch. The stage, range and rounds of a finished task come from the store lib/brief-ended.mjs keeps
  // while nothing they depend on changed (DH-2886); the card's size and finding are worked out on each call. With --counts
  // <file> the delivered counts of each range are kept in that file, so a later call diffs only new ranges (DH-1791): the
  // diff of two fixed commits never changes; that call also refreshes hb's cache folder, the store included. Without
  // --counts the cache is read and nothing is written. The printed result is the same either way.
  sizes(opts) {
    const store = endedStore(cache({ readOnly: !opts.counts }));
    const model = store.view(load({ ...opts, noFetch: true }));
    runBudget(model.hb);
    const counts = opts.counts ? readCounts(opts.counts) : null;
    let learned = false;
    const deliveredOf = (base, head) => {
      if (!counts) return delivered(call.project, base, head);
      const key = `${base}..${head}`;
      const kept = keptCounts(counts[key]);
      if (kept) return kept;
      const diff = delivered(call.project, base, head);
      if (diff) { counts[key] = diff; learned = true; }
      return diff;
    };
    const tasks = [...model.tasks.keys()].filter((id) => model.derived(id).stage === 'DONE').sort(idOrder).map((id) => {
      const { chars, criteria, steps, paths, class: cls } = sizeOf(model.tasks.get(id), model.hb);
      const finding = taskCheckFinding(model.tasks.get(id), model.hb);
      const { range, groomRounds, reviewRounds } = model.derived(id).delivery;
      const diff = range ? deliveredOf(range.base, range.head) : null;
      return { id, chars, class: cls, criteria, checks: finding.checks, finding: finding.message, steps, paths, files: diff?.files ?? null, lines: diff?.lines ?? { code: null, tests: null, docs: null },
        groomRounds, reviewRounds };
    });
    if (learned) writeCounts(opts.counts, counts);
    store.save();
    print(opts, { ledger: model.commit, tasks }, () => tasks.map(sizeLine).join('\n') || 'no finished tasks');
  },

  // Read only: the ledger's half of `hb report`, from the last fetched ledger in one load. It writes nothing.
  report(opts) {
    // The front end can reuse brief's validated view. Never save a cache or fetch for a report.
    const summary = call.env.HB_REPORT_VIEW === '1' && call.env.HB_TASK_CACHE === 'read';
    const model = summary ? endedStore(cache({ readOnly: true }), { readOnly: true }).view(load({ ...opts, noFetch: true, readOnly: true })) : loadLocal(opts);
    const refining = [];
    const now = opts.now ?? new Date().toISOString();
    const since = opts.since ?? new Date(Date.parse(now) - 86400000).toISOString();
    const sinceMs = Date.parse(since);
    const settings = parallelSettings(model.hb);
    const holders = pathHolders(model);
    const needsYou = [], waiting = [], finished = [], done = [], claims = [], next = [];
    // DH-2980: the offers that wait on the coordinator, as hb brief lists them; only a task at REFINING has one.
    const offers = Map.groupBy(briefDecisions(model, byOrdinal(model).filter((t) => model.derived(t.id).stage === 'REFINING')).filter((x) => OFFERS[x.kind]), (x) => x.task);
    const material = (text) => text.replace(/^material:\s*/i, '').replace(/^owner:\s*/i, '').replace(/\r?\n/g, ' ').trim();
    // AC #3: one item per reason, tasks in ordinal order and Decision before PO approval before Acceptance.
    // DH-1317: ended tasks hold no item; each item names the role holder it waits on, whether that is a person (an
    // empty holder too: someone must be named) and the newest receipt time as the wait's start.
    for (const t of byOrdinal(model)) {
      const d = model.derived(t.id);
      if (ended(d.stage)) {
        finished.push(t.id);
        continue;
      }
      const roles = effectiveRoles(model, t);
      const since = (model.receipts.get(t.id) ?? []).map((r) => r.at).filter((at) => Number.isFinite(Date.parse(at)))
        .reduce((a, b) => (a && Date.parse(a) >= Date.parse(b) ? a : b), null);
      const item = (outcome, result, waitsOn, more) => needsYou.push({ id: t.id, outcome, result, waitsOn, person: !waitsOn || waitsOn.split(',').some((id) => id.trim().startsWith('human:')), since, ...more });
      for (const q of openQuestions(t).filter((x) => x.material)) item('Decision', `${material(q.text)} — ${settleLine(t.id)}`, roles.owner.holder);
      if (d.stage === 'REFINING') {
        const ready = d.gates.find((g) => g.into === 'READY');
        if (summary) refining.push({ id: t.id, coordinator: roles.coordinator.holder });
        if (ready?.reasons.length === 1 && ready.reasons[0] === 'no PO approval for the current version') item('PO approval', t.meta.title, roles.po.holder);
      }
      // DH-2984: nobody can do anything before a timed check after the landing is due, so its task asks nobody until then.
      if (d.stage === 'ACCEPTANCE') {
        const check = acceptanceCheck(model, t.id);
        if (check?.until) waiting.push({ id: t.id, outcome: 'Acceptance', result: t.meta.title, line: check.line, until: check.until, since });
        else item('Acceptance', t.meta.title, roles.owner.holder, check && { check });
      }
      for (const o of offers.get(t.id) ?? []) needsYou.push({ id: t.id, outcome: OFFERS[o.kind], result: o.text, waitsOn: roles.coordinator.holder, person: false, since });
    }
    // AC #4: the latest owner acceptance in the window, with the count from the verify receipt it binds.
    for (const t of byOrdinal(model)) {
      if (model.derived(t.id).stage !== 'DONE') continue;
      const list = model.receipts.get(t.id) ?? [];
      const acceptance = list.filter((r) => r.type === 'owner-decision').at(-1);
      if (acceptance?.outcome !== 'accept' || !(Date.parse(acceptance.at) >= sinceMs)) continue;
      const verify = list.find((r) => r.type === 'verify' && r.file === acceptance.verify);
      const m = (verify?.checks ?? []).map((c) => String(c?.source ?? '').match(/(\d+)\s+tests?,\s*(\d+)\s+pass/i)).find(Boolean);
      done.push({
        id: t.id, outcome: 'accepted',
        result: m ? `${t.meta.title} · ${m[2]}/${m[1]} tests` : t.meta.title,
        at: acceptance.at, order: acceptance.order,
      });
    }
    done.sort((a, b) => ((Date.parse(b.at) || 0) - (Date.parse(a.at) || 0)) || (b.order - a.order));
    for (const t of byOrdinal(model)) {
      const d = model.derived(t.id);
      if (d.claim && d.condition !== 'PAUSED' && ['IMPLEMENTING', 'REVIEW'].includes(d.stage)) claims.push({ id: t.id, title: t.meta.title, actor: d.claim.actor.id, at: d.claim.at, seen: model.lease(t.id)?.lastActivity });
    }
    // AC #6: every READY task that is not paused, not waiting on a dependency and does not block an active claim or an earlier pick.
    const picked = [];
    for (const t of byOrdinal(model)) {
      const d = model.derived(t.id);
      if (d.stage !== 'READY' || d.condition === 'PAUSED') continue;
      const implementing = d.gates.find((g) => g.into === 'IMPLEMENTING');
      if ((implementing?.reasons ?? []).some((r) => r.startsWith('dependency '))) continue;
      const paths = t.meta.paths ?? [];
      if (holders.some((h) => pathOverlap(paths, h.paths, settings.exclusive).blocking.length)) continue;
      if (picked.some((p) => pathOverlap(paths, model.tasks.get(p).meta.paths ?? [], settings.exclusive).blocking.length)) continue;
      picked.push(t.id);
      next.push({ id: t.id, outcome: t.meta.title, result: `ordinal ${t.meta.ordinal ?? null}` });
    }
    // AC #7: the newest verify receipt in the window that names a test count or holds a completed check (an integer exitCode).
    // With no count named, pass and total are null and `checks` lists the completed checks (DH-966).
    let tests = null;
    for (const [id, list] of model.receipts) for (const r of list) {
      if (r.type !== 'verify' || !(Date.parse(r.at) >= sinceMs)) continue;
      const checks = Array.isArray(r.checks) ? r.checks : [];
      const m = checks.map((c) => String(c?.source ?? '').match(/(\d+)\s+tests?,\s*(\d+)\s+pass/i)).find(Boolean);
      const completed = checks.filter((c) => Number.isInteger(c?.exitCode)).map((c) => ({ name: String(c.name ?? 'check'), exitCode: c.exitCode }));
      if (!m && !completed.length) continue;
      if (!tests || (Date.parse(r.at) > Date.parse(tests.at)) || (Date.parse(r.at) === Date.parse(tests.at) && r.order > tests.order)) {
        tests = { at: r.at, order: r.order, task: id, pass: m ? Number(m[2]) : null, total: m ? Number(m[1]) : null, release: r.harness?.release ?? null, ...(!m && { checks: completed }) };
      }
    }
    if (tests) delete tests.order;
    const data = { ledger: model.commit, now, since, needsYou, waiting, finished, done, claims, next, tests };
    if (summary) data.refining = refining;
    const testsText = (t) => (t.pass === null ? `count not recorded (${t.checks.map((c) => `${c.name} exit ${c.exitCode}`).join(', ')})` : `${t.pass}/${t.total}`);
    const check = (i) => (i.check || i.until ? ` (${checkText(i.check ?? i)})` : '');
    const line = (kind, items) => items.map((i) => `${kind} ${i.id} ${i.outcome}: ${i.result}${check(i)}`);
    print(opts, data, () => [
      ...line('needs', needsYou), ...line('waiting', waiting), ...line('done', done),
      ...claims.map((c) => `claim ${c.id} ${c.actor}: ${c.at}`), ...line('next', next),
      ...(tests ? [`tests ${tests.task}: ${testsText(tests)} ${tests.release ?? ''}`.trimEnd()] : []),
      `ledger ${model.commit}`, `now ${now}`, `since ${since}`,
    ].join('\n'));
  },

  show(opts) {
    const model = load(opts);
    const t = task(model, opts._[0]);
    const d = model.derived(t.id);
    const size = sizeOf(t, model.hb);
    const roles = effectiveRoles(model, t);
    // The counted landings of the verify its owner accepted (hb task landed), oldest first; `accepted` is that verify's ledger path.
    const accepted = decisionOf(model, t.id)?.verify;
    const landings = countedReceipts(model, t.id).valid.filter((r) => r.type === 'landing' && r.verify === accepted)
      .map((r) => ({ branch: r.branch, commit: r.landed, pr: r.pr ?? null, actor: r.actor.id, at: r.at, receipt: r.file, ...(r.test !== undefined && { test: r.test }), ...(r.compared !== undefined && { compared: r.compared }) }));
    // `related` appears only on request (DH-928): without the flag the output is what it was.
    const related = opts.related ? relatedTasks(model, t) : null;
    const relatedLines = (related ?? []).map((r) => `related ${r.id} ${r.stage}${r.claim ? ` (claimed by ${r.claim})` : ''}: ${r.title} [${r.why.join(', ')}${r.overlap ? `: ${r.overlap} ${r.paths.join(', ')}` : ''}]`);
    // Keep the original contract beside the current, receipt-derived authority.
    print(opts, { ledger: model.commit, id: t.id, file: t.file, version: t.version, meta: t.meta, ...liveTargets(model, t), owner: roles.owner.holder || null, roles, roleSources: roleSources(model.files, t.id), coordinators: roles.coordinator.actors.filter((id) => id !== t.meta.coordinator || roles.coordinator.via[id]), sections: t.sections, derived: d, size, aims: taskAims(model.hb, t.meta), raw: t.raw, landings, accepted: accepted ?? null, acceptedChange: acceptedChangeOf(model, t.id), ...((v) => v.length ? { continuesFrom: v.map((x) => x.slice(0, 12)) } : {})(continuingVersions(model, t.id)), ...((decisions) => decisions.length ? { interpretations: decisions } : {})(countedReceipts(model, t.id).valid.filter((r) => r.type === 'interpretation' && r.taskVersion === t.version)), ...((list) => list.length ? { declines: list } : {})(declinesOf(model, t.id)), ...(related ? { related } : {}) }, () => `${t.raw}\n${t.id} ${d.stage}\n${movedRoles(model, t, roles)}${linkText(d)}${gateText(d)}${relatedLines.map((l) => `\n${l}`).join('')}`);
  },

  status(opts) {
    const model = load(opts);
    const d = model.derived(opts._[0]);
    const t = task(model, d.id);
    const priority = priorityOf(t);
    let proposal = null;
    if (opts.json) {
      const limits = fastLaneSettings(model.hb, sizeWord(model.hb, t.meta));
      proposal = fastLaneProposalOf(model, t, d, limits, limits.enabled && checksNoneDeclaration());
      if (proposal?.eligible) proposal.command = `hb task fast-lane ${shellArg(d.id)} --attest observable --as ${shellArg(d.roles.coordinator.holder)}`;
    }
    // What hb deliver reads to admit its own launches: the setting, and the limit it compares the active builds with (all active
    // and paused runs for a groom or a weighing); and the goal-fit setting with whether this task has the coordinator's
    // goal-fit record, which ready needs under goalFit required.
    let admission = null, admissionError = null, parallelMax = null, parallelError = null;
    try { admission = admissionSetting(model).value; } catch (e) { admissionError = e.message; }
    try { parallelMax = parallelSettings(model.hb).max; } catch (e) { parallelError = e.message; }
    const lease = model.lease(d.id);
    // A defect owed since a change of hands, named even while an earlier gate is the one that waits (DH-3060).
    const gates = gateText(d), kept = d.open.owed.filter((f) => f.kept).map((f) => `${f.receipt}#${f.finding}`).filter((ref) => !gates.includes(ref));
    print(opts, { ledger: model.commit, now: model.now, ...d, priority, fastLaneProposal: proposal, dependencyWaits: dependencyWaits(model, d.id), lease, actionable: actionableTask(model, d), admission, ...(admissionError && { admissionError }), parallelMax, ...(parallelError && { parallelError }), goalFit: model.hb.goalFit === 'required' ? 'required' : 'warn', goalFitRecorded: hasGoalFit(model, d.id) }, () => `${d.id} ${d.stage}${d.condition ? ` (${d.condition})` : ''}${d.condition === 'PAUSED' ? `\npaused: ${latestPause(model, d.id)?.reason || 'no reason recorded'}` : ''}\npriority: ${priority ?? 'none'}${d.batchBaseline ? `\nbatch baseline: ${d.batchBaseline}` : ''}${admissionError ? `\nadmission error: ${admissionError}` : ''}${parallelError ? `\n${parallelError}` : ''}\n${linkText(d)}${gates}${kept.length ? `\n  accepted before a change of hands, repair still to be confirmed: ${kept.join(', ')}` : ''}${d.fastLane?.next ? `\n  fast lane: ${d.fastLane.reason}; inspect the diff and attest it with ${d.fastLane.next}` : ''}${d.advice?.length ? `\n  advice, does not block: ${d.advice.map((f) => `${f.receipt}#${f.id}`).join(', ')}` : ''}${d.answered?.length ? `\n  answered by the PO: ${d.answered.map((f) => `${f.receipt}#${f.id}`).join(', ')}` : ''}`);
    // The one clock the output reads: a stored result is stale once the lease could expire (DH-1272).
    return lease && !lease.expired ? lease.expires : null;
  },

  who(opts) {
    const model = load(opts);
    const claims = [...model.tasks.keys()].sort().map((id) => ({ id, d: model.derived(id), lease: model.lease(id) })).filter((x) => x.d.claim && x.d.stage !== 'DONE').map(({ id, d, lease }) => ({
      task: id, actor: d.claim.actor, branch: d.claim.branch, paths: d.claim.paths, since: d.claim.at, lastActivity: lease?.lastActivity ?? null, expires: lease?.expires ?? null, expired: lease?.expired ?? false, legacy: d.claim.legacy,
    }));
    // Who holds each role: the names on open tasks and the defaults new tasks get.
    const open = openTasks(model).filter((t) => !model.children.has(t.id));
    let defaults = {};
    try { defaults = roleDefaults(model.files); } catch { /* an invalid setting names nobody */ }
    const roles = Object.fromEntries(['po', 'owner', 'coordinator', 'implementer'].map((role) => [role, { tasks: [...new Set(open.map((t) => effectiveRoles(model, t)[role].holder).filter(Boolean))], default: defaults[role] ?? null }]));
    const roleLines = Object.entries(roles).map(([role, r]) => `  ${role.padEnd(12)} on open tasks: ${r.tasks.join(', ') || 'none'}; default for new tasks: ${r.default ?? 'none'}`);
    print(opts, { ledger: model.commit, now: model.now, claims, roles }, (x) => [x.claims.map((c) => `${c.task.padEnd(8)} ${c.actor.id.padEnd(24)} since ${c.since}${c.expired ? ' EXPIRED' : ''} last ${c.lastActivity ?? '-'} ${c.branch ?? ''}`).join('\n') || 'no active claims',
      'roles', ...roleLines, ...(Object.values(roles).every((r) => !r.tasks.length && !r.default) ? [`  nobody holds a role yet. ${DEFAULT} hb start --as <host>:<name> prints the command that records it`] : [])].join('\n'));
  },

  // A ledger-wide acceptance of an upgrade is history of every task it moved (DH-3062).
  history(opts) {
    // history <id> is history --task <id>; a second id or a different --task is refused rather than ignored (DH-440).
    if (opts._.length > 1 || (opts._[0] && opts.task && opts._[0] !== opts.task)) throw new Error('usage: history [<id> | --task <id>] [--actor A]');
    const only = opts._[0] ?? opts.task;
    const model = load(opts);
    // '*' holds the ledger-wide receipts, delegations among them.
    if (only !== undefined && only !== '*') task(model, only);
    const { mismatches } = callerGroups(model);
    const differing = new Set(mismatches.map((m) => m.actor));
    // An adjudication row names its run; a one-task read also says whether it still counts (a reject or reopen sets it
    // aside), computed for that task alone so an unfiltered read keeps its cost (DH-811); a release then also says whether
    // it ended finished work or sent the task back (DH-2879).
    const own = only && only !== '*' ? countedReceipts(model, only) : null;
    const counted = own && new Set(own.valid.map((r) => r.file));
    const adjudication = (r) => r.type === 'adjudication' && { run: r.run ?? null, ...(counted && { counted: counted.has(r.file) }) };
    const rows = [...model.receipts.entries()].flatMap(([id, list]) => list.map((r) => ({ order: r.order, task: id, type: r.type === 'handover' ? r.storedType ?? r.type : r.type, at: r.at, actor: r.actor, role: r.role, outcome: r.outcome ?? r.verdict ?? null, commit: r.commit, receipt: r.file, caller: r.caller && typeof r.caller === 'object' ? callerOf(r.caller) : null, mismatch: differing.has(r.actor?.id ?? ''), ...(r.type === 'delegation' && { delegate: r.delegate ?? null, scope: r.scope ?? null }), ...summaryOf(r), ...(r.reason != null && { reason: r.reason }), ...(r.type === 'upgrade-accepted' && { from: r.from, to: r.to, moves: r.tasks }), ...(r.type === 'owner-decision' && r.outcome === 'reject' && { returnTo: r.returnTo ?? null }), ...adjudication(r), ...(own && r.type === 'release' && { finished: own.finished.has(r.file) }), ...(r.type === 'recheck' && { subject: r.subject, head: r.head }), ...(r.type === 'fast-lane' && { attestation: r.attestation }), ...(r.type === 'fast-lane' && r.limits && { taskSize: r.taskSize, limits: r.limits }) })))
      .filter((r) => (!only || r.task === only || r.moves?.some((m) => m.id === only)) && (!opts.actor || r.actor?.id === opts.actor))
      .sort((a, b) => a.order - b.order || (a.receipt < b.receipt ? -1 : 1)).map(({ order, ...r }) => r);
    const moved = (r) => ` accepted ${r.moves.filter((m) => !only || only === '*' || m.id === only).map((m) => `${m.id} ${m.active} -> ${m.candidate}`).join(', ')} by the upgrade from ${r.from} to ${r.to}: ${r.reason}`;
    print(opts, { ledger: model.commit, history: rows }, (x) => x.history.map((r) => `${r.at} ${r.task.padEnd(8)} ${r.type.padEnd(15)} ${r.actor?.id ?? ''}${r.said ? ` for ${r.said.person} said ${JSON.stringify(r.said.words)} (${r.said.source})` : ''}${r.summary ? ` summary of ${r.summary.person ?? r.summary.owner}'s decision: ${JSON.stringify(r.summary.text)} (${r.summary.source})` : ''}${r.type === 'delegation' ? ` gives ${r.role} to ${r.delegate} scope ${r.scope}` : ''}${r.moves ? moved(r) : ''} caller ${r.caller === null ? 'not recorded' : callerLabel(r.caller)}${r.outcome ? ` ${r.outcome}` : ''}${r.mismatch ? ' mismatch' : ''}`).join('\n') || 'no history');
  },
};
