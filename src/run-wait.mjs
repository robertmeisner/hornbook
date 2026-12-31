// Waits for a run: who supervises it, whether it still moves, and the lines hb run --wait prints.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { waitOf } from '../components/backlog/lib/heavy-checks.mjs';
import { STOP_SIGNALS } from '../components/backlog/lib/process-tree.mjs';
import { withArchonHome } from './archon-home.mjs';
import { ACTIVE } from './task-launch.mjs';
import { checkRun, launchLine, protectedControl, protectedLaunchOf } from './verdict-recording.mjs';
import { ABANDON_EFFECT, abandonAdvice, appendAdvice, releaseCommand } from './run-cancel.mjs';
import { archonBin, archonEnv, archonTry, forgottenRun, ownerGone, resumeFirst, runHomeFor } from './archon.mjs';
import { INTEGRATE, forgottenAnswer } from './integrate.mjs';
import { currentWorkflow } from './names.mjs';

export const SUPERVISED_FRESH_MS = 90000;

// The last tail of a log, so a long run's log is read in bounded size.
export function logTail(file, bytes = 262144) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

// Every question to Archon starts its whole program, so a watcher keeps the last answer while nothing can have changed
// (DH-2731): the run was running, its owner still lives, its log has the size it had before each of the last two
// questions, and the answer is under two minutes old. The second question is there because Archon may write the log line
// a moment before its own record. `ask` may answer at once or with a promise; the size is taken before it is called.
const HOLD_MS = 2 * 60000;
export function statusAsker({ clock = () => performance.now() } = {}) {
  let last = null;
  const logSize = (file) => {
    try { return typeof file === 'string' && path.isAbsolute(file) ? fs.statSync(file).size : null; } catch { return null; }
  };
  return (runId, ask) => {
    if (last?.runId !== runId) last = null;
    const size = logSize(last?.detail?.transcript_path);
    const at = clock();
    if (size !== null && size === last.size && size === last.earlier && last.detail.status === 'running'
      && at - last.at < HOLD_MS && !ownerGone(last.detail)) return last.detail;
    const earlier = last?.size ?? null;
    const keep = (detail) => { last = { runId, detail, at, size, earlier }; return detail; };
    const answer = ask();
    return answer instanceof Promise ? answer.then(keep) : keep(answer);
  };
}

// The time of the last `<kind> <token> <time>` line in a supervisor's log, or null. Lines of other tokens never match.
export function lastStamp(text, kind, token) {
  let last = null;
  for (const m of text.matchAll(new RegExp(`^${kind} ${token} (\\S+)\\r?$`, 'gm'))) {
    const t = Date.parse(m[1]);
    if (Number.isFinite(t)) last = t;
  }
  return last;
}

// How a run is watched: its supervisor's heartbeat (process alive) and its last spend check (limit enforced) are separate.
export function supervisionOf(project, runId, { now = Date.now(), freshMs = SUPERVISED_FRESH_MS } = {}) {
  const line = launchLine(project, (r) => r.run === runId);
  if (!line) return { state: 'unsupervised', spendEnforced: false, reason: 'no detached supervisor started this run' };
  if (line.host !== os.hostname()) return { state: 'unknown', spendEnforced: false, reason: `it was launched on ${line.host}, so its supervisor cannot be seen from this host` };
  let text;
  try { text = logTail(line.log); } catch { return { state: 'unknown', spendEnforced: false, reason: `its log ${line.log} cannot be read` }; }
  const beat = lastStamp(text, 'heartbeat', line.token);
  if (beat === null || now - beat > freshMs) return { state: 'unsupervised', spendEnforced: false, reason: 'its supervisor has stopped' };
  const spend = lastStamp(text, 'spend', line.token);
  return { state: 'supervised', spendEnforced: spend !== null && now - spend <= freshMs, reason: null };
}

// The pid of the supervisor that launched a run on its host, from its launch log, or null. This file cannot import
// detach.mjs's reader without an import cycle, so the same pattern is read here.
function supervisorOf(project, runId) {
  const line = launchLine(project, (r) => r.run === runId);
  if (!line) return null;
  try { const pid = Number(fs.readFileSync(line.log, 'utf8').match(/supervisor-pid (\d+)/)?.[1]); return pid ? { host: line.host, pid } : null; } catch { return null; }
}
// The record lock options of a wait: the run's own live supervisor may hold the lock while it records the ended run.
const ownSupervisorLock = (project, runId, lock) => {
  const own = supervisorOf(project, runId);
  return { ...lock, patient: (h) => own !== null && h.host === own.host && h.pid === own.pid };
};

// What hb run --wait and hb brief add to the line of a run whose check waits for a place; '' when none waits (DH-2857).
export const placeText = (wait) => (wait ? `, waits for a place for its checks since ${wait.since.slice(0, 16).replace('T', ' ')} UTC${
  wait.holders.length ? `, held by ${wait.holders.map((h) => `run ${h.run} of ${h.project}`).join(' and ')}` : ''}` : '');

const progressLine = (runId, status, sup, wait) => {
  const head = `hb: run ${runId} ${status ?? 'status not read'}${placeText(wait)}`;
  if (sup.state === 'supervised') return `${head}; supervised, ${sup.spendEnforced ? 'spend limit enforced' : 'but its spend limit is NOT enforced (no recent spend check)'}`;
  return `${head}; ${sup.state === 'unknown' ? 'supervision unknown' : 'UNSUPERVISED'} (${sup.reason}); its spend limit is not enforced here; nothing is cancelled`;
};

// Waits until a run pauses or ends, printing progress, then records it as --check does. Cancels nothing: an interrupt only
// ends the waiting, and a later wait or check reads the run again. Each Archon read is bounded by readMs.
// The progress interval of hb run --wait: after a line the wait sleeps what is left of it once the status read before
// the line is taken off. Steady reads give a line every LINE_MS (or every read, when a read takes longer); a slow read
// after a fast one stretches that one gap to LINE_MS plus the slow read, about 55 seconds with readMs at 30 seconds.
export const LINE_MS = 25000;
export const lineWait = (readTookMs, lineMs = LINE_MS) => Math.max(0, lineMs - readTookMs);
// An unchanged progress line is printed again only after this long.
export const PROGRESS_REPEAT_MS = 5 * 60000;
// The report of a run Archon reports active whose owner process on this machine has gone, without the `hb: ` its
// printers add; the advice says what workflow abandon removes. A stale run may live in another engine's home, so
// without a bound route the owning one is found first: the checkpoint read sees the run and the command targets its home.
export function staleReport(project, runId, detail, { bin, env, readMs = 30000 } = {}) {
  if (!bin || !env) {
    const found = runHomeFor(project, runId, { timeout: readMs });
    bin = bin ?? found?.bin ?? archonBin(project);
    env = env ?? (found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv());
  }
  const owner = detail.metadata?.execution_owner;
  const { text } = abandonAdvice(bin, project, runId, env, readMs);
  return appendAdvice(`run ${runId} (${detail.workflow_name}) is marked ${detail.status} but its owner, process ${owner.pid} on this machine, has gone; ${resumeFirst(runId, detail.workflow_name)}release it with: ${releaseCommand(bin, runId, env)}`, text);
}
// The answer to a cancel no supervisor confirmed, for a run Archon reports paused (DH-2185): the reason, then the ways out
// for the home that holds it (found by runHomeFor, else the selected route). It only reads and tells; nothing is abandoned.
export function pausedAnswer(project, runId, detail, found, actor, reason) {
  const bin = found?.bin ?? archonBin(project);
  const env = found ? { ...archonEnv(found.version), ARCHON_HOME: found.home } : archonEnv();
  const wt = detail.working_path ? ` ${detail.working_path}` : '';
  // The check of a paused landing sends the person here, so this answer does not send them back (DH-3159).
  const goesOn = currentWorkflow(detail.workflow_name) === INTEGRATE ? '' : `: hb run --check ${runId} --as ${actor} records the pause and names how it goes on`;
  return `${reason}; run ${runId} (${detail.workflow_name}) is paused${goesOn}. ` +
    `To give it up, copy the uncommitted files and the files Git ignores that you need out of its worktree${wt} first, then run: ${releaseCommand(bin, runId, env)}. ${ABANDON_EFFECT} ` +
    `A run whose task is DONE or CLOSED is settled with hb run --retire ${runId} --as ${actor} --reason "<why>" instead.`;
}
export async function waitRun(project, runId, actor, options = {}) {
  // Follow the run in the home that owns it, so a pre-routing 0.14.0 run is still polled and settled after cutover.
  if (protectedLaunchOf(project, runId)) return waitRunBody(project, runId, actor, options);
  const found = runHomeFor(project, runId, { timeout: options.readMs ?? 30000 });
  return found ? withArchonHome(found, () => waitRunBody(project, runId, actor, options)) : waitRunBody(project, runId, actor, options);
}

async function waitRunBody(project, runId, actor, { signals = process, readMs = 30000, lineMs = LINE_MS, onPause = () => {}, lock,
  clock = () => performance.now(), repeatMs = PROGRESS_REPEAT_MS, say = (m) => console.error(m) } = {}) {
  const launch = protectedLaunchOf(project, runId);
  if (launch) {
    while (!protectedControl(launch, runId).outcome) {
      const state = await checkRun(project, runId, actor, { lock });
      if (state.verdict !== 'running') return state;
      await new Promise((resolve) => setTimeout(resolve, Math.min(lineMs, 250)));
    }
    return checkRun(project, runId, actor, { lock: ownSupervisorLock(project, runId, lock) });
  }
  const bin = archonBin(project);
  const plain = archonEnv();
  let stop = null;
  let wake = () => {};
  const handlers = {};
  for (const s of STOP_SIGNALS) signals.on(s, (handlers[s] = () => { if (!stop) { stop = s; wake(); } }));
  const off = () => { for (const s of STOP_SIGNALS) if (handlers[s]) signals.off(s, handlers[s]); };
  const interrupted = (status) => {
    off();
    return { run: runId, status, verdict: 'interrupted', signal: stop, exitCode: 128 + os.constants.signals[stop], problems: [], recorded: null,
      message: `hb: ${stop} received; run ${runId} is ${status ?? 'not reported'} and keeps going; nothing cancelled; wait again with: hb run --wait ${runId} --as ${actor}` };
  };
  let last = null;
  let lastAt = 0;
  let confirmingStale = false;
  let lastTranscript;
  let lastSize;
  function logEnded(file) {
    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || (file === lastTranscript && stat.size === lastSize)) return false;
      const tail = logTail(file, 16384);
      lastTranscript = file;
      lastSize = stat.size;
      if (!tail.endsWith('\n')) return false;
      const line = tail.slice(tail.lastIndexOf('\n', tail.length - 2) + 1);
      const { type } = JSON.parse(line);
      return type === 'workflow_complete' || type === 'workflow_error';
    } catch { return false; } // An unreadable or incomplete log leaves the regular poll in charge.
  }
  const ask = statusAsker({ clock });
  let detail;
  for (;;) {
    const started = performance.now();
    detail = ask(runId, () => archonTry(bin, project, ['workflow', 'get', runId, '--verbose', '--json'], readMs, plain));
    const took = performance.now() - started;
    const status = detail?.status ?? null;
    if (stop) return interrupted(status);
    if (status === 'paused' || (status && !ACTIVE.includes(status))) break;
    // A run every engine home says it does not hold never ends for this wait (DH-3159).
    if (!status && forgottenRun(project, runId, { timeout: readMs }).forgotten) {
      off();
      return { run: runId, status, verdict: 'stale', problems: [], recorded: null, exitCode: 1, message: `hb: ${forgottenAnswer(project, runId, actor)}` };
    }
    if (ACTIVE.includes(status) && ownerGone(detail)) {
      // The owner may have finished between the state read and the process check.
      if (status === 'running' && !confirmingStale) {
        confirmingStale = true;
        continue;
      }
      off();
      return { run: runId, status, verdict: 'stale', problems: [], recorded: null, exitCode: 1,
        message: `hb: ${staleReport(project, runId, detail, { bin, env: plain, readMs })}` };
    }
    confirmingStale = false;
    const line = progressLine(runId, status, supervisionOf(project, runId), waitOf(runId));
    if (line !== last || clock() - lastAt >= repeatMs) { say(line); last = line; lastAt = clock(); }
    const pause = lineWait(took, lineMs);
    onPause(pause);
    await new Promise((resolve) => {
      const file = detail?.transcript_path;
      let probe;
      wake = () => { clearTimeout(timer); clearInterval(probe); resolve(); };
      const timer = setTimeout(wake, pause);
      if (pause > 1000 && typeof file === 'string' && path.isAbsolute(file)) {
        probe = setInterval(() => { if (logEnded(file)) wake(); }, 1000);
      }
    });
    wake = () => {};
    if (stop) return interrupted(status);
  }
  off();
  return checkRun(project, runId, actor, { lock: ownSupervisorLock(project, runId, lock), waited: detail });
}
