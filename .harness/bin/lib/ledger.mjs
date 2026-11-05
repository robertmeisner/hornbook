// The ledger branch: reads from one commit, writes by compare-and-swap push.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir, recordFetch } from './cache.mjs';

export const BRANCH = 'hb/backlog';
export const REMOTE_REF = `refs/remotes/origin/${BRANCH}`;
const HB_ENV = { GIT_AUTHOR_NAME: 'hb task', GIT_AUTHOR_EMAIL: 'hb@localhost', GIT_COMMITTER_NAME: 'hb task', GIT_COMMITTER_EMAIL: 'hb@localhost' };

// The environment every git process of the current call gets; task.mjs sets it per call and resets it after.
let callEnv = process.env;
export const setGitEnv = (env = process.env) => { callEnv = env; };
export const gitEnv = () => callEnv;

export function git(cwd, args, { input, env, allowFail = false } = {}) {
  const res = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...callEnv, ...env } });
  if (res.status !== 0 && !allowFail) throw new Error(`git ${args.join(' ')}: ${(res.stderr || res.stdout).trim()}`);
  return { ok: res.status === 0, status: res.status, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() };
}

export const repoRoot = (cwd) => git(cwd, ['rev-parse', '--show-toplevel']).out;

export function fetchLedger(repo) {
  // Task branches come along, so gates and claims see them without another round trip.
  // A glob refspec with no matches succeeds and --prune drops stale refs, so any failure is a real one.
  const before = tip(repo);
  const res = git(repo, ['fetch', '-q', '--prune', 'origin', '+refs/heads/hb/*:refs/remotes/origin/hb/*'], { allowFail: true });
  if (!res.ok) throw new Error(`cannot fetch ${BRANCH} from origin: ${res.err}`);
  staleRefs(repo);
  recordFetch(commonDir(repo));
  const after = tip(repo);
  // The forced refspec accepts a rewritten ledger; record it so verify reports it.
  if (before && after && before !== after && !git(repo, ['merge-base', '--is-ancestor', before, after], { allowFail: true }).ok) {
    const file = path.resolve(repo, git(repo, ['rev-parse', '--git-path', 'hb/ledger-rewrites']).out);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${before} replaced by ${after}\n`);
  }
  return after;
}

// The refs under refs/heads and refs/remotes/origin, read from the loose and packed ref files without starting git.
// null when git must list them: another ref storage (reftable), or a ref file this reader does not understand.
const LISTED = ['refs/heads', 'refs/remotes/origin'];
function refFiles(common) {
  if (!common || fs.existsSync(path.join(common, 'reftable'))) return null;
  try {
    const map = new Map();
    const links = new Map();
    const walk = (ref) => {
      for (const e of fs.readdirSync(path.join(common, ref), { withFileTypes: true })) {
        const child = `${ref}/${e.name}`;
        if (e.isDirectory()) { walk(child); continue; }
        if (e.name.endsWith('.lock')) continue;
        const text = fs.readFileSync(path.join(common, child), 'utf8').trim();
        if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(text)) map.set(child, text);
        else if (text.startsWith('ref: ') && LISTED.some((p) => text.startsWith(`ref: ${p}/`))) links.set(child, text.slice(5));
        else throw new Error(`unknown ref file ${child}`);
      }
    };
    // Loose refs first, then packed-refs only for refs not seen, as git reads them: a pack-refs between the two reads
    // moves a ref from its loose file into packed-refs, so this order still sees it.
    for (const p of LISTED) if (fs.existsSync(path.join(common, p))) walk(p);
    let packed = '';
    try { packed = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of packed.split('\n')) {
      const m = line.match(/^([0-9a-f]{40}|[0-9a-f]{64}) (refs\/\S+)\r?$/);
      if (m && LISTED.some((p) => m[2].startsWith(`${p}/`)) && !map.has(m[2]) && !links.has(m[2])) map.set(m[2], m[1]);
    }
    for (const [ref, target] of links) { if (!map.has(target)) return null; map.set(ref, map.get(target)); }
    return map;
  } catch { return null; }
}

// One ref listing per command, listed again after anything that moves refs: a fetch or a push.
const listings = new Map();
export function refs(repo) {
  if (!listings.has(repo)) {
    let map = refFiles(commonDir(repo));
    if (!map) {
      map = new Map();
      for (const line of git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', ...LISTED], { allowFail: true }).out.split('\n')) {
        const [sha, ref] = line.split(' ');
        if (ref) map.set(ref, sha);
      }
    }
    listings.set(repo, map);
  }
  return listings.get(repo);
}
export const staleRefs = (repo) => listings.delete(repo);
export const clearRefs = () => listings.clear();
export const tip = (repo) => refs(repo).get(REMOTE_REF) ?? null;

// Every file of the ledger at one commit as [path, blob, content] in ls-tree order, and the receipt order as
// [path, index, commit] in addedOrder order. A cached snapshot starts no git process; a miss reads only new blobs.
export function readLedger(repo, commit, cache) {
  if (!commit) return { commit, files: [], order: [] };
  const hit = cache?.snapshot(commit);
  if (hit) return hit;
  // -z keeps non-ASCII names unquoted, as pushedSnapshot() keys them.
  const entries = git(repo, ['ls-tree', '-r', '-z', commit]).out.split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    return [line.slice(tab + 1), line.slice(0, tab).split(' ')[2]];
  });
  const known = cache?.blobs(commit) ?? new Map();
  const wanted = [...new Set(entries.map(([, blob]) => blob).filter((b) => !known.has(b)))];
  if (wanted.length) {
    const buf = spawnSync('git', ['cat-file', '--batch'], { cwd: repo, input: `${wanted.join('\n')}\n`, maxBuffer: 1 << 28, env: callEnv }).stdout;
    let pos = 0;
    for (const blob of wanted) {
      const nl = buf.indexOf(10, pos);
      const size = Number(buf.subarray(pos, nl).toString().split(' ')[2]);
      known.set(blob, buf.subarray(nl + 1, nl + 1 + size).toString('utf8'));
      pos = nl + 1 + size + 1;
    }
  }
  const order = [...addedOrder(repo, commit)].map(([p, o]) => [p, o.index, o.commit]);
  const snap = { commit, files: entries.map(([p, blob]) => [p, blob, known.get(blob)]), order };
  cache?.putSnapshot(snap);
  return snap;
}

export const readTree = (repo, commit) => new Map(readLedger(repo, commit).files.map(([p, , c]) => [p, c]));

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
export function casWrite(repo, prepare, { attempts = 3, trailers = {}, cache } = {}) {
  let lastErr = '';
  for (let i = 0; i < attempts; i++) {
    const base = fetchLedger(repo);
    const plan = prepare(base, i);
    if (!plan) return { commit: base, unchanged: true };
    const index = path.join(os.tmpdir(), `hb-ledger-${process.pid}-${Date.now()}-${i}`);
    const blobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-blobs-'));
    const env = { ...HB_ENV, GIT_INDEX_FILE: index };
    try {
      if (base) git(repo, ['read-tree', base], { env }); else git(repo, ['read-tree', '--empty'], { env });
      // One process stores every blob; --no-filters keeps the exact bytes, as --stdin did.
      const stored = [...plan.changes].filter(([, c]) => c !== null);
      const inputs = stored.map(([, c], n) => { const f = path.join(blobDir, String(n)); fs.writeFileSync(f, c); return f; });
      const ids = stored.length ? git(repo, ['hash-object', '-w', '--no-filters', '--stdin-paths'], { input: `${inputs.join('\n')}\n` }).out.split('\n') : [];
      const blobs = new Map(stored.map(([file], n) => [file, ids[n]]));
      const lines = [...plan.changes].map(([file, content]) => (content === null ? `0 ${'0'.repeat(40)}\t${file}` : `100644 ${blobs.get(file)}\t${file}`));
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
        staleRefs(repo);
        if (cache) { try { cache.putSnapshot(pushedSnapshot(readLedger(repo, base, cache), plan.changes, blobs, commit)); } catch {} }
        return { commit, attempts: i + 1, result: plan.result };
      }
      lastErr = `${res.err}\n${res.out}`;
      if (!isRejection(lastErr)) throw new Error(`push failed: ${lastErr.trim()}`);
    } finally {
      fs.rmSync(index, { force: true });
      fs.rmSync(blobDir, { recursive: true, force: true });
    }
  }
  const e = new Error(`contention: ${BRANCH} changed during ${attempts} attempts; try again`);
  e.contention = true;
  throw e;
}

// What readLedger gives for the pushed commit: files in path byte order (ls-tree -r order), and the base order followed
// by the commit's new receipts in path byte order, set as addedOrder's loop sets them. Contents pass through UTF-8 as
// readLedger decodes the stored bytes.
function pushedSnapshot(base, changes, blobs, commit) {
  const byPath = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  const files = new Map(base.files.map((f) => [f[0], f]));
  const had = new Set(files.keys());
  for (const [p, c] of changes) if (c === null) files.delete(p); else files.set(p, [p, blobs.get(p), Buffer.from(c, 'utf8').toString('utf8')]);
  const order = new Map(base.order.map((o) => [o[0], o]));
  let next = Math.max(-1, ...base.order.map((o) => o[1])) + 1;
  const added = [...changes.keys()].filter((p) => p.startsWith('receipts/') && changes.get(p) !== null && !had.has(p)).sort(byPath);
  for (const p of added) order.set(p, [p, next++, commit]);
  return { commit, files: [...files.values()].sort((a, b) => byPath(a[0], b[0])), order: [...order.values()] };
}

// Keeps <project>/backlog/ checked out on the ledger branch, fast-forwarded when clean.
// -z keeps non-ASCII names unquoted; the output is read untrimmed because each entry starts with its status columns.
export function dirtyFiles(dir) {
  const res = spawnSync('git', ['status', '--porcelain', '-z', '-uall'], { cwd: dir, encoding: 'utf8', env: callEnv });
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
