// DH-1606: a continuous pump's hand-over. On a release or hb change the pump keeps its lock and waits until its
// successor would pass the CLI's own gates, then writes its last status, releases the lock and starts one successor
// that refuses a mismatched release, hb or session before it takes the lock. It only reads orientation; it never marks.
import { hbId, releaseOrder, thisHb } from './changes.mjs';
import { readActive } from './project.mjs';
import { probePump } from './pump-monitor.mjs';
import { readPumpStatus } from './pump-status.mjs';
import { activatedAt, actorOriented, integrationBranch, orientation, pendingIntegrationRelease } from './session.mjs';
import { ownCheckout } from './source-release.mjs';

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
  readActive, own: ownCheckout, me: thisHb, orient: orientation, actorOriented, env: process.env,
  pending: (project, release, me) => pendingIntegrationRelease(project, integrationBranch(project, r.env ?? process.env), release, me),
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

// Whether a successor would start: { unmet } naming the first condition that does not hold, or { active, me }.
export function successorSafety(project, carried, readers, actor) {
  const r = readersOf(readers);
  let active;
  try { active = r.readActive(project); } catch (e) { return { unmet: `the active release cannot be read (${e.message.split('\n')[0]})` }; }
  if (!active?.release) return { unmet: 'the project has no readable active release' };
  const me = r.me();
  let pending;
  try { pending = r.pending(project, active.release, me); } catch (e) { return { unmet: `the integration branch's release cannot be read (${e.message.split('\n')[0]})` }; }
  if (pending) return { unmet: `release ${pending.release} on ${pending.name} is not yet in this checkout, which is at ${active.release}` };
  // In another project a newer shared hb is left to the successor's ordinary release gate.
  if (r.own(project) && releaseOrder(me, active) !== 'same') {
    return { unmet: `the active release ${active.release} was neither built nor activated by the hb on disk ${hbId(me)}` };
  }
  const refused = sessionRefusal(project, carried, active, me, r, actor);
  return refused ? { unmet: refused } : { active, me };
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

// DH-1607: after the release and the one spawn, whether the spawned child took over: one line, printed and never written,
// since the status file now belongs to whoever holds the lock. Proof (DH-2204) is the lock answering with the child's pid
// or the status naming the child's pid, whatever its release or phase: only the lock holder writes the status, and the
// child's fence refused a wrong release before its lock, so a child too busy to answer the probe still counts. The
// child's exit, another pid answering the lock or TAKEOVER_MS end it.
async function takeover(project, child, { say, clock, sleep, probe, readStatus }) {
  const deadline = clock() + TAKEOVER_MS;
  const pid = child.pid;
  let exited = child.exitCode ?? child.signalCode ?? null;
  child.once?.('exit', (code, signal) => { exited = code ?? signal; });
  const needs = (why) => say(`NEEDS COORDINATOR: ${why}; this pump does not try again, so check hb monitor and start hb pump --continuous if no pump runs`);
  for (;;) {
    if (exited !== null) return needs(`the successor pump ${pid} exited (exit code ${exited}) before it took over`);
    const holder = await probe(project);
    if (holder && !(holder instanceof Error) && holder.pid !== null && holder.pid !== pid) {
      return needs(`pump ${holder.pid} holds the project's pump lock, not the successor pump ${pid} this pump started`);
    }
    if (holder?.pid === pid || readStatus(project)?.pid === pid) return say(`handed over to pump ${pid}`);
    if (clock() >= deadline) return needs(`the successor pump ${pid} did not take over within ${TAKEOVER_MS / 60000} minutes`);
    await sleep(TAKEOVER_CHECK_MS);
  }
}

// The hand-over. held: { write, end } from observePump, with the lock still held; spawn(args) starts the successor and
// answers its child process. Waits, rechecking every CHECK_MS, until the successor is safe or DEADLINE_MS has passed, and
// ends the status either way before the lock's release: `handoff` and one successor, or `handoff-refused`, one NEEDS
// COORDINATOR line and none. After a spawn it checks the takeover (probe and readStatus replace the lock probe and status
// reader for tests).
export async function handOver(project, args, held, {
  carried = null, say, spawn, clock = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), probe = probePump, readStatus = readPumpStatus, ...readers
} = {}) {
  const deadline = clock() + DEADLINE_MS;
  let ended = false, said = null;
  try {
    for (;;) {
      const safe = successorSafety(project, carried, readers, args.actor);
      if (!safe.unmet) {
        const expect = { expectRelease: safe.active.release, expectHb: safe.me.fingerprint };
        ended = true;
        await held.end({ phase: 'handoff', endedReason: 'handoff', unmet: null, ...expect });
        const child = await spawn({ ...args, ...expect, carried });
        await takeover(project, child, { say, clock, sleep, probe, readStatus });
        return;
      }
      if (clock() >= deadline) {
        ended = true;
        await held.end({ phase: 'ended', endedReason: 'handoff-refused', unmet: safe.unmet });
        say(`NEEDS COORDINATOR: the continuous pump ended without a successor after ${DEADLINE_MS / 60000} minutes: ${safe.unmet}; start hb pump --continuous again once that is resolved`);
        return;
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
