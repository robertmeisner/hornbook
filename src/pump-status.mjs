// DH-1594: what a running pump is doing, for an outside observer. observePump runs pump() with its own lock, drift, sleep
// and io, each wrapping the one the pump would use and answering exactly what it answers, and writes
// monitor/pump-status.json in the state folder of the project's primary checkout only while it holds the pump lock.
// No scheduler, launch, quota or hold rule is copied here, and nothing is read from the pump's lines.
import fs from 'node:fs';
export { pumpLockAddress } from './local-socket.mjs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { git } from '../components/backlog/lib/ledger.mjs';
import { workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { workflowSteps } from './run-effort.mjs';
import { statePath } from './names.mjs';
import { profileAdmission } from './launch-admission.mjs';
import { forgetWhole } from './release-whole.mjs';
import { GROOMS, hbDrift, hbState, projectIo, pump, pumpLock, pumpSleep, startState } from './pump.mjs';
import { routeKey } from './route-hold.mjs';
import { currentNiceness } from './pump-priority.mjs';
import { pumpMissing } from './pump-path.mjs';

const real = (dir) => { try { return fs.realpathSync(dir); } catch { return null; } };

// The Git directory a checkout's own .git names: a folder, or a gitdir: pointer file.
function gitDirOf(checkout) {
  const dot = path.join(checkout, '.git');
  if (fs.statSync(dot).isDirectory()) return dot;
  return path.resolve(checkout, fs.readFileSync(dot, 'utf8').replace(/[\r\n]+$/, '').replace(/^gitdir: /, ''));
}

// The primary checkout of the project's repository, found by hb's workflow routing resolver (a --separate-git-dir
// checkout included) and verified to own the shared Git directory: a checkout that cannot be proven is refused, never
// guessed from the folder above the Git directory. Resolved once per process and project, a refusal included.
const primaries = new Map();
export function primaryOf(project) {
  const key = path.resolve(project);
  if (!primaries.has(key)) {
    let found;
    try {
      const common = commonDir(project);
      if (!common) throw new Error('no Git common directory');
      const primary = workflowConfig(project, git).primary;
      let own = null;
      try { own = real(gitDirOf(primary)); } catch { /* no .git: not proven */ }
      if (!own || own !== real(common)) throw new Error('its Git directory is not the shared one');
      found = primary;
    } catch (e) { found = new Error(`cannot identify the project's primary checkout (${e.message})`); }
    primaries.set(key, found);
  }
  const found = primaries.get(key);
  if (found instanceof Error) throw found;
  return found;
}

// The monitor folder's path in the primary checkout's state folder, never created: for reads, which write nothing.
export const monitorPath = (project) => statePath(primaryOf(project), 'monitor');

// The monitor folder, created with a .gitignore of * so it and everything in it stay out of git status (and so out of
// hb release's untracked-path refusal) before any release ignores it.
export function monitorDir(project) {
  const dir = monitorPath(project);
  fs.mkdirSync(dir, { recursive: true });
  const ignore = path.join(dir, '.gitignore');
  if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
  return dir;
}

// The status file a pump of this project writes, parsed; null when there is none or it cannot be read.
export function readPumpStatus(project) {
  try { return JSON.parse(fs.readFileSync(path.join(monitorPath(project), 'pump-status.json'), 'utf8')); } catch { return null; }
}

// Calls fn and hands its answer, or what it threw, to ok or fail, for a promise once it settles; returns or throws
// exactly what fn did.
function tap(fn, self, args, ok, fail = () => {}) {
  let out;
  try { out = fn.apply(self, args); } catch (e) { fail(e); throw e; }
  if (typeof out?.then === 'function') out.then(ok, fail);
  else ok(out);
  return out;
}

// hb pump with its status file. Same arguments and result as pump(), and handOver(args, held): the hand-over that takes
// the lock still held, where pump()'s own reexec(args) is called after its release.
export function observePump(project, actor, options = {}) {
  // An explicit --profile judges holds and pacing on that profile's own route and account (DH-1593).
  const env = options.env ?? process.env;
  const io = options.io ?? profileAdmission(projectIo(project, actor, options.economy), project, options.profile, { env });
  const lock = options.lock ?? pumpLock;
  // An economy pump's reader also reads the agent pool caps, so the hand-over agrees with pump()'s own check (DH-2254).
  const drift = options.drift ?? (() => hbState(project, { economy: options.economy }));
  const sleep = options.sleep ?? pumpSleep;
  // Without a profile, the routes a workflow's hold read covers: the routes its installed steps select, as projectIo
  // reads them. With one, only the read's own scope proves anything (DH-1593).
  const profiled = options.profile !== undefined;
  const routesOf = options.holdRoutes ?? ((workflow) => [...new Set(workflowSteps(project, workflow).map((s) => routeKey(s.provider, s.model)).filter(Boolean))]);
  const now = () => new Date().toISOString();
  // status is null until the lock is held and again after its release write: nothing is written outside that window.
  let status = null, warned = false;
  // read: the workflows whose holds this cycle read, each with the routes that read proves free of any hold it did not
  // list; a failed read, or one whose routes cannot be named, proves nothing and is left out.
  let seen, first = true, handoff = false, open = false, held = [], read = [];
  // A continuous pump (DH-1605) has no limit, so any end but a hand-over is an error; failed marks a wrapped drift,
  // sleep or io.max that threw or rejected, so a finite pump that crashed does not read as one that ran its limit.
  const continuous = options.continuous === true;
  let failed = false;
  const fail = () => { failed = true; };
  // The lock a hand-over keeps (DH-1606): { write, end } until options.handOver(args, held) takes it.
  let deferred = null, detach;
  const write = (changes = {}) => {
    if (!status) return;
    Object.assign(status, changes);
    try {
      const file = path.join(monitorDir(project), 'pump-status.json');
      const temp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(temp, `${JSON.stringify(status, null, 2)}\n`);
      fs.renameSync(temp, file);
    } catch (e) {
      if (!warned) { warned = true; process.stderr.write(`hb pump: the pump status file could not be written (${e.message}); the pump goes on without it\n`); }
    }
  };
  // Output and landing changes are written as they happen, so a long lane check or release never looks like a stalled cycle.
  const output = (kind, ref) => write({ lastOutput: { at: now(), kind, ref } });
  const landing = (since) => { if (status && status.landingSince !== since) write({ landingSince: since }); };
  const startCycle = (changes = {}) => {
    // The release folder can lose files between two cycles, so each one asks again.
    forgetWhole();
    open = true;
    held = [];
    read = [];
    write({ ...changes, cycle: status ? status.cycle + 1 : 0, phase: 'cycle', phaseAt: now(), niceness: currentNiceness() });
  };

  const observedLock = async (...args) => {
    const release = await lock(...args);
    const prior = readPumpStatus(project);
    const previous = prior?.lastOutput;
    const at = now();
    status = {
      schema: 1, pid: process.pid, actor: actor ?? null, release: null, startedAt: at, intervalMs: options.intervalMs ?? null,
      limit: continuous ? null : options.once ? 1 : options.cycles ?? null, cycle: 0, phase: 'starting', phaseAt: at, lastCycleAt: null,
      lastOutput: previous && typeof previous === 'object' && previous.kind && previous.ref ? previous : null,
      // DH-1758: how the pump was started (builds from the ledger when not named, set by io.max), and when it last
      // warned that landing is the bottleneck, carried like lastOutput so a restarted pump keeps the daily rhythm.
      builds: options.builds ?? null, grooms: options.grooms ?? GROOMS, land: options.land === true,
      flowWarnedAt: typeof prior?.flowWarnedAt === 'string' ? prior.flowWarnedAt : null,
      // DH-3017: the delivery reports it asked the coordinator about, and the optimisation entries it found not measured on a day.
      askedReports: Array.isArray(prior?.askedReports) ? prior.askedReports : [],
      unmeasured: Array.isArray(prior?.unmeasured?.ids) ? prior.unmeasured : null,
      // DH-2980: the open requests the last pump left; this one judges them in its first full cycle.
      requests: prior?.requests ?? null,
      // DH-2355: the niceness it runs at, refreshed at each cycle write (null on Windows).
      niceness: currentNiceness(),
      // DH-2430: the commands its checks need that its own PATH lacks, read once here (no key on Windows).
      missingCommands: pumpMissing(project, options.env?.PATH ?? process.env.PATH),
      held: [], holdsRead: null, landingSince: null, endedReason: null, ...(profiled && { profile: options.profile }), ...(continuous && { continuous: true }),
      // DH-2144: a pump that starts work by the agent pool's role places; DH-2148: and the caps it runs by, for the brief.
      ...(options.economy && { economy: true, pool: { total: options.economy.total, roles: options.economy.roles } }),
    };
    write();
    return (...rest) => {
      // The last write, then the release: nothing is written after it.
      const end = (changes) => {
        const at = now();
        write({ phaseAt: at, landingSince: null, ...(open && { lastCycleAt: at, held, holdsRead: { at, workflows: read } }), ...changes });
        detach?.();
        status = null;
        return release(...rest);
      };
      // DH-1606: a hand-over keeps the lock and its status; the hand-over module ends both. A pump whose private route
      // stopped hands nothing over.
      const stopped = options.route?.stopped();
      if (options.handOver && handoff && !stopped) { deferred = { write: (changes) => write({ phaseAt: now(), ...changes }), end }; return; }
      return end({ phase: handoff && !stopped ? 'handoff' : 'ended', endedReason: stopped ? options.route.endedReason() : handoff ? 'handoff' : !status.cycle || continuous || failed ? 'error' : 'limit' });
    };
  };
  // The first read starts cycle 1; each later read starts the next cycle, unless it finds hb changed: then the pump
  // hands over and the release write says so.
  const observedDrift = (...args) => {
    const value = tap(drift, undefined, args, () => {}, fail);
    if (first) { first = false; detach = options.onStart?.(status.builds); seen = startState(value, options.economy); startCycle({ release: value?.release ?? null }); }
    else if (hbDrift(seen, value)) handoff = true;
    else startCycle();
    return value;
  };
  // The pump sleeps only after a cycle that is not its last.
  const observedSleep = (ms, wake) => {
    const at = now();
    write({ lastCycleAt: at, intervalMs: ms, held, holdsRead: { at, workflows: read }, phase: 'sleeping', phaseAt: at, niceness: currentNiceness() });
    open = false;
    return tap(sleep, undefined, [ms, wake], () => {}, fail);
  };

  const wrapped = Object.create(io);
  if (io.max) wrapped.max = (...args) => tap(io.max, io, args, (n) => { if (status && status.builds === null) write({ builds: n }); }, fail);
  wrapped.flowWarnedAt = () => status?.flowWarnedAt ?? null;
  wrapped.flowWarned = (at) => write({ flowWarnedAt: at });
  wrapped.askedReports = () => status?.askedReports ?? [];
  wrapped.reportsAsked = (ids) => write({ askedReports: ids });
  wrapped.unmeasured = () => status?.unmeasured ?? null;
  wrapped.foundUnmeasured = (unmeasured) => write({ unmeasured });
  wrapped.openRequests = () => status?.requests ?? null;
  wrapped.requests = (list) => write({ requests: list });
  // DH-2970: the wait before a landing, for hb brief's pump line; written only when it changed.
  wrapped.gathering = (wait) => { if (status && JSON.stringify(status.landingWait ?? null) !== JSON.stringify(wait)) write({ landingWait: wait }); };
  if (io.start) wrapped.start = (...args) => tap(io.start, io, args, (r) => { if (r?.run) output('run-started', r.run); });
  if (io.handoff) wrapped.handoff = (...args) => tap(io.handoff, io, args, (r) => { if (r?.state === 'started' && r.successor) output('run-started', r.successor); });
  if (io.holds) {
    // holdsRead says which workflows' holds a completed cycle read (stamped with its lastCycleAt), so an observer tells a
    // released hold from one a cycle did not read: held alone is empty in both.
    const record = (workflow, entries, proof = null) => {
      held = [...held.filter((h) => h.workflow !== workflow), ...entries];
      read = [...read.filter((r) => r.workflow !== workflow), ...(proof ? [proof] : [])];
    };
    const covered = (workflow) => { try { return { workflow, routes: routesOf(workflow) }; } catch { return null; } };
    // A profiled read proves only its own scope, the routes, domain and profile it read with; one with no scope, nothing.
    const scoped = (workflow, scope) => scope && { workflow, routes: scope.routes, domain: scope.domain, profile: scope.profile };
    wrapped.holds = (workflow, ...rest) => tap(io.holds, io, [workflow, ...rest], (found) => record(workflow,
      (found ?? []).map((h) => ({ workflow, route: h?.route ?? null, until: h?.until ?? null, ...(profiled && { domain: h?.domain ?? null }) })),
      profiled ? scoped(workflow, found?.scope) : covered(workflow)),
    () => record(workflow, [{ workflow, unknown: true }]));
  }
  if (io.lane) {
    // A landing begins with prep and ends when prep is refused, drop settles or land answers; a land that throws keeps
    // it, since refresh and a second land may follow. The pump begins a landing only after the last one ended, and each
    // begins with status. Only that read clears a landing left to the coordinator. A status read after a refusal
    // is still part of the current attempt. A land whose release may follow (the io
    // has release and releaseOn) keeps it until releaseOn says no or the release settles.
    const clear = () => landing(null);
    const releaseMayFollow = typeof io.release === 'function' && typeof io.releaseOn === 'function';
    wrapped.lane = (sub, ...rest) => {
      if (sub === 'status' && !rest[1]?.afterRefusal) clear();
      if (sub === 'prep') landing(now());
      else if (sub === 'check' && !status?.landingSince) landing(now()); // an early landing checked again (DH-2999)
      const [ok, fail] = {
        prep: [() => {}, clear],
        drop: [clear, clear],
        land: [(r) => {
          if (r?.ok === false) return clear();
          output('landed', r?.integrated ?? null);
          if (!releaseMayFollow) clear();
        }, () => {}],
      }[sub] ?? [() => {}, () => {}];
      return tap(io.lane, io, [sub, ...rest], ok, fail);
    };
    if (releaseMayFollow) {
      wrapped.releaseOn = (...args) => tap(io.releaseOn, io, args, (on) => { if (!on) clear(); }, clear);
      wrapped.release = (...args) => tap(io.release, io, args, clear, clear);
    }
  }
  const reexec = options.handOver ? (args) => { const held = deferred; deferred = null; return options.handOver(args, held); } : options.reexec;
  // A hand-over that never reached reexec still ends its status and releases the lock.
  return pump(project, actor, { ...options, io: wrapped, lock: observedLock, drift: observedDrift, sleep: observedSleep, reexec })
    .finally(() => deferred?.end({ phase: 'ended', endedReason: 'error' }));
}
