// DH-1606: the hand-over of every pump, with a cycle limit or without (DH-3195). On a release or hb change the pump
// keeps its lock and waits until its successor would pass the CLI's own gates, then writes its last status, releases the
// lock and starts one successor that refuses a mismatched release, hb or session before it takes the lock. It only reads
// orientation; it never marks.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { hbId, releaseOrder, thisHb } from './changes.mjs';
import { activeDrift } from './host.mjs';
import { printedArg, readActive } from './project.mjs';
import { pumpLimitArgs } from './pump.mjs';
import { probePump } from './pump-monitor.mjs';
import { causeOf } from './pump-route.mjs';
import { observePump, readPumpStatus } from './pump-status.mjs';
import { runRoute } from './release-target.mjs';
import { activatedAt, actorOriented, integrationBranch, orientation, pendingIntegrationRelease } from './session.mjs';
import { ownCheckout } from './source-release.mjs';

// A pump's line on its terminal or in its log.
export const sayTimed = (line) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

export const CHECK_MS = 15000;
export const DEADLINE_MS = 60 * 60000;
export const TAKEOVER_CHECK_MS = 5000;
export const TAKEOVER_MS = 2 * 60000;

// The agent session as --carry-session writes it, and back: `<pid>:<start>` or `pseudo`; null for none.
export const sessionArg = (session) => (session?.pseudo ? 'pseudo' : session?.pid ? `${session.pid}:${session.start}` : null);
export function parseSession(text) {
  if (text === 'pseudo') return { pseudo: true };
  const m = /^(\d+):(\d+)$/.exec(String(text));
  if (!m) throw new Error(`--carry-session takes <pid>:<start> or pseudo, not "${text}"`);
  return { pid: Number(m[1]), start: m[2] };
}

// The readers the safety checks use, each replaceable by a test.
const readersOf = (r = {}) => ({
  readActive, own: ownCheckout, me: thisHb, orient: orientation, actorOriented, env: process.env, route: runRoute,
  pending: (project, release, me, route) => pendingIntegrationRelease(project, integrationBranch(project, r.env ?? process.env), release, me, route),
  ...r,
});

// Why the carried session's orientation gate would refuse on the active release, as bin/hb.mjs asks it; null if not, or
// when a live agent session of the pump's actor has run hb start on it since its activation (DH-2272).
function sessionRefusal(project, carried, active, me, r, actor) {
  if (!carried) return null;
  const hb = hbId(me);
  const activated = activatedAt(active);
  const check = r.orient({ project, release: active.release, activated, hb, reads: false, session: carried, env: r.env });
  if (!check.refuse) return null;
  if (actor && r.actorOriented({ project, release: active.release, hb, actor, activated, env: r.env })) return null;
  return actor ? `neither the agent session ${sessionArg(carried)} that started this pump nor a current agent session of ${actor} has run hb start on ${active.release} with hb ${hb}`
    : `the agent session ${sessionArg(carried)} that started this pump has not run hb start on ${active.release} with hb ${hb}`;
}

// Whether a successor would start: { unmet } naming the first condition that does not hold, or { active }, each with the
// hb on disk as `me` once it was read. It asks what the successor's own start asks (releaseGate, admitPump and
// hostRelease), at the same place, and one thing more: in hb's own checkout the hb on disk must have built or activated
// the release, although a start by hand passes there with a newer hb.
export function successorSafety(project, carried, readers, actor) {
  const r = readersOf(readers);
  let active;
  try { active = r.readActive(project); } catch (e) { return { unmet: `the active release cannot be read (${e.message.split('\n')[0]})` }; }
  if (!active?.release) return { unmet: 'the project has no readable active release' };
  const me = r.me();
  const unmet = (why) => ({ unmet: why, me });
  if (!me.fingerprint) return unmet('the hb on disk cannot be read'); // its checkout may be changing just now
  let route;
  try { route = r.route(project); } catch (e) { return unmet(`the workflow route cannot be verified (${causeOf(e)})`); }
  const order = releaseOrder(me, active);
  if (order === 'newer') {
    let pending;
    try { pending = r.pending(project, active.release, me, route); } catch (e) { return unmet(`the integration branch's release cannot be read (${e.message.split('\n')[0]})`); }
    if (pending) return unmet(`release ${pending.release} on ${pending.name} is not yet in this checkout, which is at ${active.release}`);
  }
  // In another project the release gate lets a newer shared hb pass, and refuses an older one.
  if (order !== 'same' && r.own(project)) return unmet(`the active release ${active.release} was neither built nor activated by the hb on disk ${hbId(me)}`);
  if (order === 'older') return unmet(`the hb on disk ${hbId(me)} is older than the hb that built the active release ${active.release}`);
  if (route.key && activeDrift(project)) return unmet(`the activation of ${active.release} is not committed here, and ${route.alias} needs it committed; git status lists its files`);
  const refused = sessionRefusal(project, carried, active, me, r, actor);
  return refused ? unmet(refused) : { active, me };
}

// The successor's fence, before its lock: throws one line when the release, hb or carried session is not as expected.
export function fenceSuccessor(project, { expectRelease, expectHb, carried, actor }, readers) {
  if (expectRelease === undefined && expectHb === undefined && !carried) return;
  const r = readersOf(readers);
  let active = null;
  try { active = r.readActive(project); } catch { /* unreadable: no release */ }
  const release = active?.release ?? null;
  if (expectRelease !== undefined && expectRelease !== release) throw new Error(`the pump hand-over expected release ${expectRelease}, but the active release is ${release ?? 'unreadable'}; no pump started`);
  const me = r.me();
  if (expectHb !== undefined && expectHb !== me.fingerprint) throw new Error(`the pump hand-over expected hb ${expectHb}, but the hb on disk is ${me.fingerprint ?? 'unreadable'}; no pump started`);
  const refused = release && sessionRefusal(project, carried, active, me, r, actor);
  if (refused) throw new Error(`${refused}; no pump started`);
}

// The options a pump goes on with: its own, and the cycles left, or --continuous for a pump with no limit.
const goOnArgs = (project, { actor, builds, grooms, total, economy, profile, cycles, land, lane }) => ['pump', '--as', actor, ...pumpLimitArgs({ builds, grooms, economy }),
  ...(Number.isFinite(cycles) ? ['--cycles', String(cycles)] : ['--continuous']),
  ...(total === undefined ? [] : ['--total', String(total)]), ...(profile === undefined ? [] : ['--profile', profile]), ...(land ? ['--land'] : []), ...(lane === undefined ? [] : ['--lane', String(lane)]), '--project', project];

// The command with which a person starts this pump again.
const restartCommand = (project, args, platform) => ['hb', ...goOnArgs(project, args), '--detach'].map((arg) => printedArg(arg, platform)).join(' ');

// Starts `hb pump` on the hb now on disk, with what it must find there, and answers the child once it runs; a start that
// fails is thrown. Its words go where this pump's go. On Windows a child ends with its parent unless it is detached; on
// other systems it stays in this process group, so that one Ctrl+C still ends it.
export async function startSuccessor(project, { expectRelease, expectHb, carried, ...args }, start = (cmd, argv, options) => spawn(cmd, argv, { ...options, windowsHide: true }), platform = process.platform) {
  const child = start(process.execPath, [process.argv[1], ...goOnArgs(project, args),
    ...(expectRelease === undefined ? [] : ['--expect-release', expectRelease]), ...(expectHb === undefined ? [] : ['--expect-hb', expectHb]),
    ...(sessionArg(carried) ? ['--carry-session', sessionArg(carried)] : [])], { stdio: 'inherit', ...(platform === 'win32' && { detached: true }) });
  await once(child, 'spawn'); // rejects with the child's `error` (spawn ENOENT)
  child.unref();
  return child;
}

// DH-1607: after the release and the one spawn, whether the spawned child took over: one line, printed and never written,
// since the status file now belongs to whoever holds the lock. Proof (DH-2204) is the lock answering with the child's pid
// or the status naming the child's pid, whatever its release or phase: only the lock holder writes the status, and the
// child's fence refused a wrong release before its lock, so a child too busy to answer the probe still counts, and so
// does one that took over and has already ended well, as a pump with one cycle left may. The child's exit, another pid
// answering the lock or TAKEOVER_MS end it.
async function takeover(project, child, { say, needs, clock, sleep, probe, readStatus }) {
  const deadline = clock() + TAKEOVER_MS;
  const pid = child.pid;
  let exited = child.exitCode ?? child.signalCode ?? null;
  child.once?.('exit', (code, signal) => { exited = code ?? signal; });
  for (;;) {
    // Read first: what the lock and the status say below is then no older than the exit.
    const ended = exited;
    const how = ended !== null && `exited (${typeof ended === 'number' ? 'exit code' : 'signal'} ${ended})`;
    const holder = await probe(project);
    const took = holder?.pid === pid || readStatus(project)?.pid === pid;
    if (holder && !(holder instanceof Error) && holder.pid !== null && holder.pid !== pid) {
      return needs(`pump ${holder.pid} holds the project's pump lock, not the successor pump ${pid} this pump started${how ? `, which ${how}` : ''}`);
    }
    if (took && !ended) return say(`handed over to pump ${pid}`);
    if (how) return needs(`the successor pump ${pid} ${how} ${took ? 'right after' : 'before'} it took over`);
    if (clock() >= deadline) return needs(`the successor pump ${pid} did not take over within ${TAKEOVER_MS / 60000} minutes`);
    await sleep(TAKEOVER_CHECK_MS);
  }
}

// The hand-over. held: { write, end } from observePump, with the lock still held; spawn(args) starts the successor and
// answers its child process. Waits, rechecking every CHECK_MS, until the successor is safe or DEADLINE_MS has passed, and
// hands over only to an hb that two looks in a row found, since one in the middle of its update can be read too. Both
// looks must find the same code (fingerprint) and the same of everything else a release takes from hb (source). It ends
// the status either way before the lock's release: `handoff` and one successor, or `handoff-refused` and none. After
// a spawn it checks the takeover (probe and readStatus replace the lock probe and status reader for tests). Each way to
// end without a successor says one NEEDS COORDINATOR line with the reason and the command that starts this pump again.
async function handOver(project, args, held, {
  carried = null, say, spawn, platform, clock = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), probe = probePump, readStatus = readPumpStatus, ...readers
} = {}) {
  const deadline = clock() + DEADLINE_MS;
  const needs = (why) => say(`NEEDS COORDINATOR: ${why}. This pump does not try again. Start it again with this command, which starts nothing if a pump runs by then: ${restartCommand(project, args, platform)}`);
  let ended = false, said = null, hb = null;
  try {
    for (;;) {
      const safe = successorSafety(project, carried, readers, args.actor);
      const before = hb;
      hb = safe.me?.fingerprint ? `${safe.me.fingerprint} ${safe.me.source}` : null;
      if (!safe.unmet && hb !== before) {
        if (!before) { await sleep(TAKEOVER_CHECK_MS); continue; }
        safe.unmet = 'the hb on disk changed between two looks; its update may not be finished';
      }
      if (!safe.unmet) {
        const expect = { expectRelease: safe.active.release, expectHb: safe.me.fingerprint };
        ended = true;
        await held.end({ phase: 'handoff', endedReason: 'handoff', unmet: null, ...expect });
        let child;
        try { child = await spawn({ ...args, ...expect, carried }); } catch (e) { return needs(`the successor pump could not be started (${e.message})`); }
        return await takeover(project, child, { say, needs, clock, sleep, probe, readStatus });
      }
      if (clock() >= deadline) {
        ended = true;
        await held.end({ phase: 'ended', endedReason: 'handoff-refused', unmet: safe.unmet });
        return needs(`the pump ended without a successor after ${DEADLINE_MS / 60000} minutes: ${safe.unmet}`);
      }
      if (safe.unmet !== said) {
        said = safe.unmet;
        held.write({ phase: 'handoff-waiting', unmet: safe.unmet, deadline: new Date(deadline).toISOString() });
        say(`the pump waits to hand over until ${new Date(deadline).toISOString()}: ${safe.unmet}`);
      }
      await sleep(CHECK_MS);
    }
  } finally {
    if (!ended) await held.end({ phase: 'ended', endedReason: 'error' });
  }
}

// Runs observePump with this hand-over. Same options as observePump, less handOver; start and platform: the successor's
// spawn and system; handoff: the hand-over's clock, sleep and readers, for tests.
export const observeHandingOver = (project, actor, { start, platform, carried = null, handoff, ...options }, say) => observePump(project, actor, {
  ...options, handOver: (args, held) => handOver(project, args, held, { ...handoff, carried, say, platform, spawn: (a) => startSuccessor(project, a, start, platform) }),
});

// hb pump with a cycle limit. Same arguments and result as observePump; expectRelease and expectHb: what a successor
// must find before it takes the lock. It carries no agent session, so it waits for no hb start (DH-3195).
export async function limitedPump(project, actor, { say = sayTimed, expectRelease, expectHb, ...options } = {}) {
  fenceSuccessor(project, { expectRelease, expectHb, actor }, options.handoff);
  return observeHandingOver(project, actor, { ...options, say }, say);
}
