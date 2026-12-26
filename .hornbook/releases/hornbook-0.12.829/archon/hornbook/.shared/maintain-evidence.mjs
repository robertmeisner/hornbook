#!/usr/bin/env node
// hornbook-maintain's evidence step (DH-1675). `gather <artifacts>` writes evidence.json: what fills the disk, from read-only
// file system and git reads. It never runs hb clean (whose listing fetches and prunes origin's refs), never reads the
// network and writes nothing but evidence.json in <artifacts>. Each kind is a list (empty when there is nothing of it) or
// { unavailable: <reason> } when its source could not be read; `disk` is one measured value.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gitObjectSigns } from './git-objects.mjs';
import { statePath } from './names.mjs';
import { UPKEEP } from './maintain-upkeep.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const GB = 1e9;
export const MARK = 'hornbook-maintain';
// hb lane check, hb integrate and an acceptance packet make these under the system temporary folder (src/clean.mjs TEMPS).
export const CHECK_TEMPS = ['hb-lane-check-', 'hb-integrate-', 'hb-acceptance-'];
const GIT_TEMP = /^tmp_(pack|obj|idx)_/;
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

// Claude Code names a session temp folder by its working folder with every character other than a letter or digit turned into -.
export const slug = (dir) => dir.replace(/[^A-Za-z0-9]/g, '-');

function git(cwd, args) {
  const r = spawnSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').pop()}`);
  return r.stdout;
}

// Size and newest change of a folder tree, without following links; each folder is read once per gather. `recent` holds
// the bytes of files directly in a folder changed in the last day, for topWriters.
function sizer(now) {
  const memo = new Map();
  const recent = new Map();
  const du = (dir) => {
    if (memo.has(dir)) return memo.get(dir);
    let bytes = 0, newest = 0, direct = 0, entries = [];
    try { newest = fs.lstatSync(dir).mtimeMs; entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { /* gone or unreadable: counts as empty */ }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const sub = du(p); bytes += sub.bytes; newest = Math.max(newest, sub.newest); continue; }
      let st;
      try { st = fs.lstatSync(p); } catch { continue; }
      bytes += st.size; newest = Math.max(newest, st.mtimeMs);
      if (st.mtimeMs > now - DAY) direct += st.size;
    }
    if (direct) recent.set(dir, direct);
    const out = { bytes, newest };
    memo.set(dir, out);
    return out;
  };
  return { du, recent };
}
const sized = (du, dir) => { const { bytes, newest } = du(dir); return { path: dir, bytes, newest: iso(newest) }; };
const inside = (a, b) => a === b || a.startsWith(b.endsWith(path.sep) ? b : b + path.sep);
const readable = (dir) => { fs.readdirSync(dir); return dir; };
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const runDirs = (ctx) => {
  const runs = path.join(ctx.workspace, 'artifacts', 'runs');
  ctx.source(runs);
  return fs.readdirSync(runs).map((n) => path.join(runs, n));
};
function needWorkspace(ctx) {
  if (!ctx.workspace) throw new Error('the Archon workspace folder is not known: give <artifacts> as <workspace>/artifacts/runs/<run> or pass --workspace');
}

// The linked worktrees of this repository, as git worktree list --porcelain gives them (the main checkout first, left out).
function worktreeList(ctx) {
  ctx.source('git worktree list --porcelain');
  const [, ...linked] = git(ctx.project, ['worktree', 'list', '--porcelain']).split(/\r?\n\r?\n/).filter((b) => b.trim()).map((block) => {
    const f = Object.fromEntries(block.split(/\r?\n/).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]));
    return { path: f.worktree, branch: f.branch ? f.branch.replace(/^refs\/heads\//, '') : null, prunable: 'prunable' in f };
  });
  return linked;
}

// The registration point: one read-only collector per kind, called with the gather's context. DH-1676 adds its kinds here.
export const COLLECTORS = {
  worktrees(ctx) {
    return worktreeList(ctx).map((w) => ({
      ...sized(ctx.du, w.path), branch: w.branch, prunable: w.prunable,
      codex: Boolean(w.branch?.startsWith('codex/') || w.path.split(/[\\/]/).includes('.codex')),
    }));
  },
  checkTemp(ctx) {
    ctx.source(ctx.tmp);
    return fs.readdirSync(ctx.tmp).filter((n) => CHECK_TEMPS.some((p) => n.startsWith(p))).sort().map((n) => sized(ctx.du, path.join(ctx.tmp, n)));
  },
  agentTemp(ctx) {
    const dir = path.join(ctx.tmp, `claude-${ctx.uid}`);
    ctx.source(dir);
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    const exact = new Set();
    for (const p of [ctx.project, ...worktreeList(ctx).map((w) => w.path)]) {
      exact.add(slug(path.resolve(p)));
      try { exact.add(slug(fs.realpathSync(p))); } catch { /* a missing worktree keeps its listed path */ }
    }
    const under = ctx.workspace ? `${slug(path.resolve(ctx.workspace))}-` : null;
    return names.filter((n) => exact.has(n) || (under && n.startsWith(under))).sort().map((n) => sized(ctx.du, path.join(dir, n)));
  },
  gitTemp(ctx) {
    ctx.source('git rev-parse --git-common-dir');
    const objects = path.join(path.resolve(ctx.project, git(ctx.project, ['rev-parse', '--git-common-dir']).trim()), 'objects');
    ctx.source(objects);
    const out = [];
    for (const e of fs.readdirSync(objects, { recursive: true, withFileTypes: true })) {
      if (!e.isFile() || !GIT_TEMP.test(e.name)) continue;
      const p = path.join(e.parentPath, e.name);
      const st = fs.lstatSync(p);
      if (st.mtimeMs < ctx.now - HOUR) out.push({ path: p, bytes: st.size, newest: iso(st.mtimeMs) });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  },
  // git count-objects -v gives loose objects in KiB; reported beside gitTemp, since loose objects are not temp files.
  gitLoose(ctx) {
    ctx.source('git count-objects -v');
    const f = Object.fromEntries(git(ctx.project, ['count-objects', '-v']).trim().split('\n').map((l) => l.split(': ')).map(([k, v]) => [k, Number(v)]));
    return { count: f.count, bytes: f.size * 1024, garbageBytes: f['size-garbage'] * 1024 };
  },
  // An abandoned maintenance lock and a pile-up of loose objects, as { signs, unavailable? }; the report prints the texts.
  gitPacking(ctx) {
    ctx.source('objects/maintenance.lock and the names in the object folders');
    return gitObjectSigns(ctx.project, { now: ctx.now, ...ctx.gitObjects });
  },
  releases(ctx) {
    const state = statePath(ctx.project);
    const dir = path.join(state, 'releases');
    ctx.source(dir);
    let names;
    try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
    if (!names.length) return [];
    const keep = new Set();
    const activeFile = path.join(state, 'active.json');
    ctx.source(activeFile);
    const active = readJson(activeFile);
    keep.add(active.release).add(active.previous);
    // A run in progress has a provenance.json and no finishing verdict in runs.jsonl; a paused run still holds its release.
    needWorkspace(ctx);
    const finished = new Set();
    const journal = path.join(state, 'runs.jsonl');
    ctx.source(journal);
    let lines = [];
    try { lines = fs.readFileSync(journal, 'utf8').split('\n'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of lines) {
      try { const r = JSON.parse(line); if (r?.run && ['passed', 'blocked', 'interrupted'].includes(r.verdict)) finished.add(r.run); } catch { /* a blank or partial line */ }
    }
    for (const run of runDirs(ctx)) {
      if (finished.has(path.basename(run))) continue;
      try { keep.add(readJson(path.join(run, 'provenance.json')).release); } catch { /* no provenance: not an hb run */ }
    }
    return names.filter((n) => !keep.has(n)).sort().map((n) => ({ name: n, ...sized(ctx.du, path.join(dir, n)) }));
  },
  runRecords(ctx) {
    needWorkspace(ctx);
    const out = [];
    for (const dir of [path.join(ctx.workspace, 'artifacts', 'runs'), path.join(ctx.workspace, 'logs')]) {
      ctx.source(dir);
      let n;
      try { n = fs.readdirSync(dir).length; } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
      out.push({ ...sized(ctx.du, dir), entries: n });
    }
    const journal = statePath(ctx.project, 'runs.jsonl');
    ctx.source(journal);
    try { const st = fs.lstatSync(journal); out.push({ path: journal, bytes: st.size, newest: iso(st.mtimeMs) }); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return out;
  },
  // Bytes per hour is the drop in free bytes since the newest earlier maintenance evidence.json; null with none.
  disk(ctx) {
    ctx.source('free bytes of the project file system');
    const freeBytes = ctx.free();
    let prev = null;
    if (ctx.workspace) {
      for (const run of runDirs(ctx)) {
        if (path.resolve(run) === path.resolve(ctx.outDir)) continue;
        let e;
        try { e = readJson(path.join(run, 'evidence.json')); } catch { continue; }
        const at = Date.parse(e?.at);
        if (e?.evidence === MARK && Number.isFinite(e.disk?.freeBytes) && at < ctx.now && (!prev || at > prev.at)) prev = { at, freeBytes: e.disk.freeBytes, file: path.join(run, 'evidence.json') };
      }
    }
    const hours = prev ? (ctx.now - prev.at) / HOUR : 0;
    const bytesPerHour = hours > 0 ? (prev.freeBytes - freeBytes) / hours : null;
    const hoursUntilFull = bytesPerHour > 0 ? freeBytes / bytesPerHour : null;
    return {
      freeBytes, bytesPerHour, hoursUntilFull, since: prev ? iso(prev.at) : null, previous: prev?.file ?? null,
      crisis: freeBytes < 20 * GB || (hoursUntilFull !== null && hoursUntilFull < 12),
    };
  },
  // Bytes in files directly inside each folder (not its subfolders) changed in the last 24 hours, the ten largest.
  topWriters(ctx) {
    const roots = [ctx.project, statePath(ctx.project), ctx.workspace].filter((r) => r && (r === ctx.project || fs.existsSync(r)));
    for (const r of roots) { ctx.source(r); ctx.du(readable(r)); }
    return [...ctx.recent].filter(([dir]) => roots.some((r) => inside(dir, r)))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10).map(([dir, bytes]) => ({ path: dir, bytes }));
  },
  ...UPKEEP, // processes, optimisation, claims, overlaps (DH-1676)
};

// The workspace a run's artifacts folder lies in: <workspace>/artifacts/runs/<run>.
const workspaceOf = (outDir) => {
  const runs = path.dirname(path.resolve(outDir));
  return path.basename(runs) === 'runs' && path.basename(path.dirname(runs)) === 'artifacts' ? path.dirname(path.dirname(runs)) : null;
};
// The checkout whose state folder holds the releases: the main worktree of a run worktree, else this folder.
function mainCheckout(cwd) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd, encoding: 'utf8', windowsHide: true });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return path.basename(common) === '.git' ? path.dirname(common) : cwd;
}

// Injectable: now (ms), tmp (the system temporary folder), free() (free bytes), uid and gitObjects (gitObjectSigns' options),
// so tests use neither clock nor disk.
export function gather(outDir, {
  project = mainCheckout(process.cwd()), workspace = workspaceOf(outDir), now = Date.now(), tmp = os.tmpdir(),
  free = () => { const s = fs.statfsSync(project); return s.bavail * s.bsize; }, uid = process.getuid?.() ?? 0, gitObjects,
} = {}) {
  project = path.resolve(project);
  const { du, recent } = sizer(now);
  const sources = [];
  const out = { evidence: MARK, at: iso(now), project, workspace: workspace && path.resolve(workspace), sources };
  for (const [kind, collect] of Object.entries(COLLECTORS)) {
    const ctx = { project, workspace: out.workspace, outDir, now, tmp, free, uid, gitObjects, du, recent, source: (read) => sources.push({ kind, read }) };
    try { out[kind] = collect(ctx); } catch (e) { out[kind] = { unavailable: e.message }; }
  }
  fs.writeFileSync(path.join(outDir, 'evidence.json'), `${JSON.stringify(out, null, 2)}\n`);
  return out;
}

// Node gives import.meta.url with symlinks resolved, so the script path is compared resolved too.
const isMain = () => { try { return pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; } };
if (isMain()) {
  const [cmd, outDir, ...rest] = process.argv.slice(2);
  const opt = (name) => { const i = rest.indexOf(`--${name}`); return i < 0 ? undefined : rest[i + 1]; };
  try {
    if (cmd !== 'gather' || !outDir) throw new Error('usage: maintain-evidence.mjs gather <artifacts dir> [--project dir] [--workspace dir]');
    const out = gather(outDir, { ...(opt('project') && { project: opt('project') }), ...(opt('workspace') && { workspace: opt('workspace') }) });
    const unread = Object.keys(COLLECTORS).filter((k) => out[k]?.unavailable);
    console.log(`evidence.json written${unread.length ? `; unavailable: ${unread.join(', ')}` : ''}`);
  } catch (e) {
    console.error(`maintain-evidence: ${e.message}`);
    process.exit(1);
  }
}
