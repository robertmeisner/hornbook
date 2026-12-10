// hornbook-maintain's upkeep kinds (DH-1676), registered in maintain-evidence.mjs's COLLECTORS. Each collector only reads:
// /proc, git and hb's ledger reads on HB_CLI, every one with --no-fetch, so the gather never contacts origin. It ends no
// process, releases no claim, archives no entry and merges no task. The fields maintain-guard.mjs reads: a process's pid
// and startTime (field 22 of /proc/<pid>/stat), and a ledger entry's id (an overlap's is "<a>+<b>", with tasks: [a, b]).
// This module imports nothing from maintain-evidence.mjs, which imports it.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';

const HOUR = 3600000;
export const IDLE_HOURS = 72;
// Linux reports /proc times in USER_HZ, which is 100 on every architecture Linux supports for user space.
const TICKS = 100;
const PROC = '/proc';
const HB_LONG_RUNNING = new Set(['ui', 'pump', 'watch']);
const ENDED = new Set(['DONE', 'CLOSED']);
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

function git(cwd, args) {
  const r = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').pop()}`);
  return r.stdout;
}

// --- processes ---

// Fields 3 onward of /proc/<pid>/stat (the command name in brackets may hold spaces), or null when the process ended.
function stat(pid) {
  try { const s = fs.readFileSync(`${PROC}/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2).split(' '); } catch { return null; }
}
const argv = (pid) => { try { return fs.readFileSync(`${PROC}/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean); } catch { return []; } };
const ownerUid = (status) => Number(status.match(/^Uid:\s+(\d+)/m)?.[1]);
const leftToInit = (ppid) => ppid === 1 || ['init', '/init'].includes(argv(ppid)[0]);
// hb ui, hb pump and hb watch run for hours on purpose (an argument naming hb, followed by one of those commands), and so
// does the supervisor of each hb run in progress (src/detach.mjs --supervise).
export const hbLongRunning = (args) => args.some((a, i) => (/(^|[\\/])hb(\.mjs)?$/.test(a) && HB_LONG_RUNNING.has(args[i + 1]))
  || (/(^|[\\/])src[\\/]detach\.mjs$/.test(a) && args.includes('--supervise')));
function ancestors() {
  const out = new Set();
  for (let pid = process.pid; pid > 1 && !out.has(pid);) { out.add(pid); pid = Number(stat(pid)?.[1]); }
  return out;
}
// Listening TCP sockets of this network namespace, socket inode to port.
function listening() {
  const out = new Map();
  for (const file of ['tcp', 'tcp6']) {
    let lines = [];
    try { lines = fs.readFileSync(`${PROC}/net/${file}`, 'utf8').trim().split('\n').slice(1); } catch { continue; }
    for (const line of lines) {
      const f = line.trim().split(/\s+/);
      if (f[3] === '0A') out.set(f[9], parseInt(f[1].split(':')[1], 16));
    }
  }
  return out;
}

function processes(ctx) {
  ctx.source(PROC);
  const pids = fs.readdirSync(PROC).filter((n) => /^\d+$/.test(n)).map(Number);
  const roots = new Set([ctx.project, ...git(ctx.project, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)), ctx.workspace]
    .filter(Boolean).flatMap((r) => [path.resolve(r), real(r)]));
  const names = (s) => [...roots].some((r) => s === r || s.endsWith(r) || s.includes(r + path.sep));
  const mine = ancestors();
  const bootMs = Number(fs.readFileSync(`${PROC}/stat`, 'utf8').match(/^btime (\d+)/m)[1]) * 1000;
  let ports = null;
  const out = [];
  for (const pid of pids) {
    let status;
    try { status = fs.readFileSync(`${PROC}/${pid}/status`, 'utf8'); } catch { continue; }
    if (ownerUid(status) !== ctx.uid || mine.has(pid)) continue;
    const s = stat(pid);
    if (!s || !leftToInit(Number(s[1])) || Number(s[4]) !== 0) continue;
    const args = argv(pid);
    if (!args.length || hbLongRunning(args)) continue;
    let cwd = null;
    try { cwd = fs.readlinkSync(`${PROC}/${pid}/cwd`); } catch { /* ended or unreadable */ }
    if (!(cwd && names(cwd)) && !args.some(names)) continue;
    ports ??= listening();
    const held = new Set();
    try {
      for (const fd of fs.readdirSync(`${PROC}/${pid}/fd`)) {
        const inode = (() => { try { return fs.readlinkSync(`${PROC}/${pid}/fd/${fd}`).match(/^socket:\[(\d+)\]$/)?.[1]; } catch { return null; } })();
        if (inode && ports.has(inode)) held.add(ports.get(inode));
      }
    } catch { /* fds unreadable: no ports known */ }
    const startedMs = bootMs + (Number(s[19]) / TICKS) * 1000;
    out.push({
      pid, startTime: s[19], startedAt: iso(startedMs), ageSeconds: Math.max(0, Math.round((ctx.now - startedMs) / 1000)),
      rssBytes: Number(status.match(/^VmRSS:\s+(\d+)\s+kB/m)?.[1] ?? 0) * 1024, ports: [...held].sort((a, b) => a - b),
      command: args.join(' '), cwd,
    });
  }
  return out.sort((a, b) => a.pid - b.pid);
}

// --- ledger reads ---

// One `hb task reads` call; the answer of each read in order, or an Error for one that failed.
function hbReads(ctx, reads) {
  const cli = process.env.HB_CLI;
  if (!cli) throw new Error('HB_CLI is not set: start this workflow with hb run, which sets it');
  const args = ['task', 'reads', '--json', '--no-fetch', '--project', ctx.project, ...reads.flatMap((r) => ['--', ...r, '--json', '--no-fetch'])];
  const r = spawnSync(process.execPath, [cli, ...args], { cwd: ctx.project, encoding: 'utf8', windowsHide: true, maxBuffer: 256 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`hb task reads failed: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').pop()}`);
  return JSON.parse(r.stdout).results.map((x) => {
    if (x.status !== 0) return new Error(`hb task ${x.args.join(' ')} failed: ${(x.stderr || `exit ${x.status}`).trim().split('\n').pop()}`);
    try { return JSON.parse(x.stdout); } catch (e) { return new Error(`hb task ${x.args.join(' ')}: ${e.message}`); }
  });
}
const answer = (v) => { if (v instanceof Error) throw v; return v; };

// The task list, claims and optimisation log, read in one hb call per gather: ctx.du is made once per gather.
const ledgers = new WeakMap();
function ledger(ctx) {
  if (!ledgers.has(ctx.du)) {
    let v;
    try {
      const [list, who, optimise] = hbReads(ctx, [['list'], ['who'], ['optimise', 'list', '--now', iso(ctx.now)]]);
      v = { list, who, optimise };
    } catch (e) { v = { list: e, who: e, optimise: e }; }
    ledgers.set(ctx.du, v);
  }
  const v = ledgers.get(ctx.du);
  for (const k of Object.keys(v)) if (!(v[k] instanceof Error)) ctx.source(`hb task ${k === 'optimise' ? 'optimise list' : k} --json --no-fetch`);
  return v;
}

// The tasks the workspace has a run in progress for: a provenance.json and no finishing verdict in runs.jsonl.
function tasksInProgress(ctx) {
  if (!ctx.workspace) throw new Error('the Archon workspace folder is not known, so runs in progress cannot be read: pass --workspace');
  const journal = statePath(ctx.project, 'runs.jsonl');
  ctx.source(journal);
  const finished = new Set();
  let lines = [];
  try { lines = fs.readFileSync(journal, 'utf8').split('\n'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  for (const line of lines) {
    try { const r = JSON.parse(line); if (r?.run && ['passed', 'blocked', 'interrupted'].includes(r.verdict)) finished.add(r.run); } catch { /* a blank or partial line */ }
  }
  const runs = path.join(ctx.workspace, 'artifacts', 'runs');
  ctx.source(runs);
  const out = new Set();
  for (const name of fs.readdirSync(runs)) {
    if (finished.has(name)) continue;
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(runs, name, 'provenance.json'), 'utf8')); } catch { continue; }
    const task = String(p?.task ?? '').match(/^(?:Backlog task )?([A-Za-z][A-Za-z0-9]*-\d+)\b/)?.[1];
    if (task) out.add(task);
  }
  return out;
}

// Newest commit time (ms) of a branch, local or origin's as last fetched; null when neither exists.
function lastCommit(ctx, branch) {
  const refs = [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
  const times = git(ctx.project, ['for-each-ref', '--format=%(refname) %(committerdate:unix)', ...refs]).trim().split('\n')
    .map((l) => l.split(' ')).filter(([ref]) => refs.includes(ref)).map(([, t]) => Number(t) * 1000);
  return times.length ? Math.max(...times) : null;
}

// Two path lists overlap where an entry equals or contains the other ("." contains every path); the narrower entries.
export function sharedPaths(a, b) {
  const within = (p, dir) => dir === '.' || p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);
  const out = new Set();
  for (const x of a) for (const y of b) {
    if (within(y, x)) out.add(y);
    else if (within(x, y)) out.add(x);
  }
  return [...out].sort();
}

export const UPKEEP = {
  processes,
  optimisation(ctx) {
    return (answer(ledger(ctx).optimise).entries ?? []).filter((e) => e.flagged)
      .map((e) => ({ id: e.id, option: e.option, status: e.status, weight: e.weight, lastConfirmed: e.lastConfirmed ?? null }));
  },
  claims(ctx) {
    const claims = answer(ledger(ctx).who).claims ?? [];
    if (!claims.length) return [];
    const running = tasksInProgress(ctx);
    ctx.source('git for-each-ref of the task branches');
    const out = [];
    for (const c of claims) {
      if (running.has(c.task)) continue;
      const commit = c.branch ? lastCommit(ctx, c.branch) : null;
      // A claim made in the last 72 h is fresh even on a branch with no new commit yet.
      const last = Math.max(commit ?? 0, Date.parse(c.since) || 0);
      if (ctx.now - last <= IDLE_HOURS * HOUR) continue;
      out.push({ id: c.task, branch: c.branch ?? null, claimant: c.actor?.id ?? null, since: c.since ?? null, lastCommit: iso(commit ?? NaN), idleHours: Math.floor((ctx.now - last) / HOUR) });
    }
    return out;
  },
  overlaps(ctx) {
    const open = (answer(ledger(ctx).list).tasks ?? []).filter((t) => !ENDED.has(t.stage) && !t.children?.length);
    if (open.length < 2) return [];
    const shows = hbReads(ctx, open.map((t) => ['show', t.id]));
    ctx.source('hb task show <id> --json --no-fetch of each open task');
    const withPaths = open.map((t, i) => ({ id: t.id, paths: [].concat(answer(shows[i]).meta?.paths ?? []) })).filter((t) => t.paths.length);
    const out = [];
    for (let i = 0; i < withPaths.length; i++) for (let j = i + 1; j < withPaths.length; j++) {
      const [a, b] = [withPaths[i], withPaths[j]];
      const paths = sharedPaths(a.paths, b.paths);
      if (paths.length) out.push({ id: `${a.id}+${b.id}`, tasks: [a.id, b.id], paths });
    }
    return out;
  },
};
