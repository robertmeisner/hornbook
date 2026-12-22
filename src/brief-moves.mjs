// hb brief's Best next moves (DH-1759): at most three ranked moves, each with the numbers it rests on and the command to
// run, from parts the brief already reads. Pure: brief.mjs passes the parts in; the brief only prints the commands.
import { priorityRank } from '../components/backlog/lib/groom.mjs';
import { shellFolder } from './claude-config.mjs';
import { pluginListTimedOut, refusalCheckout } from './workflow-plugins.mjs';

const MAX = 3;
// The pump's lane size when pump.lane is unset (src/pump.mjs LANE and LANE_MAX, DH-1725); a value the pump refuses
// shows the default here too, since the pump's own warning names the bad setting.
const LANE = 5;
const laneSize = (setting) => (Number.isInteger(setting) && setting >= 1 && setting <= 30 ? setting : LANE);
const entries = (part) => (Array.isArray(part) ? part : Array.isArray(part?.entries) ? part.entries : []);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The pump commands a private route supports, and the landing steps that stay with the coordinator there.
export const privatePump = (alias, actor = '<host:name>') => ({
  route: alias, command: `hb pump --as ${actor} --detach`, once: `hb pump --as ${actor} --once`,
  landing: ['hb lane prep <tasks>', 'hb lane check', `hb lane land --as ${actor}`],
});
export const privatePumpLine = (p) => `pump on the private route ${p.route}: ${p.command} keeps builds and grooms going up to its cycle limit; ${p.once} tries one cycle; landing is by hand: ${p.landing.join(', then ')}`;

// The tasks at VERIFY the pump's lane takes (DH-1665): highest priority first, ledger order within a priority, paused
// tasks and parents skipped, up to the lane size.
export function landingBatch(tasks, size) {
  const order = (t) => Number(t.ordinal ?? 1e9);
  return tasks.filter((t) => t.stage === 'VERIFY' && t.condition !== 'PAUSED' && !t.children?.length)
    .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || order(a) - order(b) || (a.id < b.id ? -1 : 1))
    .slice(0, size).map((t) => t.id);
}

// A pump read (src/pump-monitor.mjs) of a pump that claims and starts READY builds itself: working or idle, with a
// recorded builds setting above 0. A stalled, quota-held, unavailable or stopped pump may not start them soon.
const pumpStartsBuilds = (read) => ['working', 'idle'].includes(read?.pump?.state)
  && typeof read.settings?.builds === 'number' && read.settings.builds > 0;

// A pump read of a pump that runs but was started without --land (settings.land false), so it leaves VERIFY alone;
// unknown settings or a pump that is not working or idle get no move.
const pumpRunsWithoutLanding = (read) => ['working', 'idle'].includes(read?.pump?.state) && read.settings?.land === false;
// How long the oldest finished task waits at VERIFY before the brief says to land it (DH-1933).
const VERIFY_WAIT = 2 * 3600 * 1000;

// The command the brief prints as the task's next action (the `you` part), else the PO's approval line.
const approvalCommand = (id, you) => (you?.next?.task === id && you.next.lines?.find((l) => l.startsWith('hb ')))
  || `hb task ready ${id} --channel "<the PO's words and where they said them>" --as <po>`;

// Every applicable move in the Scope order: landing when it is the bottleneck or when a pump that does not land has
// left a task at VERIFY 2 hours or more (DH-1933), runs to record (oldest first), groomed tasks waiting for hb task
// split (DH-1909), fast-lane offers (DH-2401), tasks waiting only for PO approval, then READY builds; while a pump starts builds (`pump`,
// briefMonitor's read), the build move says the pump starts them and offers the watch (DH-1919).
// `age(since)` says how long a run or task waits, or null.
export function rankMoves({ flow, toRecord, backlog, tasks, lane, laneSetting, you, as, pump, launchBlock, privateRoute = false } = {}, { age = () => null } = {}) {
  const who = as ?? '<you>';
  const moves = [];
  // DH-2197: while the pump's workflow plugin refusal is the newest launch outcome, nothing else can start.
  if (launchBlock && pluginListTimedOut(launchBlock.text)) {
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
  // A lane already open is finished first (hb lane status); prep would be refused.
  if (flow?.bottleneck && !lane?.lane && Array.isArray(tasks)) {
    const size = laneSize(laneSetting);
    const ids = landingBatch(tasks, size);
    if (ids.length) {
      moves.push({ action: `land ${plural(ids.length, 'task')} at VERIFY in one lane`,
        reason: `landing is the bottleneck: started ${flow.started.perDay}/day, landed ${flow.landed.perDay}/day, VERIFY ${flow.verify}; a lane takes up to ${size} (pump.lane)`,
        command: `hb lane prep ${ids.join(' ')}` });
    }
  }
  // DH-1933: a running pump that does not land leaves finished tasks at VERIFY; past VERIFY_WAIT the batch is landed.
  const since = flow?.oldestVerify?.since;
  if (!moves.length && !lane?.lane && Array.isArray(tasks) && pumpRunsWithoutLanding(pump)
    && Date.parse(flow.now) - Date.parse(since) >= VERIFY_WAIT) {
    const ids = landingBatch(tasks, laneSize(laneSetting));
    const waited = age(since);
    if (ids.length) {
      moves.push({ action: `land ${plural(ids.length, 'task')} at VERIFY in one lane`,
        reason: `${flow.oldestVerify.task} has waited ${waited ?? since} at VERIFY and the pump is ${pump.pump.state} without landing${privateRoute ? '' : '; hb pump --land lands such tasks itself'}`,
        command: `hb lane prep ${ids.join(' ')}` });
    }
  }
  const time = (e) => { const t = Date.parse(e.since); return Number.isFinite(t) ? t : Infinity; };
  const runs = entries(toRecord).filter((e) => e.kind === 'run').sort((a, b) => time(a) - time(b));
  for (const r of runs) {
    const waited = age(r.since);
    moves.push({ action: `record run ${String(r.run).slice(0, 8)} of ${r.task ?? 'no task'}`,
      reason: `${plural(runs.length, 'finished run')} wait${runs.length === 1 ? 's' : ''} to be recorded; this ${r.workflow} run ended ${r.status}${waited ? ` ${waited} ago` : ''}`,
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
      reason: `the pump skips the groom of ${d.task} until the coordinator inspects its offer, ${plural(offers.length, 'task')} wait${offers.length === 1 ? 's' : ''} so; to take the full route instead: hb task fast-lane ${d.task} --full --as ${who}`,
      command: `hb task fast-lane ${d.task} --attest observable --as ${who}` });
  }
  const approvals = decisions.filter((d) => d.kind === 'po-approval');
  for (const [i, d] of approvals.entries()) {
    moves.push({ action: `approve ${d.task} READY`,
      reason: `${d.task} is groomed and waits only for PO approval, ${i + 1} of ${approvals.length} such tasks`,
      command: approvalCommand(d.task, you) });
  }
  const parallel = Array.isArray(backlog?.plan?.parallel) ? backlog.plan.parallel : [];
  if (parallel.length && pumpStartsBuilds(pump)) {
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

// The pump's workflow plugin refusal row (DH-2197) while no run launch row or pump resume row (DH-2216) follows it in
// runs.jsonl, else null.
export function pluginRefusal(rows) {
  let found = null;
  for (const row of rows ?? []) {
    if (row?.launchBlocked === 'workflow-plugins' && typeof row.text === 'string') found = row;
    else if ((typeof row?.launch === 'string' && typeof row.run === 'string') || row?.launchResumed === 'workflow-plugins') found = null;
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
