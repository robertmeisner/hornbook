// The one next step of a task for the actor who asks, from the task's stage and that actor's roles. Every command that
// changes a task and the start screen print it, so the wording is the same everywhere. Pure: it reads only the view it
// is given (stepView in task.mjs builds it from the ledger).
//
// view: { id, stage, paused, children: [id], actor: 'host:name' | null,
//   roles: Set of 'po' | 'owner' | 'coordinator' (each held by the task's own field or a delegation that counts) and
//   'claimant' | 'implementer', lead: whether the actor is the task's own coordinator or PO field, which hb deliver,
//   hb lane land and hornbook-integrate require (a delegation does not do), canResume: whether a resume by the actor
//   counts, advice (the count of should task findings, which do not block), po, owner, coordinator, implementer, claimant, waits, openTask, openCode, onlyPo, goalFit, reviewNeed,
//   batchBaseline and taskHead (the base and head a review has to name, or null),
//   integration, version, verify, integrated, afterLanding (the after-landing wait still running at ACCEPTANCE,
//   lib/after-landing-wait.mjs, or null), handoverOwner (the human owner an accepted handover names while agents hold po
//   and owner, state.mjs handoverResumeOwner; on a paused task without one, the project's human owner, state.mjs
//   projectOwner), peers: [id] (other VERIFY tasks the actor lands with this one),
//   nextReady: the proposal for this actor or, unnamed, a pool agent (null if none, undefined if unavailable),
//   actorKind: an explicit --kind to keep in the suggested command, pausedRuns: [run id] (the task's paused runs in
//   hb's run journal; this field to settled are read at IDEA and REFINING, task.mjs refiningFacts), runningGrooms: [run id]
//   (its refinements that run now), byHand: whether hb deliver would start no groom of this version (task.mjs groomsByHand),
//   fastLane: { auto, command } where hb deliver offers a task that waits for another one the fast lane, settled: what a
//   refined version still waits for (an open question, an empty field) where nothing asks for another refinement, groomHold, startHold (the task's hold in force, or undefined),
//   historyFetch (the fetch a clone with cut-off history needs before a recorded landing can be confirmed, or undefined),
//   form: how a person's decision is recorded here, 'words' (also when unset) or 'summary' (state.mjs quotesForm),
//   takeOver: whether the task was released with only the confirmation of a known defect left (state.mjs confirmationDue),
//   repair: whether a REVIEW task waits for a repair build, claimed or not (state.mjs repairNext): of its accepted findings,
//   or of a repaired merge that still fails a check, which failedMerge then names (state.mjs failedMergeText); undelivered:
//   the passed build of that merge whose refused delivery is tried again before a new build, or null,
//   takenBack: the command to renew a withdrawn yes, with its reason,
//   checksNone: whether the active release runs no check, so a task at VERIFY cannot land,
//   file: the task's path in the checkout }
// Returns { mine, lines, held }: mine is true when the actor is the one who acts; held is true when the lines only name a
// hold, which the start screen offers after every other task (DH-2740). A line is either a command to paste, alone,
// or a sentence; a sentence that leads into commands ends with a colon.

import { refineCommand, startHoldText } from './groom.mjs';
import { workflowRef } from './remotes.mjs';
import { CHANNEL_SUMMARY, channelOption, historyFetchText } from './state.mjs';
import { waitText } from './after-landing-wait.mjs';
import { NO_CHECK_FINISHED } from './no-checks.mjs';

// What a fast-lane change must not touch: asked where the lane is offered, chosen and approved, and again over the built
// diff (hb task fast-lane-diff). Not in fast-lane.mjs, whose bytes decide whether stored answers survive an update.
export const LANE_LIMIT = 'only if no change affects schema, authentication, contracts or safety';
export const LANE_QUESTION = `the fast lane is right ${LANE_LIMIT}; if one does, or you are unsure, the full route is the answer`;

export const ADMISSION = '--admission "<the instruction you follow and your capacity decision>"';

// The roles and who records them: one text, printed by hb start and hb task new, and copied word for word into the
// hb-delivery skill, docs/agent-guide.md and README (test/scan/document-texts.test.mjs keeps the copies equal).
export const ROLES = [
  ['product owner (po)', 'decides what is built: approves READY, declines a version, changes scope, closes what will not be done', 'by default the agent that set the harness up; a person can take it back'],
  ['owner', 'accepts or rejects the integrated result', 'a person, an agent a person names, or the owner\'s delegate'],
  ['coordinator', 'refines tasks, weighs findings, integrates', 'by default the agent that set the harness up; or an agent or a person the project names'],
  ['implementer', 'claims and builds', 'the actors the task names, or pool:agents for any agent'],
];
export const DEFAULT = 'By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words.';
export const COMBINE = 'One actor may hold several roles: by default one agent coordinates, approves READY and builds, and a person accepts.';
export const APART = 'Whatever the roles, these stay apart: a task text is grilled by someone other than its drafter; a review or recheck by whoever built the change does not count; acceptance is the owner\'s decision, or a delegate the owner recorded; and a fast-lane diff is attested only by the coordinator or PO after a review by someone who did not build it.';
export const NAMES = 'Names: a person is human:<name>; an agent is <host>:<name>, its host its own program (claude, codex) and its name given by the person or the project (a pool builder\'s name by whoever starts it); never pick your own name or role.';
export const RECORDING = 'A person changes any role with one command, as themselves and in their own words: hb task role-default po=<value> coordinator=<value> implementer=<value> --channel "<their words and where>" --as human:<name>; the owner changes hands only by the owner\'s own command or words, and a person who takes the product owner role back gets every task created after it, while approvals already given stay as they were. An agent never runs a command under a person\'s name, never invents a person\'s words and never names an owner the person did not state: it records the roles of the first setup for itself, once the owner a person names, and an agent as owner whenever a person says so, each with that person\'s words, under its own name. A recorded delegate acts for the person under its own name, with its delegation, never under the person\'s.';
export const OWNER_QUESTION = 'Under what name do you accept the work?';
// The question an agent the project names in no role asks the person (DH-2394, issue 303).
export const ROLE_QUESTION = 'Which role should I take here: coordinator, product owner, owner, implementer, reviewer, or all of the first three?';
// The lines hb start and hb brief give that agent; the first names no role. holders: the coordinator, po and owner names.
export const unsettledLines = (as, holders) => {
  const list = (names) => names.join(', ') || 'none';
  const [one] = holders.coordinator;
  const single = !/,|^pool:/.test(one ?? ',') && ['coordinator', 'po', 'owner'].every((role) => holders[role].length === 1 && holders[role][0] === one);
  return [`${as}: your role here is not settled: no task, claim, delegation or role default names you`,
    `today the coordinator is ${list(holders.coordinator)}, the product owner ${list(holders.po)} and the owner ${list(holders.owner)}`,
    ...(single ? [`${one} holds all three of these roles and still cannot review or recheck what it built`] : []),
    `ask the person you work for: "${ROLE_QUESTION}"`,
    "skip the question when the person or the project's instruction file (AGENTS.md, CLAUDE.md) already named your role"];
};
// The coordinator's one question while no owner is named, and the command that records the answer under its own name.
export const ownerLines = (as, form) => [`the owner is still to be named: ask the person "${OWNER_QUESTION}" and record the answer, ${form === 'summary' ? 'as a summary of the decision' : 'with their words'}, under your own name:`,
  `hb task role-default owner=human:<name> ${channelOption(form, '<their words and where>')} --as ${as}`];
// How the first task is made, for a coordinator with none; where hb deliver admits its launches itself, it refines and builds.
export const firstTask = (as, admission) => ['no task yet; the first one:', '  write the project\'s goal at the head of docs/goals.md', `  hb task new "<title>" --as ${as}`,
  `  hb task goal-fit <id> yes "<the goals it serves>" --as ${as}`, admission === 'auto' ? `  hb deliver <id> --as ${as}` : `  hb run hornbook-groom --task <id> --as ${as}`];
export const roleTableMarkdown = () => ['| Role | Decides | Who may hold it |', '| --- | --- | --- |', ...ROLES.map((r) => `| ${r.join(' | ')} |`)].join('\n');

// A person's decision given in the chat, recorded under the agent's own name with their words (DH-1114, DH-1116), or, in a
// project that keeps no quotations (keepQuotes false), with the agent's summary (DH-2979).
const FORMS = {
  words: { text: '<their exact words>', source: '<where and when they said them>' },
  summary: { text: '<your summary of what they decided>', source: '<who decided, when and where>' },
};
export { CHANNEL_SUMMARY };
const channel = (v, words) => channelOption(v.form, words);
export const wordsForm = (person, as, form = 'words') => `--person ${person} --${form} "${FORMS[form].text}" --source "${FORMS[form].source}" --as ${as}`;

// Taking a project over (DH-2565): the two commands an agent runs itself once a person says it takes over, in the order
// that works, and who may land. t: { person: the human owner, form: 'words' | 'summary', tasks: whether any task exists,
// landing: landingLists() of landing-gap.mjs }.
export const takeoverLines = (as, t) => {
  const roleDefault = (by) => `    hb task role-default coordinator=${as} po=${as} owner=${as} ${wordsForm(t.person, by, t.form)}`;
  const file = JSON.stringify({ owner: t.person, delegate: as, roles: ['coordinator', 'po', 'owner'], tasks: ['*'], [t.form]: FORMS[t.form].text, source: FORMS[t.form].source });
  const may = ({ branch, landers, manifest, remote }) => {
    if (!landers) return `${branch}: who may is unknown, because this checkout has no copy of it from ${remote}`;
    const others = landers.filter((id) => id !== as).join(', ');
    const who = landers.includes(as) ? `you may, as coordinator or product owner${others && `, and so may ${others}`}`
      : others ? `only ${others} may, so nobody of the new roles may` : 'nobody may, so nobody of the new roles may';
    return `${branch}: ${who} (integration.allow in ${manifest}, as last fetched from ${remote})`;
  };
  return ['if the person says you take over as coordinator, product owner or owner (or all three): record it yourself, under your own name, never theirs',
    `  keep only the roles they gave you, and give ${t.form === 'words' ? 'their exact words' : 'your own summary of their decision, not a quotation: this project keeps none'}`,
    ...(t.tasks ? ['  1. the tasks that exist: save this in a file outside the project, filled in, then run the command:', `    ${file}`,
      `    hb task handover '*' --authorization "<that file>" --as ${as}`,
      "  2. the roles new tasks get: accepted only after 1 has made you the coordinator; without that role, today's coordinator runs it under its own name:", roleDefault(as)]
      : ["  no task exists yet, so there is nothing to hand over; today's coordinator records the roles new tasks get, under its own name:", roleDefault(t.recorder ?? '<the coordinator>')]),
    `  landing finished work: ${t.landing.map(may).join('; ') || 'who may is unknown'}`];
};
const human = (id) => /^human:/.test(id ?? '');
// Everyone who may lift a pause: v: { po, owner, handoverOwner }.
export const resumersText = (v) => {
  const people = [human(v.po) && `its PO (${v.po})`, human(v.owner) && `its owner (${v.owner})`,
    human(v.handoverOwner) && `the human owner (${v.handoverOwner})`, 'a human delegate of the PO'].filter(Boolean);
  return `only a person resumes it: ${people.slice(0, -1).join(', ')}${people.length > 1 ? ' or ' : ''}${people.at(-1)}`;
};
// The person whose resume counts: the PO, else the owner, else the handover owner (DH-1021) or, without one, the
// project's human owner (DH-1071), when that one is a person.
export const resumePerson = (po, owner, handoverOwner) => [po, owner, handoverOwner].find(human) ?? null;
// Only an agent that coordinates the task by its field or a handover records a person's words (DH-1114, limit (a)); a
// delegate or an appointed coordinator keeps today's lines.
const recorder = (v) => !!v.actor && !human(v.actor) && v.actor === v.coordinator;

// The one delivery command. Under the ledger setting `admission auto` hb deliver admits a launch itself, so the typed argument is left out.
const deliver = (v, as) => `hb deliver ${v.id} --as ${as}${v.admission === 'auto' ? '' : ` ${ADMISSION}`}`;

// An actor who holds every role of the task decides all of it, so one hb deliver does the steps between its stops (DH-896).
// It needs the task's own coordinator or PO field too, as hb deliver does (lead).
const solo = (v) => v.lead && ['po', 'owner', 'coordinator', 'implementer'].every((r) => v.roles.has(r));
// The coordinator whom hb deliver accepts, where it admits its launches itself: one command refines and builds, whoever
// owns the task (DH-3064). Under declared admission each launch needs a typed decision, so the separate steps stay.
const drives = (v) => v.admission === 'auto' && v.lead && v.roles.has('coordinator');

const goalFitLine = (v, as) => `hb task goal-fit ${v.id} yes|partly|no "<the goals it serves and why>" --as ${as}`;

// The commands a delegate may not run, said plainly with the names that may.
const leadOnly = (v, what) => `as a delegate you may not ${what}: it needs ${v.id}'s own coordinator (${v.coordinator || 'none'}) or PO (${v.po || 'none'})`;

// Building a claimed task: its own coordinator or PO drives it in the foreground; any other claimant runs the workflow.
// After a failed run, the same command starts over in a fresh worktree; hb run --resume <run id> continues the failed
// run in its own (docs/guide.md, "Continuing a stopped task run").
const build = (v, as) => (v.lead
  ? [deliver(v, as)]
  : [`hb run hornbook-task --task ${v.id} --as ${as}`, `hb run --wait <the run id it printed> --as ${as}`,
    ...(v.roles.has('coordinator') || v.roles.has('po') ? [leadOnly(v, 'drive it with hb deliver')] : [])]);

// Refining a task hb deliver starts no refinement of, or for an actor it refuses: the coordinator's step, in the order hb
// deliver decides (DH-3083). hb deliver takes only the task's own coordinator or PO (lead), so only they get its offer.
const refining = (v, as) => {
  const { id } = v;
  if (v.runningGrooms?.length) return [...v.runningGrooms.flatMap((run) => [`refinement ${run} of ${id} is running, and hb starts no second one beside it; wait for it:`, `hb run --wait ${run} --as ${as}`]), `hb task status ${id}`];
  if (v.settled) return [`${id} was refined and waits for: ${v.settled}; settle that in the task before any other refinement:`, `hb task show ${id}`];
  if (v.fastLane && v.lead) {
    return v.fastLane.auto ? [deliver(v, as)] : [`${id} waits for another task and fits the fast lane, which needs no refinement; inspect each criterion; ${LANE_QUESTION}; confirm with the first command or take the full route with the second:`,
      v.fastLane.command, `hb task fast-lane ${id} --full --as ${as}`];
  }
  return [refineCommand(id, as), `hb run --wait <the run id it printed> --as ${as}`, `hb task status ${id}`];
};

// Weighing open findings, the coordinator's (or its delegate's) step.
const adjudicate = (id, subject, as) => [`hb run hornbook-adjudicate --task ${id} --subject ${subject} --as ${as}`,
  `hb run --check <the run id it printed> --as ${as}`, 'to confirm the proposal it prints, run that check again with --digest <the sha256 it prints>'];

// The product owner's other answer before implementation: the project will not do the task. Close ends it (CLOSED, with
// a kind); a decline (hb task ready --decline) only refuses this version of the text.
const closeLines = (id, as) => ['or, if the project will not do it, close it (kind declined, duplicate with --of <id>, obsolete or not-a-fit; hb task reopen brings it back):',
  `hb task close ${id} --kind declined --reason "<one sentence>" --as ${as}`];

// Label the optional PO action separately after a goal fit. Keep the structured steps unchanged.
export function stepText(view, lines) {
  const alternate = view.goalFit && ['IDEA', 'REFINING'].includes(view.stage);
  return lines.map((line) => alternate && (line.startsWith('or, if the project will not do it,') || line.startsWith('hb task close '))
    ? `alternative: ${line.replace(/^or, if/, 'if')}` : `next: ${line}`);
}

// A task with no role yet (a ledger made without hb apply --as): the default, recorded by the agent that sets the
// harness up for the tasks to come, and filled into this task under its own name; the owner stays for the person.
const noRoles = (v, as) => [
  `no role is set on ${v.id} yet. ${DEFAULT}`,
  `the agent that sets the harness up records it for the tasks to come, under its own name:`,
  `hb task role-default coordinator=${as} po=${as} implementer=pool:agents --as ${as}`,
  `and for ${v.id} writes coordinator: ${as}, po: ${as} and implementer: pool:agents into ${v.file ?? 'its file under backlog/tasks/'}, then saves it:`,
  `hb task save ${v.id} --as ${as}`,
  NAMES];

// A task with no coordinator in a project that records roles already: its empty fields take those roles, written by
// whoever holds them or a person; nobody writes a role for itself that it does not hold.
const fillRoles = (v) => [
  `${v.id} has no coordinator yet: its empty role fields take the project's roles (hb task who lists them), written into ${v.file ?? 'its file under backlog/tasks/'} and saved by the coordinator the project names or by a person, under their own name (hb task save ${v.id} --as <them>); never write a role for yourself that you do not hold`];

// A paused run of the task puts off every new start of it, a groom or a delivery included, so its cancel comes first
// (DH-2382); the cancel hands the run's commits to the task branch.
export const cancelLines = (id, runs, as) => (runs ?? []).flatMap((run) => [
  `run ${run} of ${id} is paused, and hb puts off every new start of ${id} while it stands; cancel it first (its commits stay on the task branch):`,
  `hb run --cancel ${run} --as ${as}`]);

// What a held task says in place of the command it holds back (DH-2740); neither starts with a command, because hb brief
// prints a step's first line that does.
export const groomHoldLine = (id, h) => `${id} is held from grooming (${h.reason}); clear it with hb task groom-hold ${id} --clear --reason "<why>"`;
export const startHoldLine = (id, h) => `${startHoldText(id, h)}; clear with hb task start-hold ${id} --clear --reason "<why>"`;

// close: false leaves the way to close the task out of the step of an actor whom one hb deliver takes on (drives), as hb task new
// prints it for the task it just made.
export function nextStep(v, { close = true } = {}) {
  const step = stepFor(v);
  // A product owner at IDEA, REFINING or READY (no claim yet) may also close the task; a held one waits, so closing it is
  // not offered in the hold's place.
  if ((close || !drives(v)) && !step.held && v.roles.has('po') && ['IDEA', 'REFINING', 'READY'].includes(v.stage) && !v.claimant && !v.paused && !v.children?.length && v.coordinator) {
    step.lines.push(...closeLines(v.id, v.actor ?? '<host>:<name>'));
  }
  // Should findings of a task review are advice: shown, never a stop for READY (DH-726).
  if (v.advice && ['IDEA', 'REFINING', 'READY'].includes(v.stage) && !v.children?.length) step.lines.push(`${v.advice} should finding(s) are advice and do not block READY: hb task findings ${v.id}`);
  return step;
}

function stepFor(v) {
  const { id } = v;
  const as = v.actor ?? '<host>:<name>';
  const has = (...roles) => roles.some((r) => v.roles.has(r));
  const mine = (...lines) => ({ mine: true, lines });
  const wait = (...lines) => ({ mine: false, lines });
  // A hold is cleared by the task's coordinator or PO.
  const held = (line) => ({ mine: has('coordinator', 'po'), held: true, lines: [line] });
  if (v.children?.length) return wait(`${id} is a parent: its stage follows its children ${v.children.join(', ')}; work on them`);
  if (v.stage === 'CLOSED') return wait(`${id} is closed; only its PO brings it back: hb task reopen ${id} ${channel(v, "<the PO's words and where>")} --as ${v.po || '<po>'}`);
  if (v.stage === 'DONE') {
    const caller = ` --as ${as}${v.actor && v.actorKind ? ` --kind ${v.actorKind}` : ''}`;
    const who = v.actor || 'a pool agent';
    const check = `hb task next --parallel 1${v.actor ? caller : ''}`;
    if (v.nextReady === undefined) return wait(`${id} is done. Advice for ${who} is unavailable. Try ${check}`);
    if (!v.nextReady) return wait(`${id} is done. No task is available for ${who} now. For details, run ${check}`);
    const action = v.actor ? `To build ${v.nextReady}, run` : 'A pool agent can run';
    return wait(`${id} is done. ${action} hb task claim ${v.nextReady}${caller}`);
  }
  // Only a person lifts a pause: the PO, the owner, a human delegate of the PO, or the handover owner or the project's
  // human owner while agents hold po and owner (state.mjs ignores any other resume), so the line names only people (DH-1720).
  if (v.paused) {
    if (v.canResume) return mine(`hb task resume ${id} ${channel(v, '<your words and where you said them>')} --as ${as}`);
    // A pause stays a wait: the coordinator records the resume once the person decides, and does not ask again and again.
    const person = recorder(v) && resumePerson(v.po, v.owner, v.handoverOwner);
    return wait(`${id} is paused; ${resumersText(v)}${person
      ? `; when ${person} says in the chat to resume it, record it under your own name: hb task resume ${id} ${wordsForm(person, as, v.form)}` : ''}`);
  }
  if (['IMPLEMENTING', 'REVIEW'].includes(v.stage) && v.continuation && !v.openTask && !v.openCode) {
    const c = v.continuation;
    const line = `${c.run ? `run ${c.run}` : id}: ${c.reason}`;
    if (c.action === 'resume') return has('claimant')
      ? mine(line, `hb run --resume ${c.run} --as ${as}`, `hb run --wait ${c.run} --as ${as}`)
      : wait(line, `its claimant (${v.claimant}) continues it: hb run --resume ${c.run} --as ${v.claimant}`);
    return c.action === 'fresh' && has('claimant') ? mine(line, c.nextAction) : wait(line, c.nextAction);
  }
  switch (v.stage) {
    case 'IDEA':
    case 'REFINING':
      // No role holds the task yet: whoever created it names them; the start screen offers it to nobody.
      // The first setup only where nothing names a role yet; otherwise the task's empty fields take the project's roles.
      if (!v.coordinator) return wait(...(v.unroled && !v.po && !v.owner ? noRoles(v, as) : fillRoles(v)));
      // The hold keeps back the refining alone: open findings are still weighed and a groomed text still approved.
      if (v.groomHold && !v.openTask && !v.onlyPo) return held(groomHoldLine(id, v.groomHold));
      // Where only the PO's approval is missing the PO's own line stays; hb deliver stops there too. It refuses a task whose
      // claim stands from before a claimed groom, so that one keeps the separate steps, and so does a version it starts no
      // groom for (byHand).
      if (!v.claimant && (solo(v) || drives(v)) && (v.openTask || (!v.onlyPo && !v.byHand))) return mine(...cancelLines(id, v.pausedRuns, as), ...(solo(v) || v.goalFit ? [] : [goalFitLine(v, as)]), deliver(v, as));
      if (v.openTask) {
        return has('coordinator') ? mine(...adjudicate(id, 'task', as))
          : wait(`${id} has open grill findings; its coordinator (${v.coordinator}) weighs them`);
      }
      if (v.onlyPo) {
        if (has('po')) return mine(`hb task ready ${id} ${channel(v, '<your words and where you said them>')} --as ${as}`);
        return recorder(v) && human(v.po) ? mine(`ask ${v.po} in the chat whether ${id} is approved READY, and record their answer under your own name:`, `hb task ready ${id} ${wordsForm(v.po, as, v.form)}`)
          : wait(`${id} waits for its PO (${v.po || 'none'}): hb task ready ${id} ${channel(v, "<the PO's words>")} --as ${v.po || '<po>'}`);
      }
      // Grooming is the coordinator's: a PO who does not coordinate waits for the draft and approves it.
      if (has('coordinator')) return mine(...cancelLines(id, v.pausedRuns, as), ...(v.goalFit ? [] : [goalFitLine(v, as)]), ...refining(v, as));
      return wait(`${id} is being refined by its coordinator (${v.coordinator}); hb task status ${id} names what READY lacks`);
    case 'READY':
      if (v.startHold && !v.claimant) return held(startHoldLine(id, v.startHold));
      if (v.waits) return wait(`${id} waits: ${v.waits}`);
      // A claim kept across a new version (a claimed groom) is renewed with hb task claim first; hb deliver claims only an unclaimed task.
      if ((solo(v) || (drives(v) && has('implementer'))) && !v.claimant) return mine(deliver(v, as));
      if (has('implementer')) return mine(`hb task claim ${id} --as ${as}`, ...build(v, as));
      return wait(`${id} is READY for its implementer (${v.implementer || 'none'}): hb task claim ${id} --as <an implementer>`);
    case 'IMPLEMENTING':
      if (has('claimant')) return mine(...build(v, as));
      if (!v.claimant) {
        return has('implementer') ? mine(`${id} has no claim; claim it again, and its finished work is kept:`, `hb task claim ${id} --as ${as}`, ...build(v, as))
          : wait(`${id} has no claim; its implementer (${v.implementer || 'none'}) claims it again: hb task claim ${id} --as <an implementer>`);
      }
      return wait(`${id} is being built by ${v.claimant}`);
    case 'REVIEW': {
      if (v.takeOver) {
        const due = `${id} was released with its work done and waits only for an independent check of a known defect`;
        return has('implementer') ? mine(`${due}; claim it to order that check:`, `hb task claim ${id} --as ${as}`)
          : wait(`${due}; its implementer (${v.implementer || 'none'}) claims it to order that check: hb task claim ${id} --as <an implementer>`);
      }
      if (v.repair) {
        const due = v.failedMerge ? `${id} has a build to run again, because ${v.failedMerge}` : `${id} has accepted findings to repair`;
        if (has('claimant')) return mine(...(v.failedMerge ? [`${due}:`] : []), ...(v.undelivered ? [`hb run --check ${v.undelivered} --as ${as}`] : []), ...build(v, as));
        if (v.claimant) return wait(`${due}; its claimant (${v.claimant}) repairs ${v.failedMerge ? 'it' : 'them'}: hb run hornbook-task --task ${id} --as ${v.claimant}`);
        return has('implementer') ? mine(`${due} and no claim; claim it, then build the repair:`, `hb task claim ${id} --as ${as}`, ...build(v, as))
          : wait(`${due} and no claim; its implementer (${v.implementer || 'none'}) claims it: hb task claim ${id} --as <an implementer>`);
      }
      if (v.openCode) {
        // hb deliver weighs the findings for the claimant only; another actor keeps the weighing lines.
        if (solo(v) && has('claimant')) return mine(deliver(v, as));
        return has('coordinator') ? mine(...adjudicate(id, 'code', as))
          : wait(`${id} has open review findings; its coordinator (${v.coordinator || 'none'}) weighs them`);
      }
      if (has('claimant') && v.lead) return mine(`hb deliver ${id} --as ${as}`);
      if (has('claimant')) return wait(`${id} needs an independent review (${v.reviewNeed ?? 'no review yet'}); a reviewer who did not build it records it, not you`);
      const taskBranch = `hb/task/${id}`;
      const compare = v.route?.key
        ? `compares the Git refs ${JSON.stringify(workflowRef(v, v.integration))} and ${JSON.stringify(workflowRef(v, taskBranch))}`
        : `reads git diff origin/${v.integration}...origin/${taskBranch}`;
      return wait(`${id} needs an independent review (${v.reviewNeed ?? 'no review yet'}); a reviewer who did not build it ${compare} and records: hb task record ${id} review --file <review.json> --as <reviewer>${v.batchBaseline && v.taskHead ? `; base ${v.batchBaseline}, head ${v.taskHead}` : ''}`);
    }
    case 'VERIFY':
      // The work has landed as far as the ledger knows, so nobody lands it again (DH-2740). One sentence, not a command line:
      // hb brief prints a step's first line that starts with one.
      if (v.historyFetch) return { mine: has('coordinator', 'po', 'owner', 'claimant'), lines: [`${id} waits: ${historyFetchText(v.historyFetch)}`] };
      if (v.takenBack) {
        if (!has('coordinator', 'po') || !v.lead) return wait(`${id} waits: ${v.takenBack}`);
        if (!v.peers?.length || v.checksNone) return mine(v.takenBack);
        return mine(v.takenBack, `hb lane prep ${v.peers.join(' ')}`, 'hb lane check', `hb lane land --as ${as}`);
      }
      // Every landing command would refuse; a sentence, since adding a check is work on the project (DH-2874).
      if (v.checksNone) return has('coordinator', 'po') ? mine(`${id}: ${NO_CHECK_FINISHED}`) : wait(`${id} waits for its coordinator (${v.coordinator || 'none'}): ${NO_CHECK_FINISHED}`);
      if (!has('coordinator', 'po')) return wait(`${id} waits for its coordinator (${v.coordinator || 'none'}) to integrate it`);
      if (!v.lead) return wait(leadOnly(v, 'integrate it'));
      // hb deliver needs the claim; without it, the lane lands one task or several (hornbook-integrate is the other route).
      if (has('claimant') && !v.peers?.length) return mine(deliver(v, as));
      return mine(`hb lane prep ${[id, ...(v.peers ?? [])].join(' ')}`, 'hb lane check', `hb lane land --as ${as}`);
    case 'ACCEPTANCE': {
      // DH-2359: a timed after-landing check cannot be made yet, so nobody is told to accept before it ends.
      if (v.afterLanding) return wait(`${id} waits: ${waitText(v.afterLanding)}; acceptance follows that check (hb task show ${id})`);
      const bound = `hb task accept ${id} --expect-version ${v.version} --expect-verify ${v.verify ?? '<verify receipt>'}${v.integrated ? ` --expect-integrated ${v.integrated}` : ''}`;
      const accept = `${bound} --channel "<the decision and where it was said>" --as ${has('owner') ? as : v.owner || '<owner>'}`;
      const check = `check the integrated result on ${v.integration} against the acceptance criteria (hb task show ${id}; hb acceptance ${id} prints their test commands and any answers of the build review), then`;
      if (has('owner')) return mine(`${check}:`, accept, 'or, to send it back instead:', `hb task reject ${id} --to <STAGE> --reason "<why>" ${channel(v, '<your words>')} --as ${as}`);
      return recorder(v) && human(v.owner) ? mine(`${check} ask ${v.owner} in the chat whether they accept it, and record their answer under your own name:`, `${bound} ${wordsForm(v.owner, as, v.form)}`,
        'or, if they send it back:', `hb task reject ${id} --to <STAGE> --reason "<why>" ${wordsForm(v.owner, as, v.form)}`)
        : wait(`${id} waits for its owner (${v.owner || 'none'}): ${accept}`);
    }
    default:
      return wait(`hb task status ${id} names what ${id} needs`);
  }
}
