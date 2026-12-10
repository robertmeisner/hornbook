// The artifact store (DH-1648): a large file is kept once under its SHA-256 in <git common dir>/hb-store/sha256/<2 hex>/<hex>,
// so every worktree of the clone shares it and Git never commits it. Outside <git common dir>/hb/, whose caches hb clean
// may remove. Writes go through a temporary file and a rename; get and verify rehash, so a damaged object is never used.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { git } from './util.mjs';

const HEX = /^[0-9a-f]{64}$/;

// Read in chunks, so media larger than one buffer can be hashed.
function hashFile(file) {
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

// [{ hash, ok, actual }] for the named hashes, or for every object in the store when none is named.
export function storeVerify(project, hashes = []) {
  const root = storeRoot(project);
  const named = hashes.map(parseHash);
  const list = named.length ? named : (fs.existsSync(root) ? fs.readdirSync(root).filter((d) => /^[0-9a-f]{2}$/.test(d)).sort() : [])
    .flatMap((d) => fs.readdirSync(path.join(root, d)).filter((n) => HEX.test(n) && n.startsWith(d)).sort());
  return list.map((hex) => {
    const actual = hashFile(knownObject(root, hex));
    return { hash: `sha256:${hex}`, ok: actual === hex, actual: `sha256:${actual}` };
  });
}
