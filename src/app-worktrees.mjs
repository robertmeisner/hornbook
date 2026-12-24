// Linked app worktrees behind the project's default branch (DH-1558): a desktop agent app may start each session in a
// linked worktree that falls behind, so hb brief and hb doctor name each one with a command that keeps its work.
// Read only: it fetches nothing and writes no file, ref or index (every status read uses --no-optional-locks).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DETACHED } from '../components/backlog/lib/process-tree.mjs';
import { originRoute } from '../components/backlog/lib/remotes.mjs';
import { archonBase } from './archon-home.mjs';
import { integrationBranch } from './session.mjs';
import { git } from './util.mjs';

// The private integration branch as last fetched from the route, from the route ledger's settings; null when unreadable.
export function routeIntegration(project, route) {
  const settings = git(project, 'show', `${route.ref('hb/backlog')}:hb.json`);
  let branch;
  try { branch = settings.ok ? JSON.parse(settings.stdout).integration : null; } catch { /* unreadable ledger */ }
  return typeof branch === 'string' && git(project, 'check-ref-format', `refs/heads/${branch}`).ok ? branch : null;
}

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return path.resolve(p); } };
const inside = (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel)); };
const firstLine = (text) => String(text ?? '').trim().split(/\r?\n/)[0];

// The porcelain listing as [{ path, head, branch, detached, prunable }], the main worktree first.
function listing(project) {
  const list = git(project, 'worktree', 'list', '--porcelain');
  if (!list.ok) throw new Error(`git worktree list failed: ${firstLine(list.stderr) || `git exited ${list.status}`}`);
  return list.stdout.split(/\r?\n\s*\r?\n/).filter((block) => block.trim()).map((block) => {
    const lines = block.split(/\r?\n/);
    const value = (key) => lines.find((l) => l === key || l.startsWith(`${key} `))?.slice(key.length + 1);
    const branch = value('branch');
    return { path: value('worktree'), head: value('HEAD'), branch: branch?.startsWith('refs/heads/') ? branch.slice('refs/heads/'.length) : branch ?? null,
      detached: lines.includes('detached'), prunable: lines.some((l) => l === 'prunable' || l.startsWith('prunable ')), bare: lines.includes('bare') };
  });
}

// hb's own lane, integrate and baseline checkouts: a detached `hb-*` folder, or one inside an `hb-*` folder, directly under the temp folder.
const hbTemp = (dir, tmp) => [dir, path.dirname(dir)].some((d) => path.basename(d).startsWith('hb-') && real(path.dirname(d)) === tmp);

// The trusted default as { ref, name }: the ledger's integration branch, else the main worktree's branch, at its
// last-fetched route ref, else the local branch. Nothing is fetched.
function defaultRef(project, route, env) {
  const branch = routeIntegration(project, route) ?? integrationBranch(project, env);
  if (!branch) throw new Error('no default branch: the ledger names no integration branch and the main worktree is detached');
  const at = (ref) => git(project, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  for (const [ref, name] of [[route.ref(branch), `${route.alias}/${branch}`], [`refs/heads/${branch}`, branch]]) {
    const found = at(ref);
    if (found.ok) return { name, sha: found.stdout.trim() };
  }
  throw new Error(`no default branch: neither ${route.alias}/${branch} nor ${branch} exists here`);
}

// The guidance a person can run as is: a fast-forward for a behind worktree, a merge that keeps the commits of a divergent one.
export const updateCommand = (e, ref) => e.dirty === null ? 'changes unknown' : `git -C "${e.path}" merge ${e.state === 'divergent' ? '' : '--ff-only '}${ref}`;

function line(e, ref, mainPath) {
  const head = `${e.path} (${e.branch ?? 'detached'})${e.current ? ' (this checkout)' : ''}`;
  const merge = updateCommand(e, ref);
  if (e.dirty === null) return `${head}: behind ${ref} by ${e.behind} commit(s), changes unknown (status time limit reached)`;
  if (e.state === 'divergent') return `${head}: lacks ${e.behind} commit(s) of ${ref} and holds ${e.ahead} of its own; bring it up to date keeping its commits: ${merge}`;
  if (!e.dirty) return `${head}: behind ${ref} by ${e.behind} commit(s), clean; bring it up to date: ${merge}`;
  return `${head}: behind ${ref} by ${e.behind} commit(s), with uncommitted changes; bring it up to date: ${merge} (the uncommitted changes stay in place, and git refuses the merge if it would overwrite them), or start the session in the main checkout at ${mainPath}`;
}

// When a person last worked in a worktree, as ISO time: its index's change time (add, commit, checkout, merge), else its
// folder's; null when neither reads.
function changedAt(dir) {
  try {
    const gitdir = fs.readFileSync(path.join(dir, '.git'), 'utf8').match(/^gitdir: (.+)$/m)[1].trim();
    return fs.statSync(path.resolve(dir, gitdir, 'index')).mtime.toISOString();
  } catch {
    try { return fs.statSync(dir).mtime.toISOString(); } catch { return null; }
  }
}

// The brief's order (DH-1771): each entry with its `changed` time, the most recently changed first.
export const recentFirst = (result) => ({ ...result, entries: result.entries.map((e) => ({ ...e, changed: changedAt(e.path) }))
  .sort((a, b) => (b.changed ?? '').localeCompare(a.changed ?? '')) });

// { ref, entries } for each linked app worktree that lacks commits of the default; { ref: null, entries: [] } when no
// app worktree remains, without reading the default. Throws when the default or a worktree cannot be read.
// statusMs and statusTotalMs limit one status read and all of them; only tests pass them.
export function appWorktrees(project, { route = originRoute, env = process.env, tmpdir = os.tmpdir(), statusMs = 500, statusTotalMs = 2000 } = {}) {
  const [main, ...linked] = listing(project);
  const tmp = real(tmpdir);
  const archon = real(archonBase(env));
  const here = real(project);
  const candidates = linked.filter((w) => w.path && w.head && !w.prunable && !w.bare && !w.branch?.startsWith('hb/'))
    .map((w) => ({ ...w, real: real(w.path) }))
    .filter((w) => !inside(w.real, archon) && !(w.detached && hbTemp(w.real, tmp)));
  if (!candidates.length) return { ref: null, entries: [] };
  const base = defaultRef(project, route, env);
  const entries = [];
  let statusBudget = statusTotalMs; // Share the wait across checkouts, excluding unrelated Git commands.
  for (const w of candidates) {
    if (w.head === base.sha) continue;
    const counts = git(project, 'rev-list', '--left-right', '--count', `${w.head}...${base.sha}`);
    if (!counts.ok) throw new Error(`cannot compare ${w.path} with ${base.name}: ${firstLine(counts.stderr)}`);
    const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
    if (!behind) continue;
    const e = { path: w.path, branch: w.detached ? null : w.branch, head: w.head, state: ahead ? 'divergent' : 'behind', ahead, behind, current: w.real === here };
    if (!ahead) {
      e.dirty = null;
      if (statusBudget >= 1) {
        const start = performance.now();
        // Keep private filenames in pipes. The timed run helper captures both streams in shared temporary files.
        const status = spawnSync('git', ['--no-optional-locks', 'status', '--porcelain'], {
          cwd: w.path, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true,
          detached: DETACHED, killSignal: 'SIGKILL', timeout: Math.min(statusMs, Math.floor(statusBudget)),
        });
        if (DETACHED && status.pid && (status.error?.code === 'ETIMEDOUT' || status.signal)) {
          try { process.kill(-status.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
        }
        statusBudget -= performance.now() - start;
        if (!status.error && status.status === 0) e.dirty = status.stdout.trim() !== '';
        else if (status.error?.code !== 'ETIMEDOUT') throw new Error(`cannot read the status of ${w.path}: ${firstLine(status.stderr)}`);
      }
    }
    entries.push({ ...e, line: line(e, base.name, main.path) });
  }
  return { ref: base.name, entries };
}
