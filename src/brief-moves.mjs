// hb brief's Best next moves (DH-1759): at most three ranked moves, each with the numbers it rests on and the command to
// run, from parts the brief already reads. Pure: brief.mjs passes the parts in; the brief only prints the commands.
import { priorityRank } from '../components/backlog/lib/groom.mjs';
import { CHANNEL_SUMMARY, LANE_QUESTION } from '../components/backlog/lib/next-step.mjs';
import { NO_CHECK_FINISHED } from '../components/backlog/lib/no-checks.mjs';
import { shellFolder } from './claude-config.mjs';
import { currentWorkflow } from './names.mjs';
import { signInCommand } from './sign-in.mjs';
import { takenBack, yesCommand } from './pump-gather.mjs';
import { pluginListTimedOut, refusalCheckout } from './workflow-plugins.mjs';

const MAX = 3;
// The pump's lane size when pump.lane is unset (src/pump.mjs LANE and LANE_MAX, DH-1725); a value the pump refuses
// shows the default here too, since the pump's own warning names the bad setting.
const LANE = 5, LANE_MAX = 30;
const laneSizeOk = (setting) => Number.isInteger(setting) && setting >= 1 && setting <= LANE_MAX;
const laneSize = (setting) => (laneSizeOk(setting) ? setting : LANE);
const entries = (part) => (Array.isArray(part) ? part : Array.isArray(part?.entries) ? part.entries : []);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The pump commands a private route supports, and the landing steps that stay with the coordinator there.
export const privatePump = (alias, actor = '<host:name>') => ({
  route: alias, command: `hb pump --as ${actor} --detach`, once: `hb pump --as ${actor} --once`,
  landing: ['hb lane prep <tasks>', 'hb lane check', `hb lane land --as ${actor}`],
});
export const privatePumpLine = (p) => `pump on the private route ${p.route}: ${p.command} keeps builds and grooms going up to its cycle limit; ${p.once} tries one cycle; landing is by hand: ${p.landing.join(', then ')}`;

// The command that starts a pump which also lands and stays up, for a project whose route lets the pump land (DH-3132).
export const landPump = (actor) => `hb pump --as ${actor ?? '<you>'} --land --continuous --detach`;

const SHOWN = 'hb brief shows its request under "open requests of the pump"';
const asksOf = (requests, prefix) => requests.filter((r) => r.key.startsWith(prefix));

// Why a running pump lands no task at all, or null (DH-3147): an open lane it did not prepare, a failed release after its
// last landing, or a pump.lane it refuses. Its own open lane is a landing until it asks about it. `lane` is openLane's
// answer for the main checkout.
function openLaneStop(lane, requests) {
  if (lane?.unavailable) return `the lane in the main checkout cannot be read (${lane.unavailable})`;
  const id = lane && !lane.byPump ? lane.id : asksOf(requests, 'land:lane:')[0]?.key.slice('land:lane:'.length);
  return id ? `lane ${id} is open in the main checkout and the pump never touches it; hb lane status prints its next step there` : null;
}
function landingStop(size, manifest, requests) {
  if (asksOf(requests, 'release:hold').length) return `the release after its last landing failed; ${SHOWN}`;
  return size == null || laneSizeOk(size) ? null
    : `pump.lane in ${manifest} is ${JSON.stringify(size)}, not a whole number from 1 to ${LANE_MAX} (a pump started with --lane does not read it)`;
}

// What a pump that waits to hand over to a new version does instead of starting builds or landing (DH-3199).
const waitsToHandOver = ({ deadline, unmet }) => `the pump waits until ${deadline} to hand over to a new version, and starts and lands nothing meanwhile: ${unmet}`;

// What an actor's next step for a finished task (next-step.mjs, VERIFY) says first (DH-3136): the command of a stopped pump
// before the landing by hand, or that a running pump lands it. The facts beside `read` and `as` are pumpFacts' (brief.mjs).
// `yes` is the manifest's pump.landAfterYes; with a value the pump refuses it lands nothing. A task named by an open request
// of the pump is held, unless it only waits for the yes or for a dependency; one whose landing the pump leaves to its own
// coordinator keeps the landing by hand. Without that setting the pump still leaves out a task whose yes was taken back
// (DH-3170): `verifying` reads the rows of the tasks at VERIFY. With no pump, a lane that already holds a task goes on with
// its own next step (DH-3147). A pump that waits to hand over lands nothing and still holds its lock, so the line says what
// it waits for and names no landing by hand (DH-3199). Every other state and a private route keep the landing by hand, without a task whose yes to its
// reviewed commit was taken back: in place of it stands the command that gives the yes again (DH-3193).
export const LAND_NOW = 'for a task that has to land now:';
export function pumpFirst(lines, { read, yes = false, size, manifest, requests = [], lanes = {}, verifying = () => [], privateRoute, as }) {
  // New task scripts name the missing yes first, then the lane of its peers.
  // Older scripts still include this task in the landing command.
  const backId = /^the yes was taken back \(.*\): hb task land-yes ([\w-]+-\d+(?:\.\d+)*)@/.exec(lines[0])?.[1];
  const landingLines = backId ? lines.slice(1) : lines;
  const peers = /^hb (?:lane prep|deliver)((?: [\w-]+-\d+(?:\.\d+)*)+)/.exec(landingLines[0])?.[1].trim().split(' ');
  const ids = backId ? [backId, ...(peers ?? [])] : peers;
  if (!ids) return lines;
  const named = (list) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list.at(-1)}` : list[0]);
  let rows;
  const tasks = () => rows ??= verifying();
  const doubted = (of) => tasks().filter((t) => of.includes(t.id) && takenBack(t));
  // Without a matching ledger read keep the explicit instruction from the task script.
  if (backId && (!doubted(ids).some((t) => t.id === backId) || yes === null)) return [lines[0]];
  // `start` is the pump command that stands first where no pump runs.
  const byHand = (start) => {
    const back = doubted(ids), others = ids.filter((id) => !back.some((t) => t.id === id));
    if (!back.length) return start ? [start, LAND_NOW, ...lines] : lines;
    const landing = [`hb lane prep ${others.join(' ')}`, ...landingLines.slice(1)].join(', then ');
    const awaiting = start && yes === true && tasks().some((t) => others.includes(t.id) && t.landYes?.commit !== t.reviewedHead);
    return [[`the yes to landing ${named(back.map((t) => t.id))} was taken back, so ${back.length > 1 ? 'they are' : 'it is'} not to land until that is given again: ${yesCommand(back)}`,
      ...(others.length ? [`${named(others)} can land${awaiting ? " after the coordinator's yes" : ''}: ${start ? `${start}; ${LAND_NOW} ` : ''}${landing}`] : [])].join('; ')];
  };
  if (privateRoute) return byHand();
  const state = read?.pump?.state;
  if (state === 'stopped') {
    const open = [lanes.own, lanes.main].find((l) => l?.tasks?.some((t) => ids.includes(t)));
    const next = open?.next();
    return next ? [open === lanes.own ? next : `${next} (in the main checkout, where this lane is open)`] : byHand(landPump(as));
  }
  if (!['working', 'idle'].includes(state) || read.settings?.land !== true || typeof yes !== 'boolean') return byHand();
  if (read.pump.handoff) return [waitsToHandOver(read.pump.handoff)];
  const laneStop = openLaneStop(lanes.main, requests);
  if (!laneStop && asksOf(requests, 'roles:').some((r) => r.tasks.some((t) => ids.includes(t)))) return byHand();
  const stop = laneStop ?? landingStop(size, manifest, requests);
  if (stop) return [`the pump lands nothing now: ${stop}`];
  const asked = new Set(requests.filter((r) => !/^(?:land:yes|ready-wait):/.test(r.key)).flatMap((r) => r.tasks));
  const held = ids.filter((id) => asked.has(id)), unasked = ids.filter((id) => !asked.has(id));
  const back = yes || !unasked.length ? [] : doubted(unasked);
  const free = unasked.filter((id) => !back.some((t) => t.id === id));
  return [[
    ...(held.length ? [`the pump waits for a repair or a decision before it lands ${named(held)}; ${SHOWN}`] : []),
    ...(back.length ? [`the yes to landing ${named(back.map((t) => t.id))} was taken back, so the pump leaves ${back.length > 1 ? 'them' : 'it'} out until that is given again: ${yesCommand(back)}`] : []),
    ...(free.length ? [`the pump lands ${named(free)}${yes ? " after the coordinator's yes; hb brief lists each reviewed commit that still waits for one" : ''}`] : []),
    ...(held.length || back.length || yes ? [] : ['nothing to do by hand']),
  ].join('; ')];
}

// The tasks at VERIFY the pump's lane takes (DH-1665): highest priority first, ledger order within a priority, paused
// tasks, parents, tasks whose clone lacks the history that confirms their landing (historyFetch, DH-2740) and tasks whose yes
// was taken back (DH-3193) skipped, up to the lane size.
export function landingBatch(tasks, size) {
  const order = (t) => Number(t.ordinal ?? 1e9);
  return tasks.filter((t) => t.stage === 'VERIFY' && t.condition !== 'PAUSED' && !t.children?.length && !t.historyFetch && !takenBack(t))
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || order(a) - order(b) || (a.id < b.id ? -1 : 1))
    .slice(0, size).map((t) => t.id);
}

// A pump read (src/pump-monitor.mjs) of a pump that claims and starts READY builds itself: working or idle, with a
// recorded builds setting above 0. A stalled, quota-held, unavailable or stopped pump may not start them soon.
const pumpStartsBuilds = (read) => ['working', 'idle'].includes(read?.pump?.state)
  && typeof read.settings?.builds === 'number' && read.settings.builds > 0;

// Why no pump lands the finished tasks: none runs, or one runs that was started without --land (settings.land false).
// Null when a pump lands them or that is unknown: unknown settings, or a pump that is stalled, held or unavailable.
const noPumpLands = (read, privateRoute) => {
  const state = read?.pump?.state;
  if (state === 'stopped') return 'no pump runs';
  if (!['working', 'idle'].includes(state) || read.settings?.land !== false) return null;
  return `the pump is ${state} without landing${privateRoute ? '' : '; hb pump --land lands such tasks itself'}`;
};
// How long one finished task waits at VERIFY before the brief says to land it although more is being built (DH-1933), and
// how long an approved one waits for a build before that move is raised (DH-2944).
const LONG_WAIT = 2 * 3600 * 1000;

// The reason of the landing move for the tasks that wait at VERIFY, or null when they may go on waiting. Landing is due
// when it is the bottleneck, or when no pump lands and two tasks wait, one waits and nothing is being built, or one has
// waited LONG_WAIT (DH-2740).
function landingReason({ waiting, flow, tasks, size, pump, privateRoute, age }) {
  if (!waiting.length) return null;
  if (flow?.bottleneck) return `landing is the bottleneck: started ${flow.started.perDay}/day, landed ${flow.landed.perDay}/day, VERIFY ${flow.verify}; a lane takes up to ${size} (pump.lane)`;
  const why = noPumpLands(pump, privateRoute);
  if (!why) return null;
  const oldest = flow?.verifyWaits?.find((w) => waiting.includes(w.task));
  const built = tasks.some((t) => ['IMPLEMENTING', 'REVIEW'].includes(t.stage) && !t.children?.length);
  if (waiting.length < 2 && built && !(Date.parse(flow?.now) - Date.parse(oldest?.since) >= LONG_WAIT)) return null;
  return `${oldest ? `${oldest.task} has waited ${age(oldest.since) ?? `since ${oldest.since}`}` : `${plural(waiting.length, 'task')} wait${waiting.length === 1 ? 's' : ''}`} at VERIFY and ${why}`;
}

// What holds every build start now, as { text, guide }, or null: a route hold of the build workflow in the pump's status, or
// the usage limit of an account a build runs on. A pump at that limit starts no build although it still reads as idle or
// working, so `quotaStop` counts beside a pump that is up too.
function buildHold(read, quotaStop, now) {
  const hold = read?.pump?.holds?.find((h) => (!h.workflow || currentWorkflow(h.workflow) === 'hornbook-task') && !(Date.parse(h.until) <= now));
  if (hold?.until) return { text: `the route ${hold.route} is held until ${hold.until}`, guide: 'models#subscription-reset' };
  if (hold) return { text: `the route ${hold.route} is held until somebody clears it (as the pump last read it${read.lastCycleAt ? ` at ${read.lastCycleAt}` : ''})`, guide: 'runs#provider-credits-stops' };
  return quotaStop ? { text: `${quotaStop.account}, the account builds use${quotaStop.profile ? ` with the profile ${quotaStop.profile}` : ''}, is at its usage limit until ${quotaStop.reset}`, guide: 'models#subscription-reset' } : null;
}

// A pump that starts builds itself unless something holds them.
export const pumpUp = (read) => ['working', 'idle', 'quota-held'].includes(read?.pump?.state) && read.settings?.builds > 0;

const whyNoBuilds = (read) => {
  const state = read?.pump?.state;
  if (state === 'stopped') return 'no pump runs';
  if (['stalled', 'quota-held'].includes(state)) return `the pump is ${state}`;
  if (pumpUp(read)) return `the pump is ${state} but its builds are held`;
  return ['working', 'idle'].includes(state) && read.settings?.builds === 0 ? `the pump is ${state} without build places` : 'no pump is known to start builds';
};

// The build move while a task that can be built now has waited LONG_WAIT since its approval and no pump starts builds, else
// null (DH-2944). A pump held only on other work still starts builds. One that waits to hand over starts none whatever is
// held, and the move at the end of the ranking says so (DH-3199).
function waitingBuildMove({ parallel, tasks, flow, pump, quotaStop, who, age }) {
  const now = Date.parse(flow?.now);
  const [oldest] = (tasks ?? []).filter((t) => parallel.includes(t.id) && now - Date.parse(t.stageSince) >= LONG_WAIT)
    .sort((a, b) => Date.parse(a.stageSince) - Date.parse(b.stageSince));
  if (!oldest) return null;
  const hold = buildHold(pump, quotaStop, now);
  if (pumpUp(pump) && (!hold || pump.pump.handoff)) return null;
  const waited = `${oldest.id} has waited ${age(oldest.stageSince) ?? `since ${oldest.stageSince}`} for a build and ${whyNoBuilds(pump)}`;
  const count = plural(parallel.length, 'build');
  if (hold) return { action: `leave ${count} waiting until the hold ends`, reason: `${waited}; ${hold.text}`, command: `hb guide ${hold.guide}` };
  const reason = `${waited}; ${plural(parallel.length, 'READY task')} can be built together now (${parallel.join(', ')})`;
  // Only one pump runs per project, so beside one that is up or unknown the builds are claimed by hand. The pump command is
  // the one a private route supports too; landing stays the coordinator's choice.
  return pump?.pump?.state === 'stopped' ? { action: `start the pump for ${count}`, reason, command: privatePump(null, who).command }
    : { action: `start ${count}`, reason, command: `hb task next --parallel ${parallel.length}` };
}

// The command the brief prints as the task's next action (the `you` part), else the PO's approval line.
const approvalCommand = (id, you, summary) => (you?.next?.task === id && you.next.lines?.find((l) => l.startsWith('hb ')))
  || `hb task ready ${id} --channel "${summary ? CHANNEL_SUMMARY : "<the PO's words and where they said them>"}" --as <po>`;

// The landing move while no pump runs and the route lets a pump land (DH-3132): start one. It builds too, so it covers the
// `parallel` tasks that can be built now, or names what holds them; the landing by hand stays named for an urgent task.
function startPumpMove({ waiting, ids, reason, parallel, hold, who }) {
  const builds = plural(parallel.length, 'build');
  return {
    action: `start the pump to land ${plural(waiting.length, 'task')}${parallel.length && !hold ? ` and start ${builds}` : ''}`,
    reason: [reason, ...(/no pump runs$/.test(reason) ? [] : ['no pump runs']),
      ...(!parallel.length ? [] : hold ? [`${builds} wait${parallel.length === 1 ? 's' : ''} until the hold ends: ${hold.text} (hb guide ${hold.guide})`]
        : [`${plural(parallel.length, 'READY task')} can be built together now (${parallel.join(', ')})`]),
      `for a task that has to land now: hb lane prep ${ids.join(' ')}`].join('; '),
    command: landPump(who),
  };
}

// Every applicable move in the Scope order: landing when it is due (landingReason; with no pump running, startPumpMove,
// which takes the place of both build moves), READY builds that have waited too long
// while no pump starts them (waitingBuildMove), runs to record (oldest first),
// groomed tasks waiting for hb task split (DH-1909), fast-lane offers (DH-2401), tasks waiting only for PO approval, then
// READY builds; while a pump starts builds (`pump`, briefMonitor's read), the build move says the pump starts them and
// offers the watch (DH-1919), or what the pump waits for while it hands over to a new version (DH-3199).
// `quotaStop` is the usage limit that stops a build's launch, or null. `runs` are the live runs; `age(since)` says how
// long a run or task waits, or null.
export function rankMoves({ flow, runs, toRecord, backlog, tasks, lane, laneSetting, you, as, pump, launchBlock, quotaStop = null, privateRoute = false, checksNone = false } = {}, { age = () => null } = {}) {
  const who = as ?? '<you>';
  const moves = [];
  const parallel = Array.isArray(backlog?.plan?.parallel) ? backlog.plan.parallel : [];
  let startsPump = false;
  // DH-2197: while the pump's workflow plugin refusal is the newest launch outcome, nothing else can start.
  if (launchBlock?.launchBlocked === 'sign-in') {
    moves.push({ action: 'sign in to the AI program the pump needs',
      reason: `the pump's ${launchBlock.workflow ?? 'start'}${launchBlock.task ? ` of ${launchBlock.task}` : ''} was refused ${launchBlock.at ?? ''}: the program is signed out, so the pump claims and starts nothing until its check, repeated each cycle, passes`,
      command: signInCommand(launchBlock.text) });
  } else if (launchBlock && pluginListTimedOut(launchBlock.text)) {
    // DH-2216: a list that only timed out is a busy machine; the pump checks again each cycle and resumes by itself.
    moves.push({ action: 'let the pump retry the workflow plugin check',
      reason: `the pump's ${launchBlock.workflow ?? 'start'}${launchBlock.task ? ` of ${launchBlock.task}` : ''} was refused ${launchBlock.at ?? ''}: the Claude Code plugin list only timed out, so it claims and starts nothing until its check, repeated each cycle, passes`,
      command: `hb watch --all --as ${who}` });
  } else if (launchBlock) {
    const checkout = refusalCheckout(launchBlock.text);
    moves.push({ action: "accept Claude Code's workspace trust in the main checkout",
      reason: `the pump's ${launchBlock.workflow ?? 'start'}${launchBlock.task ? ` of ${launchBlock.task}` : ''} was refused ${launchBlock.at ?? ''}: workflow plugins are not ready, so it claims and starts nothing; do the Claude Code step hb trust prints there, or commit and push the plugin folders the refusal names`,
      command: `hb trust ${checkout ? shellFolder(checkout) : '<main checkout>'}` });
  }
  // A lane already open is finished first (hb lane status); prep would be refused. A task with a live run is being landed
  // or worked on already. The waiting tasks are counted before the lane size cuts the batch.
  if (!lane?.lane && Array.isArray(tasks)) {
    const live = new Set(entries(runs).map((r) => r.task));
    const size = laneSize(laneSetting);
    const waiting = landingBatch(tasks.filter((t) => !live.has(t.id)), Infinity);
    // Without a check no lane lands, by hand or by the pump, so the move is the check that is missing (DH-2874).
    if (checksNone && waiting.length) moves.push({ action: 'add a check', reason: `${plural(waiting.length, 'task')} ${waiting.length === 1 ? 'waits' : 'wait'} at VERIFY; ${NO_CHECK_FINISHED}`, command: 'hb build --bump patch' });
    const reason = !checksNone && landingReason({ waiting, flow, tasks, size, pump, privateRoute, age });
    const ids = waiting.slice(0, size);
    startsPump = Boolean(reason) && pump?.pump?.state === 'stopped' && !privateRoute;
    if (startsPump) moves.push(startPumpMove({ waiting, ids, reason, parallel, hold: buildHold(pump, quotaStop, Date.parse(flow?.now)), who }));
    else if (reason) moves.push({ action: `land ${plural(ids.length, 'task')} at VERIFY in one lane`, reason, command: `hb lane prep ${ids.join(' ')}` });
  }
  const waitingBuild = !startsPump && waitingBuildMove({ parallel, tasks, flow, pump, quotaStop, who, age });
  if (waitingBuild) moves.push(waitingBuild);
  const time = (e) => { const t = Date.parse(e.since); return Number.isFinite(t) ? t : Infinity; };
  const finished = entries(toRecord).filter((e) => e.kind === 'run').sort((a, b) => time(a) - time(b));
  for (const r of finished) {
    const waited = age(r.since);
    moves.push({ action: `record run ${String(r.run).slice(0, 8)} of ${r.task ?? 'no task'}`,
      reason: `${plural(finished.length, 'finished run')} wait${finished.length === 1 ? 's' : ''} to be recorded; this ${r.workflow} run ended ${r.status}${waited ? ` ${waited} ago` : ''}`,
      command: `hb run --check ${r.run} --as ${who}` });
  }
  const decisions = Array.isArray(backlog?.decisions) ? backlog.decisions : [];
  const splits = decisions.filter((d) => d.kind === 'split');
  for (const d of splits) {
    moves.push({ action: `split ${d.task} into its ${d.count} children`,
      reason: `groom run ${String(d.run).slice(0, 8)} of ${d.task} left ${plural(d.count, 'child draft')}; nothing moves until the children exist, ${plural(splits.length, 'task')} wait${splits.length === 1 ? 's' : ''} so`,
      command: `hb task split ${d.task} --run ${d.run} --as ${who}` });
  }
  // DH-2401: the pump grooms no task the fast lane is offered to until the coordinator answers.
  const offers = decisions.filter((d) => d.kind === 'fast-lane');
  for (const d of offers) {
    moves.push({ action: `answer the fast-lane offer for ${d.task}`,
      reason: `the pump skips the groom of ${d.task} until the coordinator inspects its offer, ${plural(offers.length, 'task')} wait${offers.length === 1 ? 's' : ''} so; ${LANE_QUESTION}: hb task fast-lane ${d.task} --full --as ${who}`,
      command: `hb task fast-lane ${d.task} --attest observable --as ${who}` });
  }
  const approvals = decisions.filter((d) => d.kind === 'po-approval');
  for (const [i, d] of approvals.entries()) {
    moves.push({ action: `approve ${d.task} READY`,
      reason: `${d.task} is groomed and waits only for PO approval, ${i + 1} of ${approvals.length} such tasks`,
      command: approvalCommand(d.task, you, backlog?.settings?.keepQuotes?.value === false) });
  }
  if (waitingBuild || startsPump) return moves;
  if (parallel.length && pumpStartsBuilds(pump) && pump.pump.handoff) {
    moves.push({ action: `leave ${plural(parallel.length, 'build')} waiting until the pump has handed over`,
      reason: `${plural(parallel.length, 'READY task')} can be built together now (${parallel.join(', ')}); ${waitsToHandOver(pump.pump.handoff)}`,
      command: 'hb monitor status' });
  } else if (parallel.length && pumpStartsBuilds(pump)) {
    moves.push({ action: `let the pump start ${plural(parallel.length, 'build')}`,
      reason: `${plural(parallel.length, 'READY task')} can be built together now (${parallel.join(', ')}); the pump is ${pump.pump.state} with ${plural(pump.settings.builds, 'build place')} and claims and starts them itself`,
      command: `hb watch --all --as ${who}` });
  } else if (parallel.length) {
    const claims = Array.isArray(backlog.claims) ? backlog.claims.length : 0;
    moves.push({ action: `start ${plural(parallel.length, 'build')}`,
      reason: `${plural(parallel.length, 'READY task')} can be built together now (${parallel.join(', ')}); ${plural(claims, 'claim')} in flight`,
      command: `hb task next --parallel ${parallel.length}` });
  }
  return moves;
}

// The pump's refusal row for workflow plugins (DH-2197) or a sign-in (DH-3065) while no run launch row or pump resume row (DH-2216) follows it in
// runs.jsonl, else null.
export function pluginRefusal(rows) {
  let found = null;
  for (const row of rows ?? []) {
    if (['workflow-plugins', 'sign-in'].includes(row?.launchBlocked) && typeof row.text === 'string') found = row;
    else if ((typeof row?.launch === 'string' && typeof row.run === 'string') || (found && row?.launchResumed === found.launchBlocked)) found = null;
  }
  return found;
}

export const nextMoves = (parts, options) => rankMoves(parts, options).slice(0, MAX);

// The brief's section: one numbered line per move, or one line when there is none.
export function movesLines(moves) {
  if (moves?.unavailable) return [`Best next moves: unavailable: ${moves.unavailable}`];
  if (!moves.length) return ['Best next moves: none'];
  return ['Best next moves', ...moves.map((m, i) => `  ${i + 1}. ${m.action} (${m.reason}): ${m.command}`)];
}
