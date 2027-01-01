// DH-1596: hb monitor. One detached, observe-only process per project names the pump's state from DH-1594's status file,
// a connect-only probe of the pump lock and, sparingly, the project's runs, and writes each change to the DH-1595 feed.
// It only reads Archon, Git and the state folder; its only writes are under monitor/ (monitor.json, monitor.log,
// monitor.key and the feed). It never starts, stops or changes the pump or a run.
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { taskOf } from './run-cancel.mjs';
import { engineListings, mergeListings } from './run-listings.mjs';
import { errorLine, runList } from './brief.mjs';
import { builderIdentity, compiled, hbId, startEnv } from './identity.mjs';
import { checkLimit } from './integrate.mjs';
import { laneWaiting } from './lane.mjs';
import { statePath } from './names.mjs';
import { readActive } from './project.mjs';
import { appendEvent } from './project-events.mjs';
import { sourceCheckout } from './source-release.mjs';
import { projectSocket } from './local-socket.mjs';
import { endedReasonNow } from './pump-route.mjs';
import { monitorDir, monitorPath, primaryOf, pumpLockAddress } from './pump-status.mjs';
import { isMain, runAsync } from './util.mjs';

const HERE = fileURLToPath(import.meta.url);
const MINUTE = 60000;
const HANDOFF_MS = 5 * MINUTE;
const STALL_FLOOR_MS = 10 * MINUTE;
const LANDING_GRACE_MS = 10 * MINUTE;
const READS_EVERY_MS = 5 * MINUTE;
// DH-2338: the decisions read runs on its own 5-minute timer and ends before the next one is due.
const DECISIONS_EVERY_MS = 5 * MINUTE;
const DECISIONS_TIMEOUT_MS = 4 * MINUTE;
// DH-2258: a wall gap this much longer than the process gap between two polls is a computer asleep or paused.
const PAUSE_MS = 2 * MINUTE;
const PAUSES_KEPT = 10;
const PROBE_MS = 2000;
const NO_LISTENER = new Set(['ECONNREFUSED', 'ENOENT']);
const IN_FLIGHT = new Set(['running', 'pending']);

const KEY = /^[0-9a-f]{64}$/;

const age = (iso, now) => now - Date.parse(iso);
const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];
const minutes = (ms) => Math.round(ms / MINUTE);

// The pump status file: the parsed object, null when there is none, or an Error when it cannot be read or parsed. The
// reason of a stop over a private route names only the runs still open now (DH-2639).
export function readStatusFile(project) {
  try {
    const status = JSON.parse(fs.readFileSync(path.join(monitorPath(project), 'pump-status.json'), 'utf8'));
    return typeof status?.endedReason === 'string' ? { ...status, endedReason: endedReasonNow(project, status.endedReason) } : status;
  } catch (e) {
    return e.code === 'ENOENT' ? null : new Error(`the pump status file is unreadable (${String(e.message).split('\n')[0]})`);
  }
}

// The pump's one state, the first that applies. status: readStatusFile's answer; holder: probePump's (null for none,
// { pid } with pid null when unknown, an Error when the probe failed); inFlight: { runs, warning? } from the run list,
// or null; limits.checkSeconds: the release's check limit; limits.pauses: the monitor's recorded pauses (DH-2258); now:
// milliseconds. Holds come from the status's held list (holdsOf), or from `verified`, the holds the monitor loop keeps
// until a read proves them clear.
export function classifyPump(status, holder, inFlight, { checkSeconds = 3600, pauses = [] } = {}, now = Date.now(), verified = null) {
  const known = status && !(status instanceof Error) ? status : null;
  const { unknown, ...seen } = holdsOf(known);
  const holds = verified ?? seen.holds;
  const running = (inFlight?.runs ?? []).filter((r) => IN_FLIGHT.has(r.state));
  const activity = running.length ? `${running.length} run${running.length === 1 ? '' : 's'} in flight: ${running.map((r) => r.id).join(' ')}`
    : inFlight?.runs ? 'no run in flight' : 'could not read the runs in flight';
  let note = '';
  // An incomplete list matters even when the pump stopped or a deadline decides the state.
  const out = (state, reason) => {
    const warning = inFlight?.warning;
    if (warning && reason) reason += `; ${activity}`;
    return { state, reason: `${reason ?? activity}${note}${warning ?? ''}`, holds, unknown };
  };
  if (holder instanceof Error) return out('unavailable', holder.message);
  if (status instanceof Error) return out('unavailable', status.message);
  if (known && known.schema !== 1) return out('unavailable', `the pump status file has an unknown schema (${JSON.stringify(known.schema ?? null)})`);
  if (!holder) {
    if (!known) return out('stopped', 'no pump has run');
    if (known.phase === 'handoff') return age(known.phaseAt, now) < HANDOFF_MS ? out('working', 'handing over to the new release') : out('stopped', 'handoff not taken up');
    if (known.phase === 'ended') return out('stopped', `ended: ${known.endedReason ?? 'unknown'}`);
    return out('stopped', `gone without ending in phase ${known.phase}`);
  }
  const who = holder.pid === null ? 'a pump' : `pump ${holder.pid}`;
  if (!known) return out('unavailable', `${who} holds the lock but has no status file`);
  // The file of an earlier pump says nothing about the holder until the holder writes its own.
  if ((holder.pid !== null && known.pid !== holder.pid) || ['ended', 'handoff'].includes(known.phase)) {
    return out('unavailable', `${who} holds the lock but has not written its status yet (the file is pump ${known.pid}'s)`);
  }
  // DH-3197: a pump waiting to hand over completes no cycle on purpose. Count awake time past its own deadline.
  // DH-3199: the deadline and the unmet condition are also fields, for a reader that says them in words of its own.
  if (known.phase === 'handoff-waiting') {
    const { deadline, unmet } = known, start = typeof deadline === 'string' ? Date.parse(deadline) : NaN;
    const late = now - start - pausedSince(pauses, start).pausedMs > STALL_FLOOR_MS;
    const reason = late ? `handoff overdue since ${deadline}: ${unmet}` : `waiting until ${deadline} to hand over to the new version: ${unmet}`;
    return { ...out(late ? 'stalled' : 'idle', reason), handoff: { deadline, unmet } };
  }
  const interval = Number.isFinite(known.intervalMs) && known.intervalMs > 0 ? known.intervalMs : MINUTE;
  const since = known.lastCycleAt ?? known.startedAt;
  const cycleAge = age(since, now);
  const landingOk = known.landingSince && age(known.landingSince, now) < checkSeconds * 1000 + LANDING_GRACE_MS;
  const limit = Math.max(3 * interval, STALL_FLOOR_MS);
  // DH-2258: the time the computer slept since the cycle started is not the pump's silence.
  const { pausedMs, last } = pausedSince(pauses, Date.parse(since));
  const awake = cycleAge - pausedMs;
  const named = last && `computer asleep or paused from ${last.from} to ${last.to}`;
  if (awake > limit && !landingOk) {
    return out('stalled', named ? `no completed cycle for ${minutes(awake)} minutes awake, not counting the ${named}` : `no completed cycle for ${minutes(cycleAge)} minutes`);
  }
  if (named && cycleAge > limit && !landingOk) note += `; ${named}`;
  if (running.length) return out('working');
  if (known.landingSince) return out('working', `landing since ${known.landingSince}`);
  if (known.landingWait) return out('working', 'waiting to land');
  if (holds.length) return out('quota-held', holds.map((h) => `${h.route} held until ${h.until ?? 'no reset'}`).join('; '));
  return out('idle');
}

// The recorded pauses' time after `start` (ms): each counts by its paused length, at most its span's part after start.
// { pausedMs, last }: the sum and the latest pause that counts, or null when none does. Malformed entries count nothing.
function pausedSince(pauses, start) {
  let pausedMs = 0, last = null;
  for (const p of Array.isArray(pauses) ? pauses : []) {
    const counted = Math.min(Number(p?.pausedMs), Date.parse(p?.to) - Math.max(Date.parse(p?.from), start));
    if (!(counted > 0)) continue;
    pausedMs += counted;
    if (!last || Date.parse(p.to) > Date.parse(last.to)) last = p;
  }
  return { pausedMs, last };
}

// A status's held list: an entry with a route is one hold, an { unknown: true } entry is no hold and is listed in unknown.
// A profiled pump's hold (DH-1593) also keeps its domain and the status's profile; an unprofiled one has neither key.
function holdsOf(known) {
  const holds = [], unknown = [];
  const profile = known && 'profile' in known ? { profile: known.profile } : {};
  for (const h of Array.isArray(known?.held) ? known.held : []) {
    if (h?.unknown) unknown.push(String(h.workflow ?? 'unknown'));
    else if (h?.route) holds.push({ workflow: h.workflow ?? null, route: String(h.route), until: h.until ?? null, ...('domain' in h && { domain: h.domain }), ...profile });
  }
  return { holds, unknown };
}

// DH-2675: on Windows a question that gets no connection in time has met a busy holder. The pipe takes four unanswered
// connections and leaves the next one waiting, neither open nor failed; without a holder it fails at once.
const onWindows = (socketOptions) => (socketOptions?.platform ?? process.platform) === 'win32';

// Connect-only probe of the pump lock: it never listens or binds. null when no pump listens, { pid } (null when the
// holder sends no pid within timeoutMs, on Windows also when it takes no connection), or an Error for any other failure.
export function probePump(project, { timeoutMs = PROBE_MS, socketOptions } = {}) {
  let at;
  try {
    at = pumpLockAddress(project, { ...socketOptions, probe: true });
    if (!at) return Promise.resolve(null);
  } catch (e) { return Promise.resolve(e); }
  return new Promise((resolve) => {
    let data = '', held = onWindows(socketOptions), done = false;
    const socket = net.createConnection(at);
    const finish = (value) => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); resolve(value); };
    const timer = setTimeout(() => finish(held ? { pid: null } : new Error(`the pump lock did not answer within ${timeoutMs} ms`)), timeoutMs);
    socket.setEncoding('utf8');
    socket.on('connect', () => { held = true; });
    socket.on('data', (d) => { data += d; });
    socket.on('error', (e) => finish(NO_LISTENER.has(e.code) ? null : new Error(`the pump lock probe failed (${e.code ?? e.message})`)));
    socket.on('close', () => finish({ pid: /^\d+$/.test(data.trim()) ? Number(data.trim()) : null }));
  });
}

// The monitor's own socket: the pump lock's rule with the hb-monitor- prefix, so it is keyed on the Git common directory.
export const monitorAddress = (project, options) => projectSocket(project, 'monitor', options);

// Asks the project's monitor: null when none listens, { pid, reply } when it answers, { busy: true, error } when it
// accepted the connection but sent no pid within timeoutMs (DH-2231: alive, busy in a synchronous read) or on Windows
// took no connection in that time, { error } otherwise.
export function askMonitor(project, { request = '', timeoutMs = PROBE_MS, socketOptions } = {}) {
  return new Promise((resolve) => {
    const windows = onWindows(socketOptions);
    let data = '', done = false, held = windows;
    const at = monitorAddress(project, { ...socketOptions, probe: true });
    if (!at) return resolve(null);
    const socket = net.createConnection(at);
    const finish = (value) => { if (done) return; done = true; clearTimeout(timer); socket.destroy(); resolve(value); };
    const timer = setTimeout(() => finish({ ...(held && { busy: true }), error: `no answer within ${timeoutMs} ms` }), timeoutMs);
    socket.setEncoding('utf8');
    const pipeStatus = windows && !request;
    // Windows pipes can lose the reply if the client ends its write side first.
    socket.on('connect', () => {
      held = true;
      if (request) socket.write(request + '\n');
      // Older POSIX monitors wait for EOF. Status probes always send zero bytes.
      if (!windows) socket.end();
    });
    socket.on('data', (d) => {
      data += d;
      // The listener waits for a command or EOF. Only status is complete at the PID line.
      if (pipeStatus && d.includes('\n')) answer();
    });
    socket.on('error', (e) => finish(NO_LISTENER.has(e.code) ? null : { error: e.code ?? e.message }));
    socket.on('close', () => pipeStatus ? finish({ error: 'no answer' }) : answer());
    function answer() {
      const [pid, reply = ''] = data.split('\n');
      finish(/^\d+$/.test(pid) ? { pid: Number(pid), reply } : { error: 'no answer' });
    }
  });
}

// One monitor per project: a listening socket that answers each connection with this process id, and a request
// `stop <key>` with the key only this monitor's monitor.key holds (owner-only), by calling stop. Resolves to the release
// function, or rejects when a monitor already listens.
// shortcut: on macOS the socket is a file a killed monitor leaves behind, as for the pump lock; remove that file.
export function monitorLock(project, key, stop, socketOptions) {
  // Only a key of the exact form is compared, so the two buffers always have the same length.
  const same = (asked) => KEY.test(asked) && timingSafeEqual(Buffer.from(asked), Buffer.from(key));
  return new Promise((resolve, reject) => {
    const server = net.createServer({ allowHalfOpen: true }, (socket) => {
      let request = '';
      socket.on('error', () => {});
      socket.setTimeout(5000, () => socket.destroy());
      socket.write(`${process.pid}\n`);
      socket.on('end', () => socket.end());
      socket.on('data', (d) => {
        if (socket.writableEnded) return;
        request += d;
        const end = request.indexOf('\n');
        if (request.length > 1024) return socket.destroy();
        if (end < 0) return;
        if (end !== request.length - 1) return socket.end('refused\n');
        const asked = request.slice(0, end);
        if (!asked) return socket.end();
        const ok = asked.startsWith('stop ') && same(asked.slice(5));
        socket.end(ok ? 'stopping\n' : 'refused\n');
        if (ok) stop();
      });
    });
    server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error('a monitor already runs for this project') : e));
    server.listen(monitorAddress(project, { ...socketOptions, bind: true }), () => resolve(() => new Promise((done) => server.close(() => done()))));
  });
}

function writeJson(file, value) {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temp, file);
}

const activeReleaseOf = (project) => { try { return readActive(project).release ?? null; } catch { return null; } };
// DH-2217: the monitor and monitor.json live in the primary checkout, so every release comparison reads its active release.
const primaryRelease = (project) => { try { return activeReleaseOf(primaryOf(project)); } catch { return null; } };
// The release's check limit, or an hour when it cannot be read.
export function pumpLimits(project) {
  try { return { checkSeconds: checkLimit(project, activeReleaseOf(project)) ?? 3600 }; } catch { return { checkSeconds: 3600 }; }
}
// The runs and the lane as the monitor needs them: each run's own Archon status from every known home's run list, read
// without saving a listing and without any run's detail, and the lane's stage. { runs, lane, unavailable } as
// readInFlight of src/waiting.mjs answers, whose run reader saves listings and reads paused runs' detail.
// DH-2339: each home's list is taken on its own, so one home that cannot be listed (an older engine's, say) no longer
// hides the runs of the others: `runs` holds the rows of the homes that answered, each with its `home`, `unread` the
// homes that did not, and unavailable.runs names those by engine.
export function readRunsAndLane(project) {
  const unavailable = {};
  let runs = [], lane = [], unread, answered = 0;
  try {
    const failed = [];
    for (const entry of engineListings(project, { save: false })) {
      try {
        runs.push(...runList({ runs: () => mergeListings([entry]) })
          .map((r) => ({ id: String(r.id), workflow: r.workflow_name ?? null, task: taskOf(r), state: r.status, home: entry.home })));
        answered++;
      } catch (e) { failed.push({ home: entry.home, reason: `engine ${entry.version ?? 'unknown'}: ${firstLine(e.message)}` }); }
    }
    if (failed.length) {
      unavailable.runs = `Archon runs: ${failed.map((f) => f.reason).join('; ')}`;
      unread = failed.map((f) => f.home);
    }
  } catch (e) { runs = []; unavailable.runs = `Archon runs: ${firstLine(e.message)}`; }
  try {
    const { lane: item } = laneWaiting(project);
    if (item) lane = [{ kind: 'lane', id: item.id, stage: item.stage }];
  } catch (e) { unavailable.lane = `lane: ${firstLine(e.message)}`; }
  return { runs, lane, unavailable, ...(unread && { unread, answered }) };
}
// DH-2233: the hb code this process would load now, as the pump's hbDrift compares it: its version and code fingerprint,
// read without writing hb's identity cache (the monitor writes only under monitor/); null when it cannot be read.
export function installedHb() {
  try { const { version, fingerprint } = builderIdentity({ writeCache: false }); return fingerprint ? { version: version ?? null, fingerprint } : null; } catch { return null; }
}
// DH-2325: a monitor's starting state. `reported` (each run id's Archon status and the lane's task and stage, as the last
// monitor read them) is carried from the existing monitor.json, so a successor reports what changed while it restarted;
// a file without it, or none, leaves it out and the first read stays a silent baseline.
export function startState(project, { now = Date.now, hb = installedHb() } = {}) {
  const state = { pid: process.pid, startedAt: new Date(now()).toISOString(), lastPollAt: null, release: activeReleaseOf(project), hb };
  try {
    const { reported } = JSON.parse(fs.readFileSync(path.join(monitorPath(project), 'monitor.json'), 'utf8')) ?? {};
    if (reported && typeof reported === 'object' && !Array.isArray(reported)) state.reported = reported;
  } catch { /* none saved yet, or unreadable: a silent baseline */ }
  return state;
}
// DH-2338: the brief's decisions (each { task, kind, text }), read by the project's task script as an asynchronous child
// with `brief --json --no-fetch --now <iso>`. HB_TASK_CACHE=read opens the task cache read-only, as hb clean's listing
// does, so the read writes no cache file. Rejects when the script fails, times out or prints no decisions list.
export async function readDecisions(project, nowIso, { timeout = DECISIONS_TIMEOUT_MS } = {}) {
  const cwd = path.resolve(project);
  const env = { ...process.env, HB_PROJECT: cwd, HB_TASK_CACHE: 'read' };
  delete env.GIT_DIR;
  const r = await runAsync(process.execPath, [statePath(cwd, 'bin/task.mjs'), 'brief', '--json', '--no-fetch', '--now', nowIso], { cwd, env, ...startEnv(env), timeout });
  if (!r.ok) throw new Error(`task brief failed: ${firstLine(r.error?.message ?? (errorLine(r.stderr) || `exited ${r.status ?? 'by a signal'}`))}`);
  let data;
  try { data = JSON.parse(r.stdout); } catch { throw new Error('task brief did not print JSON'); }
  if (!Array.isArray(data?.decisions)) throw new Error('task brief printed no decisions list');
  return data.decisions;
}
// An injected io without readDecisions reads none.
const defaultIo = { readStatus: readStatusFile, probe: (project) => probePump(project), readInFlight: (project) => readRunsAndLane(project), readDecisions };
// A decision's key: its task, kind and text, so each owner question of one task counts on its own.
const decisionKey = (d) => JSON.stringify([d?.task ?? null, d?.kind ?? null, d?.text ?? null]);

// The holds a status verifies, keyed by workflow, route and domain, or null when it verifies none: only a status whose
// pump has completed a cycle (a new pump's first status holds no route yet). A last hold the status no longer lists is
// released only when that completed cycle read its workflow's holds over its route (holdsRead, stamped with that
// lastCycleAt): a cycle that skipped or failed the read, or a pump that writes no holdsRead, proves nothing and keeps it.
// A read of one domain proves only holds of that domain or of none (an unscoped hold applies to every domain); a hold
// whose domain is unknown (an unprofiled pump's) or another is kept. A read with no domain lists every domain's holds.
function verifiedHolds(known, last) {
  if (known?.schema !== 1 || !known.lastCycleAt) return null;
  const next = new Map(holdsOf(known).holds.map((h) => [`${h.workflow} ${h.route} ${h.domain}`, h]));
  const proof = known.holdsRead?.at === known.lastCycleAt && Array.isArray(known.holdsRead.workflows) ? known.holdsRead.workflows : [];
  const domainProved = (r, h) => r.domain == null || ('domain' in h && (h.domain === null || h.domain === r.domain));
  const clear = (h) => proof.some((r) => r?.workflow === h.workflow && Array.isArray(r.routes) && r.routes.includes(h.route) && domainProved(r, h));
  for (const [k, h] of last ?? []) if (!next.has(k) && !clear(h)) next.set(k, h);
  return next;
}

// The monitor loop: a tick every `every` ms reads the status file and probes the lock; the runs and the lane are read
// only when the status's phase, lastOutput, landingSince or held changed, else at most every 5 minutes, and a failing
// read is retried no more often than that. The first read is a baseline with one `monitor started` event, except for the
// runs and lane state.reported carries (DH-2325), whose changes it reports. Each tick writes monitor.json.
// DH-2338: io.readDecisions, when given, reads the brief's decisions every 5 minutes, failing or not, in the background;
// each decision new since the last good read is one `needs` event. state.reported.decisions carries the last good keys
// over a restart; without them the first read is a silent baseline. `ticks` and `signal` end it; tests inject io, now and sleep.
// DH-2217: each tick first compares the primary checkout's active release with the one the monitor started on; when both
// are known, differ and no restart onto it failed yet, it appends `restarting` and calls restart(to), which answers
// startMonitor's { code, line }. On code 0 a successor is up and the loop ends at once, writing nothing more, and resolves
// to 'restarted'; otherwise it appends `restart-failed`, records restartFailed and goes on. Without restart it never restarts.
// DH-2233: each tick also reads the installed hb code (hbCode) into state.hbInstalled; on a tick with no release restart,
// when it and state.hb (the code the monitor started on) are known and differ and no restart onto it failed yet, it hands
// over the same way with detail `hb <old> -> <new>`. A failed restart records the code it tried as restartFailed.hb.
// DH-2258: each tick reads processNow (a clock that stops while the computer sleeps) beside now. When the wall clock moved
// PAUSE_MS further than it since the last tick, the tick records the pause in state.pauses (the latest 10), appends one
// `resumed` event and writes monitor.json at once, before its reads; the classifier counts the pump's silence without it.
// A caller that injects only now gets now as the process clock too, so it sees no pause.
export async function monitorLoop(project, {
  activeRelease = () => primaryRelease(project), restart = null, hbCode = installedHb,
  io = defaultIo, every = MINUTE, ticks = Infinity, signal, limits = pumpLimits(project), now = Date.now,
  processNow = now === Date.now ? () => performance.now() : now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console.log,
  append = (event) => appendEvent(project, event, { now: () => new Date(now()).toISOString() }),
  state = startState(project, { now, hb: hbCode() }),
} = {}) {
  const failing = new Map();
  // Events wait here, in order, until the feed takes them: an append that fails keeps them for the next attempt.
  // shortcut: the queue has no bound; a feed that stays unwritable while the state keeps changing grows it, log-only then.
  const queue = [];
  const flush = () => {
    try { while (queue.length) { append(queue[0]); queue.shift(); } } catch (e) { fail('feed', e.message, false); return; }
    recover('feed');
  };
  const add = (event) => { queue.push(event); flush(); };
  // A failure is said once, in the log and as an unavailable event, and its recovery once.
  function fail(what, reason, event = true) {
    if (failing.has(what)) return;
    failing.set(what, reason);
    log(`unavailable: ${what}: ${reason}`);
    if (event) add({ kind: 'unavailable', state: 'failing', detail: `${what}: ${reason}` });
  }
  function recover(what) {
    if (!failing.has(what)) return;
    failing.delete(what);
    log(`recovered: ${what}`);
    if (what !== 'feed') add({ kind: 'unavailable', state: 'recovered', detail: what });
  }
  // Appends restarting and calls restart(to): true once a successor is up, else restart-failed and restartFailed (failed + reason).
  async function handOver(detail, to, failed) {
    add({ kind: 'monitor', state: 'restarting', detail });
    log(`restarting: ${detail}`);
    let started;
    try { started = await restart(to); } catch (e) { started = { code: 1, line: firstLine(e?.message ?? e) }; }
    if (started?.code === 0) { log(`handed over: ${started.line}`); return true; }
    const reason = started?.line ?? 'unknown error';
    add({ kind: 'monitor', state: 'restart-failed', detail: reason });
    log(`restart failed: ${reason}`);
    state.restartFailed = { ...failed, reason };
    return false;
  }
  const save = () => {
    try { writeJson(path.join(monitorDir(project), 'monitor.json'), state); recover('monitor.json'); } catch (e) { fail('monitor.json', e.message); }
  };
  let first = true, pump = null, statusKey, readAt = -Infinity, inFlight = null, runs = null, lane, holds = null, last = null;
  // DH-2325: what the previous monitor last read is this one's baseline; each part is taken only when well formed.
  const saved = state.reported ?? {};
  if (saved.runs && typeof saved.runs === 'object' && !Array.isArray(saved.runs)) runs = new Map(Object.entries(saved.runs));
  // DH-2339: the homes whose runs the baseline never held; their rows are taken silently when they first answer.
  let unseen = new Set(runs && Array.isArray(saved.unseen) ? saved.unseen : []);
  if (typeof saved.lane?.stage === 'string') lane = { task: saved.lane.task ?? null, stage: saved.lane.stage };
  // DH-2338: the last good decisions' keys, or null for a silent first read. A read runs in the background; its answer
  // is taken at the next tick, and no second read starts while one is in flight.
  let decisions = Array.isArray(saved.decisions) ? new Set(saved.decisions.filter((k) => typeof k === 'string')) : null;
  let decisionsAt = -Infinity, decisionsRead = null, decisionsDone = null;
  const takeDecisions = ({ list, error }) => {
    if (error) return fail('decisions', firstLine(error?.message ?? error));
    recover('decisions');
    const next = new Map(list.map((d) => [decisionKey(d), d]));
    for (const [k, d] of decisions ? next : []) if (!decisions.has(k)) add({ kind: 'needs', task: d.task ?? null, state: d.kind ?? null, detail: d.text ?? null });
    decisions = new Set(next.keys());
    state.reported = { ...state.reported, decisions: [...decisions] };
  };
  for (let tick = 0; tick < ticks && !signal?.aborted; tick++) {
    if (tick) { await sleep(every); if (signal?.aborted) break; }
    const t = now(), clock = processNow();
    if (queue.length) flush();
    const pausedMs = last ? Math.round((t - last.t) - (clock - last.clock)) : 0;
    if (pausedMs >= PAUSE_MS) {
      const pause = { from: new Date(last.t).toISOString(), to: new Date(t).toISOString(), pausedMs };
      state.pauses = [...(state.pauses ?? []), pause].slice(-PAUSES_KEPT);
      const detail = `computer asleep or paused from ${pause.from} to ${pause.to} (${minutes(pausedMs)} minutes)`;
      add({ kind: 'monitor', state: 'resumed', detail });
      log(`resumed: ${detail}`);
      save();
    }
    last = { t, clock };
    const installed = hbCode();
    if (installed) state.hbInstalled = installed;
    const moved = !!(installed && state.hb?.fingerprint && installed.fingerprint !== state.hb.fingerprint);
    const to = restart && state.release ? activeRelease() : null;
    // A release restart also starts the installed code, so its failure records that code too and it is not tried again.
    if (to && to !== state.release && state.restartFailed?.release !== to) {
      if (await handOver(`${state.release} -> ${to}`, to, { release: to, ...(moved && { hb: installed.fingerprint }) })) return 'restarted';
    } else if (restart && moved && state.restartFailed?.hb !== installed.fingerprint) {
      if (await handOver(`hb ${hbId(state.hb)} -> ${hbId(installed)}`, state.release, { ...state.restartFailed, hb: installed.fingerprint })) return 'restarted';
    }
    if (decisionsDone) { const done = decisionsDone; decisionsDone = decisionsRead = null; takeDecisions(done); }
    if (io.readDecisions && !decisionsRead && t - decisionsAt >= DECISIONS_EVERY_MS) {
      decisionsAt = t;
      const at = new Date(t).toISOString();
      decisionsRead = (async () => io.readDecisions(project, at))().then((list) => {
        if (!Array.isArray(list)) throw new Error('no decisions list');
        decisionsDone = { list };
      }).catch((error) => { decisionsDone = { error }; });
    }
    try {
      const status = io.readStatus(project);
      if (status instanceof Error) fail('status', status.message); else recover('status');
      const holder = await io.probe(project);
      if (holder instanceof Error) fail('probe', holder.message); else recover('probe');
      const known = status && !(status instanceof Error) ? status : null;
      const key = JSON.stringify([known?.phase, known?.lastOutput, known?.landingSince, known?.held]);
      const retry = failing.has('runs') || failing.has('lane');
      if (t - readAt >= READS_EVERY_MS || (!retry && key !== statusKey)) {
        readAt = t;
        const read = io.readInFlight(project);
        // DH-2339: a read some homes answered (`unread` names the others) reports their changes and keeps the last state
        // of the runs it did not see. A home unread since the baseline is taken silently once it answers.
        const partial = Array.isArray(read.unread);
        if ('runs' in read.unavailable) fail('runs', read.unavailable.runs); else recover('runs');
        if (partial || !('runs' in read.unavailable)) {
          for (const r of runs ? read.runs : []) {
            const old = runs.get(r.id);
            if (old !== r.state && !unseen.has(r.home)) add({ kind: 'run', run: r.id, workflow: r.workflow, task: r.task, state: r.state, previous: old ?? null });
          }
          unseen = new Set(runs ? [...unseen].filter((h) => read.unread?.includes(h)) : read.unread);
          runs = new Map([...(partial && runs ? runs : []), ...read.runs.map((r) => [r.id, r.state])]);
          inFlight = { runs: partial ? [...runs].map(([id, s]) => ({ id, state: s })) : read.runs };
          const { unseen: _, ...kept } = state.reported ?? {};
          state.reported = { ...kept, runs: Object.fromEntries(runs), ...(unseen.size && { unseen: [...unseen] }) };
        }
        if ('lane' in read.unavailable) fail('lane', read.unavailable.lane);
        else {
          recover('lane');
          const item = read.lane.find((i) => i.kind === 'lane');
          const current = item ? { task: item.id, stage: item.stage } : { task: null, stage: 'none' };
          if (lane && (lane.task !== current.task || lane.stage !== current.stage)) add({ kind: 'lane', task: current.task ?? lane.task, state: current.stage, previous: lane.stage });
          lane = current;
          state.reported = { ...state.reported, lane };
        }
      }
      statusKey = key;
      // The first read is the baseline; a status that verifies no hold keeps the last verified ones.
      const next = verifiedHolds(known, holds) ?? (first ? new Map() : null);
      if (next) {
        for (const [k, h] of holds ? next : []) if (!holds.has(k)) add({ kind: 'hold', state: 'held', workflow: h.workflow, route: h.route, reset: h.until });
        for (const [k, h] of holds ?? []) if (!next.has(k)) add({ kind: 'hold', state: 'released', workflow: h.workflow, route: h.route, reset: h.until });
        holds = next;
      }
      // The pump is judged only on its own profile's holds; another profile's stay remembered for their release events.
      const c = classifyPump(status, holder, inFlight, { ...limits, pauses: state.pauses }, t, holds && [...holds.values()].filter((h) => h.profile === known?.profile));
      if (first) {
        add({ kind: 'monitor', state: 'started', detail: `${c.state}: ${c.reason}` });
        log(`pump ${c.state}: ${c.reason}`);
      } else if (c.state !== pump) {
        add({ kind: 'pump', state: c.state, previous: pump, detail: c.reason, cycle: known?.cycle ?? null });
        log(`pump ${pump} -> ${c.state}: ${c.reason}`);
      }
      pump = c.state;
      first = false;
      recover('tick');
    } catch (e) { fail('tick', firstLine(e?.message ?? e)); }
    state.lastPollAt = new Date(t).toISOString();
    save();
  }
}

// The detached monitor process: takes the monitor socket, writes its key and monitor.json, tells the stager it is up
// (or exits 1 with the reason as its last log line) and runs the loop until a stop request or the host ends it.
async function main([project, every, actor]) {
  const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
  const control = new AbortController();
  const wake = new Set();
  const sleep = (ms) => new Promise((r) => { const timer = setTimeout(done, ms); function done() { clearTimeout(timer); wake.delete(done); r(); } wake.add(done); });
  const stop = () => { control.abort(); for (const done of [...wake]) done(); };
  let key = randomBytes(32).toString('hex');
  let release;
  try { release = await monitorLock(project, key, stop); } catch (e) { log(e.message); process.exitCode = 1; return; }
  const dir = monitorDir(project);
  const keyFile = path.join(dir, 'monitor.key');
  const state = startState(project);
  try {
    fs.rmSync(keyFile, { force: true });
    fs.writeFileSync(keyFile, key, { mode: 0o600 });
    writeJson(path.join(dir, 'monitor.json'), state);
  } catch (e) {
    log(`cannot write the monitor's files: ${e.message}`);
    fs.rmSync(keyFile, { force: true });
    await release();
    process.exitCode = 1;
    return;
  }
  // The terminal or chat that started it may close; the monitor is in its own session and ignores a hangup.
  process.on('SIGHUP', () => {});
  log(`monitor started (process ${process.pid}) by ${actor}, polling every ${Number(every) / 1000} seconds`);
  process.send?.(String(process.pid), () => process.disconnect?.());
  // DH-2217: hand over to a successor on the new active release, started as hb monitor start does; when it does not start,
  // take the socket and a new key back and go on polling, or end when that fails too.
  const restart = async () => {
    fs.rmSync(keyFile, { force: true });
    await release();
    const started = await startMonitor(project, { actor, every: Number(every) });
    if (started.code === 0) return started;
    try {
      key = randomBytes(32).toString('hex');
      release = await monitorLock(project, key, stop);
      fs.writeFileSync(keyFile, key, { mode: 0o600 });
    } catch (e) {
      log(`cannot take the monitor back after a failed restart (${started.line}): ${e.message}`);
      process.exit(1);
    }
    return started;
  };
  if (await monitorLoop(project, { every: Number(every), signal: control.signal, sleep, state, log, restart }) === 'restarted') process.exit(0);
  try { appendEvent(project, { kind: 'monitor', state: 'stopped', detail: 'stopped by hb monitor stop' }); } catch { /* the feed may be gone */ }
  log('monitor stopped');
  fs.rmSync(keyFile, { force: true });
  await release();
  process.exit(0);
}

// Started detached by hb monitor start; the stager below starts it in its own session and exits, so the monitor leaves
// the launcher's process tree (the detached-supervisor pattern of src/detach.mjs). The stager prints the monitor's pid
// once it is up and exits 0, or exits 1 when the monitor ends first.
const STAGER = `const { spawn } = require('node:child_process');
const fs = require('node:fs');
const [script, log, ...rest] = process.argv.slice(1);
const fd = fs.openSync(log, 'a');
const child = spawn(process.execPath, [script, ...rest], { stdio: ['ignore', fd, fd, 'ipc'], detached: true, windowsHide: true });
child.on('message', (m) => process.stdout.write(String(m), () => process.exit(0)));
child.on('exit', () => process.exit(1));
child.on('error', () => process.exit(1));`;

const lastLine = (file) => { try { return fs.readFileSync(file, 'utf8').trim().split('\n').pop() || 'no log output'; } catch { return 'no log output'; } };

// hb monitor start: { code, line }. Asks the socket first; otherwise starts the monitor and waits up to waitMs for it to
// say it holds the socket, or else for the socket to answer (a monitor started at the same time).
export async function startMonitor(project, { actor, every = MINUTE, waitMs = 15000 } = {}) {
  const running = await askMonitor(project);
  if (running?.pid) return { code: 0, line: `monitor already running (process ${running.pid})` };
  if (running?.busy) return { code: 0, line: `monitor already running (busy: ${running.error})` };
  const deadline = Date.now() + waitMs;
  const logFile = path.join(monitorDir(project), 'monitor.log');
  // The monitor watches from the primary checkout, so removing the linked worktree it was started from never stops it.
  const primary = primaryOf(project);
  // DH-2217: in an hb source checkout the monitor runs the primary checkout's own file, which each activation moves.
  const script = sourceCheckout(primary) ? path.join(primary, 'src/pump-monitor.mjs') : HERE;
  const stager = spawn(process.execPath, ['-e', STAGER, script, logFile, primary, String(every), actor], { cwd: primary, detached: true, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  // The pid the monitor sends once it holds its socket and wrote its files: then it is up, whatever its first reads take.
  const ready = await new Promise((resolve) => {
    let out = '';
    const timer = setTimeout(() => resolve(null), waitMs);
    stager.stdout.on('data', (d) => { out += d; });
    stager.on('error', () => { clearTimeout(timer); resolve(null); });
    stager.on('close', (code) => { clearTimeout(timer); resolve(code === 0 && /^\d+$/.test(out.trim()) ? Number(out.trim()) : null); });
  });
  stager.unref();
  stager.stdout.destroy();
  if (ready) return { code: 0, line: `monitor started (process ${ready})` };
  // A monitor started at the same time may have taken the socket first.
  const winner = await askMonitor(project, { timeoutMs: Math.max(PROBE_MS, deadline - Date.now()) });
  if (winner?.pid) return { code: 0, line: `monitor already running (process ${winner.pid})` };
  if (winner?.busy) return { code: 0, line: `monitor already running (busy: ${winner.error})` };
  return { code: 1, line: `monitor did not start: ${lastLine(logFile)}` };
}

// hb monitor stop: { code, line }. Asks the monitor over its socket with the key from its owner-only key file, then waits
// until the socket no longer answers; it never signals a process. answerMs bounds the wait for a busy monitor's answer.
export async function stopMonitor(project, { waitMs = 15000, answerMs = 60000 } = {}) {
  const silent = { code: 1, line: `the monitor holds its socket but did not answer within ${answerMs / 1000} seconds; nothing was stopped` };
  const running = await askMonitor(project, { timeoutMs: answerMs });
  if (!running) return { code: 0, line: 'monitor not running' };
  if (running.busy) return silent;
  if (!running.pid) return { code: 1, line: `the monitor does not answer (${running.error}); nothing was stopped` };
  let key;
  try { key = fs.readFileSync(path.join(monitorDir(project), 'monitor.key'), 'utf8').trim(); } catch (e) {
    return { code: 1, line: `cannot read the monitor's key file (${e.code ?? e.message}); nothing was stopped` };
  }
  const asked = await askMonitor(project, { request: `stop ${key}`, timeoutMs: answerMs });
  if (asked?.busy) return silent;
  if (asked?.reply?.trim() !== 'stopping') return { code: 1, line: `monitor ${running.pid} refused the stop request; nothing was stopped` };
  for (const deadline = Date.now() + waitMs; Date.now() < deadline;) {
    // A busy answer is a monitor still finishing its last read before it lets go of the socket.
    const still = await askMonitor(project);
    if (!still?.pid && !still?.busy) return { code: 0, line: `monitor stopped (process ${running.pid})` };
    await new Promise((r) => setTimeout(r, 100));
  }
  return { code: 1, line: `monitor ${running.pid} accepted the stop request but still answers after ${waitMs / 1000} seconds` };
}

// hb monitor status: whether a monitor answers, and the pump's state classified here, with the last completed cycle and
// the last delivery output.
export async function monitorStatus(project, { io = defaultIo, now = Date.now(), limits = pumpLimits(project), inBrief = false } = {}) {
  const answer = await askMonitor(project);
  let monitor = { state: 'not running' };
  // DH-2258: the pauses a running monitor recorded, read also while it is busy in the read that follows a wake.
  let json = {};
  if (answer?.pid || answer?.busy) {
    try { json = JSON.parse(fs.readFileSync(path.join(monitorPath(project), 'monitor.json'), 'utf8')) ?? {}; } catch { /* not written yet */ }
  }
  if (answer?.pid) {
    monitor = { state: 'running', pid: answer.pid, lastPollAt: json.lastPollAt ?? null };
    // DH-2217: a monitor still on another release than the primary checkout's active one, and why its own restart failed.
    const active = typeof json.release === 'string' ? primaryRelease(project) : null;
    if (active && json.release !== active) {
      monitor.release = { running: json.release, active };
      if (json.restartFailed?.release === active) monitor.failed = String(json.restartFailed.reason);
    }
    // DH-2233: a monitor still on other hb code than the monitor last read installed where it runs from.
    const installed = json.hbInstalled?.fingerprint;
    if (json.hb?.fingerprint && installed && json.hb.fingerprint !== installed) {
      monitor.hb = { running: hbId(json.hb), installed: hbId(json.hbInstalled) };
      if (json.restartFailed?.hb === installed) monitor.failed = String(json.restartFailed.reason);
    }
  } else if (answer?.busy) monitor = { state: 'busy', reason: answer.error };
  else if (answer) monitor = { state: 'not answering', reason: answer.error };
  const status = io.readStatus(project);
  const holder = await io.probe(project);
  const read = io.readInFlight(project);
  const flight = { runs: read.runs };
  // A fresh Git project has no pump and no engine to ask. A failed home, even the first one, still counts.
  const unconfigured = !status && !holder && !read.unread && read.unavailable.runs === 'Archon runs: no active harness in this project';
  if (!unconfigured && 'runs' in read.unavailable && read.unavailable.runs !== 'not read') {
    if (read.answered || read.runs?.length) flight.warning = '; some Archon homes could not be read';
    else { flight.runs = null; flight.warning = inBrief ? '. See the runs section' : '. Check hb brief'; }
  }
  const pump = classifyPump(status, holder, flight, { ...limits, pauses: json.pauses }, now);
  const known = status && !(status instanceof Error) ? status : null;
  // DH-1758: how the pump was started, for the brief's pump line; null without a status file that records it.
  // DH-2148: an Economy pump's pool caps, with builds its build role's places (capped, or else the pool total).
  const pool = known?.economy === true && Number.isInteger(known.pool?.total) && known.pool.roles ? known.pool : null;
  const settings = known && 'builds' in known ? { builds: pool ? pool.roles.build ?? pool.total : known.builds, grooms: known.grooms, land: known.land === true, ...(pool && { pool }) } : null;
  // DH-2355: the niceness the pump recorded, beside settings; no key when its status records none. DH-2944: the same for
  // the profile it was started with, and DH-2970 for the wait before its next landing.
  return { monitor, pump, lastCycleAt: known?.lastCycleAt ?? null, lastOutput: known?.lastOutput ?? null, settings, ...(known && 'niceness' in known && { niceness: known.niceness }), ...(known && 'profile' in known && { profile: known.profile }), ...(known?.landingWait && { landingWait: known.landingWait }) };
}

export function monitorStatusText(r) {
  const m = r.monitor;
  return [
    m.state === 'running' ? `monitor: running (process ${m.pid}), last poll ${m.lastPollAt ?? 'not yet'}` : `monitor: ${m.state}${m.reason ? ` (${m.reason})` : ''}`,
    ...(m.release ? [`monitor release: ${m.release.running}, not the active ${m.release.active}; ${m.failed ? `its own restart failed (${m.failed}); ` : ''}restart it with hb monitor stop --as <you>, then hb monitor start --as <you>`] : []),
    ...(m.hb ? [`monitor hb: ${m.hb.running}, not the installed ${m.hb.installed}; ${m.failed ? `its own restart failed (${m.failed}); ` : ''}restart it with hb monitor stop --as <you>, then hb monitor start --as <you>`] : []),
    `pump: ${r.pump.state}: ${r.pump.reason}`,
    ...r.pump.unknown.map((w) => `hold unknown: ${w}`),
    `last completed cycle: ${r.lastCycleAt ?? 'none'}`,
    `last output: ${r.lastOutput ? `${r.lastOutput.kind} ${r.lastOutput.ref} at ${r.lastOutput.at}` : 'none'}`,
  ].join('\n');
}

if (!compiled && isMain(import.meta.url)) await main(process.argv.slice(2));
