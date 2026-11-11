import fs from 'node:fs';
import path from 'node:path';
import { exists, git, run, sha256, storeDir, treeHash, walk } from './util.mjs';

export const repoUrl = (s) => s.url ?? `https://github.com/${s.repo}`;
export const EXACT = /^\d+\.\d+\.\d+$/;
export const COMMIT = /^[0-9a-f]{40}$/;
// An exact pin names one release (x.y.z) or one full commit; anything else is a range or no pin.
function exactPin(source) {
  if (source.commit !== undefined) return { commit: source.commit };
  return EXACT.test(source.constraint ?? '') ? { version: source.constraint } : null;
}
const sameRepo = (a, b) => ['repo', 'url', 'path'].every((k) => a[k] === b[k]);

export const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};

// `constraint` is a version prefix: "5" means 5.x.y, "0.13" means 0.13.x.
export function latestStable(refs, constraint) {
  const tags = {};
  for (const line of refs.split('\n')) {
    const m = line.match(/^(\w+)\s+refs\/tags\/(v?(\d+\.\d+\.\d+))(\^\{\})?$/);
    if (!m) continue;
    const version = m[3];
    if (constraint && version !== constraint && !version.startsWith(`${constraint}.`)) continue;
    tags[version] = { tag: m[2], version, commit: m[4] || !tags[version] ? m[1] : tags[version].commit };
  }
  const best = Object.keys(tags).sort(compareVersions).pop();
  return best ? tags[best] : null;
}

// A commit pin is taken as it is: no lookup, so a moving upstream branch changes nothing.
export function pinRemote(id, source) {
  if (source.commit !== undefined) return { tag: null, version: source.commit.slice(0, 12), commit: source.commit };
  const url = repoUrl(source);
  const refs = run('git', ['ls-remote', '--tags', url]).stdout;
  const stable = latestStable(refs, source.constraint);
  if (stable) return stable;
  if (source.constraint) throw new Error(`${id}: ${url}: no stable release matches ${source.constraint}`);
  const commit = run('git', ['ls-remote', url, 'HEAD']).stdout.split(/\s/)[0];
  return { tag: null, version: commit.slice(0, 12), commit };
}

export const snapshotDir = (commit) => path.join(storeDir(), 'cache', 'git', commit);
// The marker snapshotGit writes last: a folder without it is a partial snapshot an offline load must refuse.
export const snapshotComplete = (commit) => exists(path.join(snapshotDir(commit), '.hb-complete'));

// Line endings stay as committed so shell hooks keep working.
export function snapshotGit(source, commit) {
  const dir = snapshotDir(commit);
  if (snapshotComplete(commit)) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const url = repoUrl(source);
  run('git', ['init', '-q'], { cwd: dir });
  // The fallback takes every branch and tag: a pinned tag need not sit on the default branch, and a server may refuse fetch by SHA.
  if (!git(dir, 'fetch', '-q', '--depth', '1', url, commit).ok) run('git', ['fetch', '-q', url, '+refs/heads/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*'], { cwd: dir });
  run('git', ['-c', 'core.autocrlf=false', 'checkout', '-q', commit], { cwd: dir });
  fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
  fs.writeFileSync(path.join(dir, '.hb-complete'), '');
  return dir;
}

const SKIP = new Set(['.git', 'node_modules', '.hb-complete']);

// `include` entries are path prefixes relative to the component root.
function selectFiles(root, include) {
  const files = walk(root, SKIP);
  if (!include) return files;
  return files.filter((f) => include.some((p) => f === p || f.startsWith(`${p}/`)));
}

function detectLicense(snapshot) {
  const file = fs.readdirSync(snapshot).find((f) => /^licen[cs]e/i.test(f));
  if (!file) return 'UNKNOWN';
  const text = fs.readFileSync(path.join(snapshot, file), 'utf8').slice(0, 2000);
  if (/Apache License/i.test(text)) return 'Apache-2.0';
  if (/MIT License|Permission is hereby granted/i.test(text)) return 'MIT';
  return 'UNKNOWN';
}

function resolveLocal(c) {
  const root = path.resolve(c.source.baseDir, c.source.path);
  if (!exists(root)) throw new Error(`local component not found: ${root}`);
  const files = selectFiles(root, c.include);
  return {
    source: { type: 'local', path: c.source.path },
    version: `local-${treeHash(root, files).slice(0, 12)}`,
    snapshot: 'content',
    treeSha256: treeHash(root, files),
    license: c.license ?? 'project',
  };
}

// A checksum service can answer with a transient failure; these statuses are worth another attempt.
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const ATTEMPT_TIMEOUT_MS = 5000;
const RETRY_DELAYS_MS = [200, 400];

class HttpStatusError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

// One attempt; its 5-second timeout also covers the body read, and an expiry aborts the request.
async function fetchOnce(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new HttpStatusError(res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Delays are fixed, so a Retry-After header cannot stretch them; every other failure is a network, body-read
// or timeout failure and is retried.
async function fetchText(id, url) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(url);
    } catch (err) {
      if (err instanceof HttpStatusError && !RETRY_STATUS.has(err.status)) throw new Error(`${id}: ${url}: ${err.message}`);
      if (attempt === RETRY_DELAYS_MS.length) throw new Error(`${id}: ${url}: checksum download failed after ${attempt + 1} attempts: ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

const moved = (id, locked, now) => `${id} ${locked.version}: tag ${locked.tag} moved from ${locked.commit} to ${now.commit}; refusing the moved release; to take another release, change source.constraint`;

// `locked` is the lock entry of an exact pin: a refresh must reproduce its commit and asset hashes or refuse.
async function resolveTool(id, c, pinned, locked) {
  if (pinned) return pinned;
  const url = repoUrl(c.source);
  const stable = latestStable(run('git', ['ls-remote', '--tags', url]).stdout, c.source.constraint);
  if (!stable) throw new Error(`${id}: ${url}: no stable release`);
  if (locked && stable.commit !== locked.commit) throw new Error(moved(id, locked, stable));
  const sums = await fetchText(id, `${url}/releases/download/${stable.tag}/${c.checksums ?? 'checksums.txt'}`);
  const assets = {};
  for (const [platform, name] of Object.entries(c.assets)) {
    const sum = sums.split('\n').map((l) => l.trim().split(/\s+\*?/)).find((p) => p[1] === name)?.[0];
    if (!sum) throw new Error(`${c.source.repo} ${stable.tag}: no checksum for ${name}`);
    const lockedSum = locked?.assets?.[platform]?.sha256;
    if (lockedSum !== undefined && lockedSum !== sum) throw new Error(`${id} ${stable.version}: ${name} sha256 is ${sum} in the release and ${lockedSum} in the lock; refusing the changed asset`);
    assets[platform] = { name, sha256: sum };
  }
  return {
    source: sourceKey(c.source),
    version: stable.version,
    tag: stable.tag,
    commit: stable.commit,
    assets,
    license: c.license ?? 'UNKNOWN',
  };
}

// Returns the lock entry; a pinned remote entry is reused unless `refresh` is set.
export const sourceKey = (s) => Object.fromEntries(['type', 'repo', 'url', 'path', 'constraint', 'commit'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));

export async function resolveComponent(id, c, pinned, refresh = false) {
  const source = sourceKey(c.source);
  const keep = !refresh && pinned && JSON.stringify(pinned.source) === JSON.stringify(source) ? pinned : undefined;
  const exact = exactPin(c.source);
  const locked = pinned && exact && sameRepo(pinned.source, source) && (exact.version ? pinned.version === exact.version : pinned.commit === exact.commit) ? pinned : undefined;
  if (c.kind === 'tool') return { kind: c.kind, ...(await resolveTool(id, c, keep, locked)) };
  if (c.source.type === 'local') return { kind: c.kind, ...resolveLocal(c) };
  const pin = keep ?? pinRemote(id, c.source);
  if (locked && pin.commit !== locked.commit) throw new Error(moved(id, locked, pin));
  const snapshot = snapshotGit(c.source, pin.commit);
  const root = c.source.path ? path.join(snapshot, c.source.path) : snapshot;
  const files = selectFiles(root, c.include);
  if (!files.length) throw new Error(`${id}: nothing selected from ${pin.commit}`);
  const hash = treeHash(root, files);
  // A constraint change can land on the same tree; a repo or path change selects a different one.
  const sameTree = pinned && pinned.commit === pin.commit && sameRepo(pinned.source, source)
    && JSON.stringify(pinned.include ?? null) === JSON.stringify(c.include ?? null);
  if (sameTree && pinned.treeSha256 !== hash) throw new Error(`${id} ${pin.version}: pinned treeSha256 mismatch (${hash} found, ${pinned.treeSha256} locked)`);
  return {
    kind: c.kind,
    source,
    include: c.include ?? null,
    version: pin.version,
    tag: pin.tag ?? null,
    commit: pin.commit,
    treeSha256: hash,
    license: c.license ?? detectLicense(snapshot),
  };
}

// Absolute directory and file list of a resolved component's content.
export function componentContent(c, entry) {
  const root = c.source.type === 'local'
    ? path.resolve(c.source.baseDir, c.source.path)
    : path.join(snapshotGit(c.source, entry.commit), c.source.path ?? '');
  return { root, files: selectFiles(root, c.include) };
}

// Bases join the fingerprint only when there are some, so a harness without them keeps its value.
export function lockFingerprint(components, bases = {}) {
  const ids = Object.keys(components).sort();
  const parts = ids.map((id) => [id, components[id].version, components[id].commit ?? null, components[id].treeSha256 ?? null]);
  const refs = Object.keys(bases).sort();
  return sha256(JSON.stringify(refs.length ? [parts, refs.map((ref) => [ref, bases[ref].version, bases[ref].commit])] : parts));
}

export function diffLocks(before = {}, after = {}) {
  const lines = [];
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [a, b] = [before[id], after[id]];
    if (!a) lines.push(`+ ${id} ${b.version}`);
    else if (!b) lines.push(`- ${id} ${a.version}`);
    else if (a.version !== b.version || a.treeSha256 !== b.treeSha256 || (b.source.type !== 'local' && a.commit !== b.commit)) {
      lines.push(`~ ${id} ${a.version} -> ${b.version}`);
    }
  }
  return lines;
}
