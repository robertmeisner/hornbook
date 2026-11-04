// The ledger branch: reads from one commit, writes by compare-and-swap push.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BRANCH = 'hb/backlog';
export const REMOTE_REF = `refs/remotes/origin/${BRANCH}`;
const HB_ENV = { GIT_AUTHOR_NAME: 'hb task', GIT_AUTHOR_EMAIL: 'hb@localhost', GIT_COMMITTER_NAME: 'hb task', GIT_COMMITTER_EMAIL: 'hb@localhost' };

export function git(cwd, args, { input, env, allowFail = false } = {}) {
  const res = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, ...env } });
  if (res.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')}: ${(res.stderr || res.stdout).trim()}`);
  return { ok: res.status === 0, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() };
}

export const repoRoot = (cwd) => git(cwd, ['rev-parse', '--show-toplevel']).out;

export function fetchLedger(repo) {
  // Task branches come along, so gates and claims see them without another round trip.
  // A glob refspec with no matches succeeds and --prune drops stale refs, so any failure is a real one.
  const before = tip(repo);
  const res = git(repo, ['fetch', '-q', '--prune', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*'], { allowFail: true });
  if (!res.ok) throw new Error(`cannot fetch ${BRANCH} from origin: ${res.err}`);
  const after = tip(repo);
  // The forced refspec accepts a rewritten ledger; record it so verify reports it.
  if (before && after && before !== after && !git(repo, ['merge-base', '--is-ancestor', before, after], { allowFail: true }).ok) {
    const file = path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'hb/ledger-rewrites']).out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${before} replaced by ${after}\n`);
  }
  return after;
}

export const tip = (repo) => git(repo, ['rev-parse', '-q', '--verify', `${REMOTE_REF}^{commit}`], { allowFail: true }).out || null;

// All files of the ledger at one commit, read with a single cat-file process.
export function readTree(repo, commit) {
  if (!commit) return new Map();
  const names = git(repo, ['ls-tree', '-r', '--name-only', commit]).out.split('\n').filter(Boolean);
  if (!names.length) return new Map();
  const res = spawnSync('git', ['cat-file', '--batch'], { cwd: repo, input: names.map((n) => `${commit}:${n}`).join('\n') + '\n', maxBuffer: 1 << 28 });
  const buf = res.stdout;
  const files = new Map();
  let pos = 0;
  for (const name of names) {
    const nl = buf.indexOf(10, pos);
    const size = Number(buf.subarray(pos, nl).toString().split(' ')[2]);
    files.set(name, buf.subarray(nl + 1, nl + 1 + size).toString('utf8'));
    pos = nl + 1 + size + 1;
  }
  return files;
}

// Order of receipt files by the ledger commit that added them.
export function addedOrder(repo, commit) {
  if (!commit) return new Map();
  const out = git(repo, ['log', '--reverse', '--first-parent', '--diff-filter=A', '--name-only', '--format=%x00%H', commit, '--', 'receipts']).out;
  const order = new Map();
  let i = 0, current = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('\0')) current = line.slice(1);
    else if (line.trim()) order.set(line.trim(), { index: i++, commit: current });
  }
  return order;
}

// Only "someone wrote first" is retried: a non-fast-forward, or a remote that lost the race to update the ref.
// A hook or permission refusal is reported as it is.
function isRejection(output) {
  if (/is at [0-9a-f]+ but expected/i.test(output)) return true;
  if (/\[remote rejected\]/.test(output)) return false;
  return /\[rejected\][^\n]*(fetch first|non-fast-forward|stale info)|\(stale info\)/i.test(output);
}

// Builds a commit on top of the fetched tip without touching any working tree, then pushes it.
// prepare(tip) returns { changes: Map<path, content|null>, message, extraRefs: [refspec], leases: [lease] } or throws.
export function casWrite(repo, prepare, { attempts = 3, trailers = {} } = {}) {
  let lastErr = '';
  for (let i = 0; i < attempts; i++) {
    const base = fetchLedger(repo);
    const plan = prepare(base, i);
    if (!plan) return { commit: base, unchanged: true };
    const index = path.join(os.tmpdir(), `hb-ledger-${process.pid}-${Date.now()}-${i}`);
    const env = { ...HB_ENV, GIT_INDEX_FILE: index };
    try {
      if (base) git(repo, ['read-tree', base], { env }); else git(repo, ['read-tree', '--empty'], { env });
      const lines = [];
      for (const [file, content] of plan.changes) {
        if (content === null) { lines.push(`0 ${'0'.repeat(40)}\t${file}`); continue; }
        const blob = git(repo, ['hash-object', '-w', '--stdin'], { input: content }).out;
        lines.push(`100644 ${blob}\t${file}`);
      }
      if (lines.length) git(repo, ['update-index', '--index-info'], { env, input: `${lines.join('\n')}\n` });
      const tree = git(repo, ['write-tree'], { env }).out;
      const body = Object.entries({ ...trailers, ...plan.trailers }).map(([k, v]) => `${k}: ${v}`).join('\n');
      const message = `${plan.message}\n\n${body}\n`;
      const commit = git(repo, ['commit-tree', tree, ...(base ? ['-p', base] : []), '-F', '-'], { env, input: message }).out;
      const args = ['push', '--porcelain', ...(plan.extraRefs?.length ? ['--atomic'] : []), ...(plan.leases ?? []).map((l) => `--force-with-lease=${l}`),
        'origin', `${commit}:refs/heads/${BRANCH}`, ...(plan.extraRefs ?? [])];
      const res = git(repo, args, { allowFail: true });
      if (res.ok) {
        git(repo, ['update-ref', REMOTE_REF, commit]);
        return { commit, attempts: i + 1, result: plan.result };
      }
      lastErr = `${res.err}\n${res.out}`;
      if (!isRejection(lastErr)) throw new Error(`push failed: ${lastErr.trim()}`);
    } finally {
      fs.rmSync(index, { force: true });
    }
  }
  const e = new Error(`contention: ${BRANCH} changed during ${attempts} attempts; try again`);
  e.contention = true;
  throw e;
}

// Keeps <project>/backlog/ checked out on the ledger branch, fast-forwarded when clean.
// -z keeps non-ASCII names unquoted; the output is read untrimmed because each entry starts with its status columns.
export function dirtyFiles(dir) {
  const res = spawnSync('git', ['status', '--porcelain', '-z', '-uall'], { cwd: dir, encoding: 'utf8' });
  if (res.status !== 0) throw new Error(`git status in ${dir}: ${res.stderr.trim()}`);
  const entries = res.stdout.split('\0').filter(Boolean);
  const files = [];
  // A rename or copy entry is followed by its source path, which has no status columns.
  for (let i = 0; i < entries.length; i++) {
    files.push(entries[i].slice(3));
    if (/^[RC]/.test(entries[i])) files.push(entries[++i]);
  }
  return files;
}

export const RECOVERY = (file) => `copy your edit of backlog/${file} aside, run git -C backlog checkout -- ${file} and git -C backlog merge --ff-only ${REMOTE_REF}, then reapply the edit and save`;

// Moves backlog/ to the ledger tip past this write's own changes and keeps every other unsaved edit.
// `saved` maps checkout paths to the content this write committed (null for a deletion). Another unsaved file the
// ledger also changed, or a saved file edited again since it was read, keeps the checkout where it is.
// Returns { state: 'absent' | 'current' | 'behind', conflicts: [path] }.
export function syncCheckout(repo, saved = new Map()) {
  const dir = path.join(repo, 'backlog');
  if (!fs.existsSync(path.join(dir, '.git'))) return { state: 'absent', conflicts: [] };
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n') : null);
  const dirty = dirtyFiles(dir);
  const ours = dirty.filter((f) => saved.has(f) && read(f) === saved.get(f));
  const changed = new Set(git(dir, ['diff', '--name-only', '-z', 'HEAD', REMOTE_REF]).out.split('\0').filter(Boolean));
  const conflicts = dirty.filter((f) => changed.has(f) && !ours.includes(f));
  if (conflicts.length) return { state: 'behind', conflicts };
  const put = (f, content) => (content === null ? fs.rmSync(path.join(dir, f), { force: true }) : fs.writeFileSync(path.join(dir, f), content));
  // The exact bytes, so a refused merge gives back the user's line endings too.
  const raw = new Map(ours.map((f) => [f, fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f)) : null]));
  for (const f of ours) {
    if (git(dir, ['cat-file', '-e', `HEAD:${f}`], { allowFail: true }).ok) git(dir, ['checkout', '-q', 'HEAD', '--', f]);
    else put(f, null);
  }
  const res = git(dir, ['merge', '--ff-only', '-q', REMOTE_REF], { allowFail: true });
  if (res.ok) return { state: 'current', conflicts: [] };
  for (const f of ours) put(f, raw.get(f));
  return { state: 'behind', conflicts: dirty.filter((f) => res.err.includes(f)) };
}

export function ensureCheckout(repo) {
  const dir = path.join(repo, 'backlog');
  setExclude(repo, '/backlog/');
  if (fs.existsSync(path.join(dir, '.git'))) return syncCheckout(repo).state;
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} exists and is not the ledger checkout`);
  if (!git(repo, ['rev-parse', '-q', '--verify', `refs/heads/${BRANCH}`], { allowFail: true }).ok) git(repo, ['branch', '-q', BRANCH, REMOTE_REF]);
  git(repo, ['worktree', 'add', '-q', dir, BRANCH]);
  return syncCheckout(repo).state;
}

export function setExclude(repo, line) {
  const file = path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'info/exclude']).out);
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(line)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text.replace(/\s*$/, text ? '\n' : '')}${line}\n`);
}

// Force-push detection relative to the last tip this clone saw.
export function checkLastSeen(repo, current) {
  const file = path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'hb/ledger-tip']).out);
  const seen = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
  let ok = true;
  if (seen && current && seen !== current) ok = git(repo, ['merge-base', '--is-ancestor', seen, current], { allowFail: true }).ok;
  if (current && ok) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${current}\n`); }
  return { seen, ok };
}
