// hb clean: lists merged run branches and the worktrees of finished, checked runs, and removes them on --yes. A task's
// branch on the fetched backlog and any branch its receipts name are always kept. Run records (Archon's artifacts,
// logs, workflow sources, .harness/runs.jsonl, last-run logs) are never touched.
import fs from 'node:fs';
import path from 'node:path';
import { archonBin, archonEnv } from './archon.mjs';
import { exists, git, run, storeDir } from './util.mjs';

const CANDIDATE = /^hb\/(?:task\/([^/]+)|[a-z][a-z0-9-]*-\d+)$/;
// The project's own convention for a commit head; a receipt head of another shape names a branch.
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const FINISHED = new Set(['completed', 'cancelled']);
const KINDS = ['worktree', 'branch', 'origin-branch'];

const key = (p) => { const r = path.resolve(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
// a is inside b: equal to it, or below it.
const inside = (a, b) => { const x = key(a), y = key(b); return x === y || x.startsWith(y.endsWith(path.sep) ? y : y + path.sep); };
const mb = (bytes) => (bytes / 2 ** 20).toFixed(1);
const tail = (r) => (r.stderr || r.stdout).trim().split('\n').pop();

function must(cwd, args, what) {
  const r = git(cwd, ...args);
  if (!r.ok) throw new Error(`${what}: ${tail(r)}`);
  return r.stdout;
}

// Local branches, origin's branches and origin's default branch (refs/remotes/origin/HEAD, else main), in one git call.
function refs(project) {
  const out = must(project, ['for-each-ref', '--format=%(refname) %(objectname) %(symref)', 'refs/heads', 'refs/remotes/origin'], 'git for-each-ref failed');
  const local = new Map();
  const origin = new Map();
  let defaultBranch = 'main';
  for (const [ref, sha, sym] of out.split('\n').filter(Boolean).map((l) => l.split(' '))) {
    if (ref === 'refs/remotes/origin/HEAD') { if (sym?.startsWith('refs/remotes/origin/')) defaultBranch = sym.slice(20); }
    else if (ref.startsWith('refs/heads/')) local.set(ref.slice(11), sha);
    else origin.set(ref.slice(20), sha);
  }
  return { local, origin, defaultBranch };
}

function worktrees(project) {
  return must(project, ['worktree', 'list', '--porcelain'], 'git worktree list failed').split(/\r?\n\r?\n/).filter((b) => b.trim()).map((block) => {
    const f = Object.fromEntries(block.split(/\r?\n/).map((l) => [l.split(' ')[0], l.slice(l.indexOf(' ') + 1)]));
    return { path: f.worktree, sha: f.HEAD ?? null, branch: f.branch ? f.branch.replace(/^refs\/heads\//, '') : null, bare: 'bare' in f };
  });
}

function archonRuns(project) {
  const r = run(archonBin(project), ['workflow', 'runs', '--json', '--limit', '100000'], { env: archonEnv(), cwd: project, allowFail: true });
  if (!r.ok) throw new Error(`archon workflow runs failed: ${tail(r)}`);
  let out;
  try { out = JSON.parse(r.stdout); } catch { throw new Error('archon workflow runs did not print JSON'); }
  if (out.scopeFallback === true) throw new Error('Archon could not limit the run list to this project');
  if (!Array.isArray(out.runs) || out.runs.length < out.total) throw new Error(`Archon returned ${out.runs?.length ?? 0} of ${out.total} runs`);
  return out.runs;
}

// A run is checked only by a verification line, passed or blocked. Launch, stop and paused lines do not count, so an
// unchecked detached run keeps its worktree.
function checkedRuns(project) {
  const file = path.join(project, '.harness/runs.jsonl');
  if (!exists(file)) return new Set();
  const lines = fs.readFileSync(file, 'utf8').split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } });
  return new Set(lines.filter((r) => r?.run && (r.verdict === 'passed' || r.verdict === 'blocked')).map((r) => r.run));
}

// Every receipt at L, historical and invalidated ones included, as [path, parsed] pairs; a receipt that cannot be read
// or parsed stops the plan, because its branch names might be the only thing protecting a ref.
function receipts(project, L) {
  const names = must(project, ['ls-tree', '-r', '-z', '--name-only', L, '--', 'receipts/'], 'git ls-tree failed')
    .split('\0').filter((n) => n.endsWith('.json'));
  if (!names.length) return [];
  // <commit>:<path> names the blob at the snapshot, even for a path that is not a valid object id.
  const r = run('git', ['cat-file', '--batch'], { cwd: project, input: names.map((n) => `${L}:${n}\n`).join(''), allowFail: true, encoding: null });
  if (!r.ok) throw new Error(`git cat-file failed: ${String(r.stderr || r.stdout).trim().split('\n').pop()}`);
  const out = [];
  let pos = 0;
  for (const name of names) {
    const end = r.stdout.indexOf(10, pos);
    const [, type, size] = end < 0 ? [] : r.stdout.subarray(pos, end).toString('utf8').split(' ');
    if (type !== 'blob' || !/^\d+$/.test(size ?? '') || end + 1 + Number(size) + 1 > r.stdout.length) throw new Error(`cannot read receipt ${name} at ${L}`);
    const body = r.stdout.subarray(end + 1, end + 1 + Number(size)).toString('utf8');
    pos = end + 1 + Number(size) + 1;
    try { out.push([name, JSON.parse(body)]); } catch { throw new Error(`receipt ${name} is not valid JSON`); }
  }
  return out;
}

// Branch names a receipt names: a claim's top-level branch, a migrated claim's nested claim.branch, a non-commit string
// head, and a verify's integration. A null head names none. recheck.branch is a boolean attestation, not a ref.
// Malformed fields stop the plan. Map name -> the first receipt that names it.
function receiptRefs(project, L) {
  const refs = new Map();
  const add = (name, file) => { if (name && !refs.has(name)) refs.set(name, file); };
  for (const [file, r] of receipts(project, L)) {
    if (typeof r !== 'object' || r === null || Array.isArray(r)) throw new Error(`receipt ${file} is not a JSON object`);
    if (r.branch !== undefined) {
      if (typeof r.branch === 'string') add(r.branch, file);
      else if (!(r.type === 'recheck' && typeof r.branch === 'boolean')) throw new Error(`receipt ${file} has a malformed branch`);
    }
    if (r.claim !== undefined) {
      if (typeof r.claim !== 'object' || r.claim === null || Array.isArray(r.claim)) throw new Error(`receipt ${file} has a malformed claim`);
      if (r.claim.branch !== undefined) {
        if (typeof r.claim.branch !== 'string') throw new Error(`receipt ${file} has a malformed claim.branch`);
        add(r.claim.branch, file);
      }
    }
    if (r.head !== undefined && r.head !== null) {
      if (typeof r.head !== 'string') throw new Error(`receipt ${file} has a malformed head`);
      if (!COMMIT.test(r.head)) add(r.head, file);
    }
    if (r.integration !== undefined) {
      if (typeof r.integration !== 'string') throw new Error(`receipt ${file} has a malformed integration`);
      add(r.integration, file);
    }
    // A historical claim has no branch field: its task's branch is the one it worked on.
    const nested = typeof r.claim?.branch === 'string' && r.claim.branch;
    if (r.type === 'claim' && typeof r.branch !== 'string' && !nested) {
      if (typeof r.task !== 'string' || !r.task) throw new Error(`receipt ${file} has no task for its claim branch`);
      add(`hb/task/${r.task}`, file);
    }
  }
  return refs;
}

// Stages, each task file's baseline and integration, and the branches its receipts name, all at one ledger commit;
// null when there is no backlog. L is origin/hb/backlog's commit as the fetch left it, from the same ref listing as
// the branches. With a backlog ref but no usable task script the plan fails: the protected refs cannot be known.
function backlog(project, L) {
  if (!L) return null;
  const script = path.join(project, '.harness/bin/task.mjs');
  if (!exists(script)) throw new Error(`hb/backlog is fetched but .harness/bin/task.mjs is missing: refusing to clean without the task script`);
  // The task script keeps its disk cache in <project>/.git; pointing HB_PROJECT at a folder without .git (and git at
  // the repository through GIT_DIR) keeps that cache in memory, so this read writes no file.
  const gitDir = must(project, ['rev-parse', '--absolute-git-dir'], 'git rev-parse failed').trim();
  const bin = path.dirname(script);
  const r = run(process.execPath, [script, 'list', '--json', '--ref', L], { cwd: bin, env: { ...process.env, HB_PROJECT: bin, GIT_DIR: gitDir }, allowFail: true });
  if (!r.ok) throw new Error(`task list failed: ${tail(r)}`);
  let list;
  try { list = JSON.parse(r.stdout); } catch { throw new Error('task list did not print JSON'); }
  if (!Array.isArray(list.tasks)) throw new Error('task list did not print its tasks');
  if (list.ledger !== L) throw new Error('backlog moved while reading');
  const files = new Map();
  const g = git(project, 'grep', '-z', '-E', '^(id|baseline|integration):', L, '--', 'tasks/');
  if (!g.ok && g.status !== 1) throw new Error(`git grep failed: ${tail(g)}`);
  for (const line of g.stdout.split('\n').filter(Boolean)) {
    const [file, text] = line.split('\0');
    const m = text.match(/^(\w+):\s*(.*?)\s*$/);
    const meta = files.get(file) ?? {};
    meta[m[1]] ??= m[2].replace(/^(['"])(.*)\1$/, '$2');
    files.set(file, meta);
  }
  return { stages: new Map(list.tasks.map((t) => [t.id, t.stage])), files: [...files.values()], refs: receiptRefs(project, L) };
}

// Folder size in bytes from lstat alone, without the worktree's top-level .git file.
function size(dir, top = true) {
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (top && e.name === '.git') continue;
    const p = path.join(dir, e.name);
    n += e.isDirectory() ? size(p, false) : fs.lstatSync(p).size;
  }
  return n;
}

const order = (items) => KINDS.flatMap((k) => items.filter((i) => i.kind === k));

/** Plan: { remove, keep }, arrays of { kind, name, reason, sha, ... }; throws when the plan cannot be made. */
export function cleanPlan(project, opts) {
  const { remove, keep } = completePlan(project, opts);
  return { remove, keep };
}

// The plan plus what the removal needs to re-verify: origin's path when it is a directory (null for a URL, which is
// re-read) and the ledger commit the plan read.
function completePlan(project, { cwd = process.cwd() } = {}) {
  const url = git(project, 'remote', 'get-url', 'origin');
  if (!url.ok) throw new Error('no origin remote');
  // The run list first: when it is unusable the plan fails before any git work.
  const runs = archonRuns(project);
  must(project, ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/remotes/origin/*'], 'git fetch origin failed');
  const { local, origin, defaultBranch } = refs(project);
  const [main, ...others] = worktrees(project);
  const checked = checkedRuns(project);
  const ledger = origin.get('hb/backlog');
  const tasks = backlog(project, ledger);

  // Kept names of rule (iii) with their reasons; a task's own stage wins over a baseline, integration or receipt reason.
  const kept = new Map();
  for (const meta of tasks?.files ?? []) {
    for (const v of [meta.baseline, meta.integration]) if (v && origin.has(v) && !kept.has(v)) kept.set(v, `baseline or integration of ${meta.id}`);
  }
  const keptReason = (name) => {
    const id = name.match(CANDIDATE)?.[1];
    if (id !== undefined) {
      if (!tasks) return 'no backlog';
      const stage = tasks.stages.get(id);
      return stage === undefined ? `task ${id} is not on the backlog` : `task ${id} is ${stage}`;
    }
    return name === defaultBranch ? "origin's default branch" : kept.get(name) ?? (tasks?.refs.has(name) ? `named by receipt ${tasks.refs.get(name)}` : null);
  };
  const isKept = (name) => name === 'hb/backlog' || name.startsWith('hb/keep/') || keptReason(name) !== null;
  const targets = [...origin].filter(([name]) => isKept(name));

  // One git call per target: every hb ref whose tip the target contains.
  const merged = new Map();
  for (const [name, tip] of targets) {
    const out = must(project, ['for-each-ref', '--format=%(objectname)', '--merged', tip, 'refs/heads/hb', 'refs/remotes/origin/hb'], 'git for-each-ref failed');
    for (const sha of out.split('\n').filter(Boolean)) if (!merged.has(sha)) merged.set(sha, name);
  }
  // Those listings cover every hb ref, so an hb tip none of them names is not merged; only a detached HEAD needs the
  // merge-base below.
  for (const [name, sha] of [...local, ...origin]) if (name.startsWith('hb/') && !merged.has(sha)) merged.set(sha, null);
  const mergedInto = (sha) => {
    if (!merged.has(sha)) {
      const t = targets.find(([, tip]) => tip === sha || git(project, 'merge-base', '--is-ancestor', sha, tip).ok);
      merged.set(sha, t?.[0] ?? null);
    }
    return merged.get(sha);
  };
  const unmerged = `has commits not on any kept branch (${targets.length} checked)`;
  // Rules (iii) and (iv) of a candidate; null when it may be removed.
  const branchRule = (name, sha) => keptReason(name) ?? (mergedInto(sha) ? null : unmerged);
  const mainRule = (name) => (main.branch === name ? 'checked out in the main checkout' : null);

  const byPath = new Map();
  for (const r of runs) if (r.working_path) byPath.set(key(r.working_path), [...(byPath.get(key(r.working_path)) ?? []), r]);

  const remove = [];
  const keep = [];
  const removedBranches = new Set();
  for (const wt of others.filter((w) => !w.bare && byPath.has(key(w.path)))) {
    const used = byPath.get(key(wt.path));
    const open = used.find((r) => !FINISHED.has(r.status));
    const unchecked = used.find((r) => r.status === 'completed' && !checked.has(r.id));
    const branchKeep = () => {
      if (!wt.branch) return mergedInto(wt.sha) ? null : `detached HEAD: ${unmerged}`;
      const why = CANDIDATE.test(wt.branch) ? mainRule(wt.branch) ?? branchRule(wt.branch, wt.sha) : 'not a run or task branch';
      return why && `branch ${wt.branch}: ${why}`;
    };
    let reason = inside(project, wt.path) || inside(cwd, wt.path) ? 'contains the project folder or the current directory'
      : open ? `run ${open.id} is ${open.status}${open.status === 'failed' ? `; archon workflow abandon ${open.id} finishes it` : ''}`
        : unchecked ? `hb has not checked run ${unchecked.id}; run hb run --check ${unchecked.id}`
          : branchKeep();
    if (!reason) {
      const st = git(wt.path, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all');
      reason = !st.ok ? `git status failed: ${tail(st)}` : st.stdout.trim() ? 'has uncommitted changes' : null;
    }
    const item = { kind: 'worktree', name: wt.path, reason, path: wt.path, branch: wt.branch, sha: wt.sha, bytes: null };
    if (reason) { keep.push(item); continue; }
    item.bytes = size(wt.path);
    item.reason = `runs ${used.map((r) => `${r.id} ${r.status}`).join(', ')}; ${mb(item.bytes)} MB`;
    remove.push(item);
    if (wt.branch) removedBranches.add(wt.branch);
  }

  const holder = new Map(others.filter((w) => w.branch).map((w) => [w.branch, w.path]));
  for (const [name, sha] of [...local].sort()) {
    if (!CANDIDATE.test(name) || removedBranches.has(name)) continue;
    const why = mainRule(name) ?? (holder.has(name) ? `checked out by worktree ${holder.get(name)}` : branchRule(name, sha));
    (why ? keep : remove).push({ kind: 'branch', name, reason: why ?? `merged into ${mergedInto(sha)}`, sha });
  }
  const originPath = url.stdout.trim();
  // A URL (scheme:// or scp-like host:path) is never the local remote; a path, relative ones too, is read against the project.
  const isPath = !/^[a-z][a-z0-9+.-]*:\/\//i.test(originPath) && !/^[^/\\]{2,}:/.test(originPath);
  const localRemote = isPath && inside(path.resolve(project, originPath), path.join(storeDir(), 'remotes'));
  for (const [name, sha] of [...origin].sort()) {
    if (!CANDIDATE.test(name)) continue;
    const why = branchRule(name, sha) ?? (localRemote ? null : 'origin is not the local remote');
    (why ? keep : remove).push({ kind: 'origin-branch', name, reason: why ?? `merged into ${mergedInto(sha)}`, sha });
  }
  return { remove: order(remove), keep: order(keep), remote: { path: isPath ? path.resolve(project, originPath) : null, ledger: ledger ?? null } };
}

const line = (verb, i) => `${verb} ${i.kind} ${i.name}: ${i.reason}`;

export function formatClean({ remove, keep, removed = [], failed = [] }) {
  const count = (k) => remove.filter((i) => i.kind === k).length;
  const bytes = remove.reduce((n, i) => n + (i.bytes ?? 0), 0);
  return [
    ...order([...remove.map((i) => ({ ...i, verb: 'remove' })), ...keep.map((i) => ({ ...i, verb: 'keep' }))]).map((i) => line(i.verb, i)),
    `total: remove ${count('worktree')} worktrees (${mb(bytes)} MB), ${count('branch')} branches, ${count('origin-branch')} origin branches; keep ${keep.length} items`,
    ...removed.map(removedLine), ...failed.map((i) => line('failed', i)),
  ].join('\n');
}

const removedLine = (i) => (i.kind === 'worktree' && i.branch ? `removed worktree ${i.name} (branch ${i.branch})` : `removed ${i.kind} ${i.name}`);

// Why an item may no longer be removed as planned, or null. Re-read before each removal: checkouts change too.
function changed(project, item) {
  const now = worktrees(project);
  if (item.kind === 'worktree') {
    const wt = now.find((w) => key(w.path) === key(item.path));
    if (!wt || wt.branch !== item.branch || wt.sha !== item.sha) return 'moved or changed checkout since the listing';
    const st = git(item.path, '--no-optional-locks', 'status', '--porcelain', '--untracked-files=all');
    return !st.ok || st.stdout.trim() ? 'has uncommitted changes' : null;
  }
  if (item.kind === 'branch') {
    const holder = now.find((w) => w.branch === item.name);
    if (holder) return `checked out by worktree ${holder.path} since the listing`;
    const tip = git(project, 'rev-parse', '-q', '--verify', `refs/heads/${item.name}`);
    return tip.stdout.trim() === item.sha ? null : 'moved since the listing';
  }
  return null;
}

// Takes origin's hb/backlog ref lock (the files backend's .lock file) and verifies the ref still holds the snapshot's
// commit, or still has none, so no ledger update can land between the plan and the last deletion. Returns the release;
// throws when the lock cannot be taken or the ledger moved. Locking first makes a concurrent update either fail on the
// lock or, when it landed before, show up in the verification. A URL origin cannot be locked: it is re-read once, and
// returns no release, so an update landing after that read is not prevented.
function lockBacklog(project, { path: origin, ledger }) {
  if (!origin) {
    const r = git(project, 'ls-remote', 'origin', 'refs/heads/hb/backlog');
    if (!r.ok) throw new Error(`cannot read origin's hb/backlog ref: ${tail(r)}`);
    const found = r.stdout.trim().split(/\s+/)[0] || null;
    if (found !== (ledger ?? null)) throw new Error(`origin's hb/backlog moved since the snapshot (expected ${ledger ?? 'none'}, found ${found ?? 'none'})`);
    return null;
  }
  if (!exists(origin)) throw new Error('origin is not a local directory, so its hb/backlog ref cannot be locked');
  const config = git(origin, 'config', '--get', 'extensions.refStorage');
  const storage = config.ok ? config.stdout.trim() : '';
  if (storage && storage !== 'files') throw new Error(`origin stores refs as ${storage}, so its hb/backlog ref cannot be locked`);
  const gitPath = must(origin, ['rev-parse', '--git-path', 'refs/heads/hb/backlog'], 'git rev-parse failed').trim();
  const lock = `${path.resolve(origin, gitPath)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try { fs.writeFileSync(lock, '', { flag: 'wx' }); }
  catch (e) { throw new Error(`cannot lock origin's hb/backlog ref: ${e.code === 'EEXIST' ? 'another process holds it' : e.message}`); }
  const release = () => { try { fs.unlinkSync(lock); } catch { /* already gone */ } };
  const now = git(origin, 'rev-parse', '-q', '--verify', 'refs/heads/hb/backlog');
  if (!now.ok && now.status !== 1) { release(); throw new Error(`cannot verify origin's hb/backlog ref: ${tail(now)}`); }
  const found = now.ok ? now.stdout.trim() : null;
  if (found !== (ledger ?? null)) {
    release();
    throw new Error(`origin's hb/backlog moved since the snapshot (expected ${ledger ?? 'none'}, found ${found ?? 'none'})`);
  }
  return release;
}

/** Recomputes the plan, prints it, then removes each removable item; returns { remove, keep, removed, failed }. */
export function cleanRemove(project, { cwd, beforeRemove = () => {}, afterLock = () => {}, print = () => {} } = {}) {
  if (process.env.HB_READONLY) throw new Error('hb clean --yes cannot run inside a workflow run (HB_READONLY is set)');
  const { remove, keep, remote } = completePlan(project, { cwd });
  print(formatClean({ remove, keep }));
  beforeRemove({ remove, keep });
  const removed = [];
  const failed = [];
  const stop = (why) => {
    for (const item of remove) {
      const i = { ...item, reason: why };
      failed.push(i);
      print(line('failed', i));
    }
    return { remove, keep, removed, failed };
  };
  let release = null;
  if (remove.length) {
    try {
      release = lockBacklog(project, remote);
      afterLock();
    } catch (e) {
      release?.();
      return stop(e.message);
    }
  }
  try {
    for (const item of remove) {
      let why = changed(project, item);
      if (!why) {
        const r = item.kind === 'worktree'
          ? (item.branch ? run(archonBin(project), ['complete', item.branch], { env: archonEnv(), cwd: project, allowFail: true }) : git(project, 'worktree', 'remove', item.path))
          : item.kind === 'branch' ? git(project, 'update-ref', '-d', `refs/heads/${item.name}`, item.sha)
            : git(project, 'push', `--force-with-lease=refs/heads/${item.name}:${item.sha}`, 'origin', `:refs/heads/${item.name}`);
        if (!r.ok) why = tail(r) || `exited ${r.status}`;
        else if (item.kind === 'worktree' && exists(item.path)) why = 'still present after removal';
      }
      if (why) { failed.push({ ...item, reason: why }); print(line('failed', { ...item, reason: why })); }
      else { removed.push(item); print(removedLine(item)); }
    }
  } finally {
    release?.();
  }
  return { remove, keep, removed, failed };
}
