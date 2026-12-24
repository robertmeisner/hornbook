// The artifact store (DH-1648): a large file is kept once under its SHA-256 in <git common dir>/hb-store/sha256/<2 hex>/<hex>,
// so every worktree of the clone shares it and Git never commits it. Outside <git common dir>/hb/, whose caches hb clean
// may remove. Writes go through a temporary file and a rename; get and verify rehash, so a damaged object is never used.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git, run } from './util.mjs';

const HEX = /^[0-9a-f]{64}$/;

// Read in chunks, so media larger than one buffer can be hashed.
export function hashFile(file) {
  const h = crypto.createHash('sha256');
  const buf = Buffer.alloc(1 << 20);
  const fd = fs.openSync(file, 'r');
  try { for (let n; (n = fs.readSync(fd, buf)) > 0;) h.update(buf.subarray(0, n)); } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

const tempBeside = (file) => path.join(path.dirname(file), `.${path.basename(file)}.hb-tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);

// Copies src to a temporary file beside dest, checks its hash and renames it onto dest; dest is untouched on a mismatch.
function copyChecked(src, dest, hex, mismatch) {
  const tmp = tempBeside(dest);
  try {
    fs.copyFileSync(src, tmp);
    const got = hashFile(tmp);
    if (got !== hex) throw new Error(mismatch(got));
    fs.renameSync(tmp, dest);
  } finally { fs.rmSync(tmp, { force: true }); }
}

export function storeRoot(project) {
  const r = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!r.ok) throw new Error(`hb store keeps its objects beside a Git repository, and ${path.resolve(project)} is not in a Git repository`);
  return path.join(r.stdout.trim(), 'hb-store', 'sha256');
}

// `sha256:<64 hex>` or the 64 hex alone, in any case; returns the lowercase hex.
export function parseHash(text) {
  const m = /^(?:sha256:)?([0-9a-f]{64})$/i.exec(String(text));
  if (!m) throw new Error(`not a sha256 hash: ${text}; give sha256:<64 hex characters> or the 64 hex characters`);
  return m[1].toLowerCase();
}

const objectPath = (root, hex) => path.join(root, hex.slice(0, 2), hex);

// Returns the hex hash. An existing object is kept and its modification time set to now, so the prune sees a fresh put.
export function storePut(project, file) {
  const root = storeRoot(project);
  const hex = hashFile(file);
  const object = objectPath(root, hex);
  if (fs.existsSync(object)) {
    const now = new Date();
    fs.utimesSync(object, now, now);
    return hex;
  }
  fs.mkdirSync(path.dirname(object), { recursive: true });
  copyChecked(file, object, hex, (got) => `${file} changed while it was being stored (sha256:${hex}, then sha256:${got}); nothing was stored`);
  return hex;
}

function knownObject(root, hex) {
  const object = objectPath(root, hex);
  if (!fs.existsSync(object)) throw new Error(`unknown hash sha256:${hex}: the store at ${root} holds no such object`);
  return object;
}

export function storeGet(project, hash, dest) {
  const hex = parseHash(hash);
  const object = knownObject(storeRoot(project), hex);
  copyChecked(object, path.resolve(dest), hex, (got) => `sha256:${hex} is damaged: its content hashes to sha256:${got}; ${dest} was left as it was`);
}

// The hex hash of every object in the store, sorted.
const allObjects = (root) => (fs.existsSync(root) ? fs.readdirSync(root).filter((d) => /^[0-9a-f]{2}$/.test(d)).sort() : [])
  .flatMap((d) => fs.readdirSync(path.join(root, d)).filter((n) => HEX.test(n) && n.startsWith(d)).sort());

// [{ hash, ok, actual }] for the named hashes, or for every object in the store when none is named.
export function storeVerify(project, hashes = []) {
  const root = storeRoot(project);
  const named = hashes.map(parseHash);
  const list = named.length ? named : allObjects(root);
  return list.map((hex) => {
    const actual = hashFile(knownObject(root, hex));
    return { hash: `sha256:${hex}`, ok: actual === hex, actual: `sha256:${actual}` };
  });
}

// Prune (DH-1649) reads tracked text files at the tip of every ref in these namespaces; refs/hb/workflow holds a private
// workflow route's copies of the ledger and task branches. History, stashes and other namespaces are not read.
const SCANNED = ['refs/heads', 'refs/remotes', 'refs/tags', 'refs/hb/workflow'];
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const CHUNK = 64 << 20;
const brokenRef = (ref, why) => new Error(`hb store prune stopped and removed nothing: ref ${ref} ${why}`);

// Map of wanted hex -> the first `<ref>:<path>` whose text names it. Each distinct tree and text blob is read once.
function citations(project, wanted) {
  const cited = new Map();
  const refs = run('git', ['for-each-ref', '--format=%(objectname) %(refname)', ...SCANNED], { cwd: project, allowFail: true });
  // for-each-ref skips a broken ref with a warning on stderr and still exits 0.
  if (!refs.ok || refs.stderr.trim()) throw new Error(`hb store prune stopped and removed nothing: git for-each-ref reported ${refs.stderr.trim() || `exit ${refs.status}`}`);
  const tips = refs.stdout.split('\n').filter(Boolean).map((l) => l.split(' '));
  if (!tips.length) return cited;
  const trees = run('git', ['cat-file', '--batch-check'], { cwd: project, allowFail: true, input: tips.map(([oid]) => `${oid}^{tree}\n`).join('') });
  const treeOf = trees.stdout.split('\n').slice(0, tips.length);
  const blobs = new Map(); // blob oid -> { at, size }, first ref and path seen
  const seenTrees = new Set();
  tips.forEach(([, ref], i) => {
    const [tree, type] = (treeOf[i] ?? '').split(' ');
    if (type !== 'tree') throw brokenRef(ref, `has no readable tree (${treeOf[i] || trees.stderr.trim() || 'no answer from git cat-file'})`);
    if (seenTrees.has(tree)) return;
    seenTrees.add(tree);
    const ls = run('git', ['ls-tree', '-r', '-z', '-l', tree], { cwd: project, allowFail: true });
    if (!ls.ok) throw brokenRef(ref, `has a tree git ls-tree cannot read: ${ls.stderr.trim()}`);
    for (const entry of ls.stdout.split('\0')) {
      const m = /^\d+ blob ([0-9a-f]+) +(\d+)\t(.*)$/s.exec(entry);
      if (m && !blobs.has(m[1])) blobs.set(m[1], { at: `${ref}:${m[3]}`, size: Number(m[2]) });
    }
  });
  // git cat-file --batch over chunks of about CHUNK bytes; shortcut: one blob is held in memory whole, stream if huge text blobs appear.
  const list = [...blobs];
  for (let i = 0; i < list.length && cited.size < wanted.size;) {
    const chunk = [];
    for (let bytes = 0; i < list.length && (!chunk.length || bytes + list[i][1].size <= CHUNK); i++) { chunk.push(list[i]); bytes += list[i][1].size; }
    const total = chunk.reduce((a, [, b]) => a + b.size + 100, 0);
    const out = run('git', ['cat-file', '--batch'], { cwd: project, allowFail: true, encoding: 'buffer', maxBuffer: total + (1 << 20), input: Buffer.from(chunk.map(([oid]) => `${oid}\n`).join('')) });
    if (!out.ok) throw new Error(`hb store prune stopped and removed nothing: git cat-file --batch failed: ${String(out.stderr).trim()}`);
    let pos = 0;
    for (const [oid, { at }] of chunk) {
      const nl = out.stdout.indexOf(10, pos);
      const header = out.stdout.toString('latin1', pos, nl).split(' ');
      if (header[0] !== oid || header[1] !== 'blob') throw brokenRef(at.split(':')[0], `cites a blob git cannot read: ${header.join(' ')}`);
      const body = out.stdout.subarray(nl + 1, nl + 1 + Number(header[2]));
      pos = nl + 2 + body.length;
      if (body.subarray(0, 8000).includes(0)) continue; // binary, as git grep -I judges it from the first 8000 bytes
      for (const [hit] of body.toString('latin1').matchAll(/[0-9a-f]{64}/gi)) {
        const hex = hit.toLowerCase();
        if (wanted.has(hex) && !cited.has(hex)) cited.set(hex, at);
      }
    }
  }
  return cited;
}

// The bytes of every object in the store, by its hex hash.
export const objectSizes = (project) => {
  const root = storeRoot(project);
  return new Map(allObjects(root).map((hex) => [hex, fs.statSync(objectPath(root, hex)).size]));
};

// The hashes among hexes whose object is whole and named by a tracked file or a task, so that no prune removes it (DH-2910).
export function citedObjects(project, hexes) {
  const root = storeRoot(project);
  const whole = new Set([...new Set(hexes)].filter((hex) => hashFile(objectPath(root, hex)) === hex));
  return new Set(whole.size ? citations(project, whole).keys() : []);
}

// Lists every object as { hash, bytes, cited: '<ref>:<path>' | null, recent, removed } and prints one line per object:
// `remove <hash> <bytes>`, `keep <hash> cited by <ref>:<path>` or `keep <hash> recent` (uncited, modified within 7 days).
// Age only ever keeps. With yes it removes the `remove` objects, checking each one's age again first, printing `removed <hash>`.
export function storePrune(project, { yes = false, now = Date.now(), print = () => {} } = {}) {
  const root = storeRoot(project);
  const hexes = allObjects(root);
  if (!hexes.length) return [];
  const cited = citations(project, new Set(hexes));
  const fresh = (stat) => now - stat.mtimeMs < RECENT_MS;
  const entries = hexes.map((hex) => {
    const stat = fs.statSync(objectPath(root, hex));
    return { hex, hash: `sha256:${hex}`, bytes: stat.size, cited: cited.get(hex) ?? null, recent: fresh(stat), removed: false };
  });
  for (const e of entries) print(e.cited ? `keep ${e.hash} cited by ${e.cited}` : e.recent ? `keep ${e.hash} recent` : `remove ${e.hash} ${e.bytes}`);
  if (!yes) return entries;
  for (const e of entries.filter((x) => !x.cited && !x.recent)) {
    const object = objectPath(root, e.hex);
    // A put racing the prune refreshes the time; that object is kept.
    if (fresh(fs.statSync(object))) { e.recent = true; print(`keep ${e.hash} recent`); continue; }
    fs.rmSync(object);
    e.removed = true;
    print(`removed ${e.hash}`);
  }
  return entries;
}
