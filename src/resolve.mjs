import { currentWorkflow, workflowMigration } from './names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { builderRoot } from './identity.mjs';
import { proxyFetch, requestFailure } from './proxy.mjs';
import { exists, run, sha256, storeDir, treeHash, walk } from './util.mjs';
import { withConfigEntry, withLongPaths } from './git-longpaths.mjs';
import { remoteGitEnv } from '../components/backlog/lib/remotes.mjs';

export const repoUrl = (s) => s.url ?? `https://github.com/${s.repo}`;
export const EXACT = /^\d+\.\d+\.\d+$/;
export const COMMIT = /^[0-9a-f]{40}$/;

const ALLOWED_URL = /^(?:https:\/\/|ssh:\/\/|file:\/\/)/;
const SCP_URL = /^[^@/:\s]+@[^/:\s]+:\S+$/;
const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|[\\/])/;
const within = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

// A manifest component's download address is semi-trusted, so only the forms the guide documents pass: an https,
// ssh or file URL, the user@host:path shape, or a scheme-less absolute local path. Git transports that start a
// command (ext:: and friends) and a leading dash (read as a git option) are refused before any git command runs.
export function checkSourceUrl(id, source) {
  const url = source.url;
  if (url === undefined) return;
  const fail = (why) => {
    throw new Error(`${id}: source.url ${why}; use https://, ssh://, user@host:path, file:// or an absolute local path`);
  };
  if (typeof url !== 'string') fail('is not text');
  if (url.includes('::')) fail('uses a "::" git transport, which can run an arbitrary command');
  if (url.startsWith('-')) fail('starts with a dash, which git reads as an option');
  if (!ALLOWED_URL.test(url) && !SCP_URL.test(url) && !ABSOLUTE_PATH.test(url)) fail('is not an allowed download address');
}

// A remote component is read from inside its fetched snapshot, where nothing legitimate escapes. An absolute path
// or a dot-dot segment could point at another folder, so both are refused, like the git reference's own subpath.
function remotePath(id, source) {
  const sub = source.path ?? '';
  if (typeof sub !== 'string' || ABSOLUTE_PATH.test(sub) || sub.split(/[\\/]/).includes('..')) {
    throw new Error(`${id ? `${id}: ` : ''}source.path must stay inside the fetched snapshot: it is absolute or holds a ".." segment`);
  }
  return sub;
}

// The layer that declares a local component: its manifest's project or extended folder, this builder's checkout for a
// profile under it, or a git base's snapshot root. baseDir is the manifest's folder, so the first two are known from it
// and the snapshot root is the cache entry the fetched manifest was read from.
function layerRoot(baseDir) {
  if (within(baseDir, builderRoot)) return builderRoot;
  // A profile sits in the tree that holds its profiles folder, which is the builder root this profile's
  // ../../components/<name> lands in; a copied checkout keeps the same shape.
  if (path.basename(path.dirname(baseDir)) === 'profiles') return path.dirname(path.dirname(baseDir));
  const cache = path.join(storeDir(), 'cache', 'git');
  const fromCache = path.relative(cache, baseDir);
  if (fromCache && !fromCache.startsWith('..') && !path.isAbsolute(fromCache)) return path.join(cache, fromCache.split(path.sep)[0]);
  return baseDir;
}

// A root is read only when it resolves, through any symbolic links, inside the tree that sanctions it: the layer's tree
// or this builder's checkout for a local source, the fetched snapshot for a remote one. A missing root is left to the
// caller's not-found refusal.
function checkedRoot(root, parents, id) {
  if (!exists(root)) return root;
  const real = fs.realpathSync(root);
  if (!parents.some((p) => within(real, fs.realpathSync(p)))) {
    throw new Error(`${id ? `${id}: ` : ''}component root ${root} resolves through a symbolic link to ${real}, outside ${[...new Set(parents)].join(' or ')}; refusing to read it`);
  }
  return real;
}

// A local component is read from the tree of the layer that declares it, or from this builder's checkout, which the
// shipped profile's ../../components/<name> and the documented git-base profile form both land in. Dot-dot segments
// that stay inside are legitimate; a path resolving outside both is refused before it is read.
function localPath(source, id) {
  const base = path.resolve(source.baseDir);
  const root = path.resolve(base, source.path);
  const layer = layerRoot(base);
  if (within(root, layer) || within(root, builderRoot)) return checkedRoot(root, [layer, builderRoot], id);
  throw new Error(`${id ? `${id}: ` : ''}source.path resolves outside the manifest layer's root and this builder's checkout`);
}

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

// The waits between attempts of a tag lookup and of a checksum download.
const RETRY_DELAYS_MS = [200, 400];

// The git call and the wait of a tag lookup, as a seam a test replaces to answer offline and without waiting. The wait
// blocks, because pinRemote is called from synchronous code (src/manifest.mjs).
export const remote = {
  run: (args) => run('git', args, { allowFail: true }),
  pause: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
};

// A short DNS or network failure retries like the checksum download; a lookup that keeps failing stops the command,
// never falling back to the lock, since a moved exact-pin tag could not be detected (DH-1368).
function lsRemote(id, url, args) {
  for (let attempt = 0; ; attempt++) {
    const res = remote.run(['ls-remote', ...args]);
    if (res.ok) return res.stdout;
    if (attempt === RETRY_DELAYS_MS.length) {
      const why = (res.stderr || res.error?.message || `exit ${res.status}`).trim().slice(-800);
      throw new Error(`${id}: ${url}: git ls-remote failed after ${attempt + 1} attempts: ${why}`);
    }
    remote.pause(RETRY_DELAYS_MS[attempt]);
  }
}

// A commit pin is taken as it is: no lookup, so a moving upstream branch changes nothing.
export function pinRemote(id, source) {
  if (source.commit !== undefined) return { tag: null, version: source.commit.slice(0, 12), commit: source.commit };
  const url = repoUrl(source);
  const refs = lsRemote(id, url, ['--tags', url]);
  const stable = latestStable(refs, source.constraint);
  if (stable) return stable;
  if (source.constraint) {
    const newest = latestStable(refs);
    throw new Error(`${id}: ${url}: no stable release matches ${source.constraint}${newest ? `; the newest stable version there is ${newest.version}` : ''}`);
  }
  const commit = lsRemote(id, url, [url, 'HEAD']).split(/\s/)[0];
  return { tag: null, version: commit.slice(0, 12), commit };
}

// With `paths` it is the smaller copy that holds only those paths of the commit. Its own folder name and marker keep every
// hb, an older release too, from reading it as the whole commit.
export const snapshotDir = (commit, paths) => path.join(storeDir(), 'cache', 'git', paths ? `${commit}-part-${sha256(JSON.stringify([...paths].sort())).slice(0, 12)}` : commit);
const markerIn = (dir, paths) => path.join(dir, paths ? '.hb-part' : '.hb-complete');
// The marker snapshotGit writes last, only once the checked-out files match the commit: a folder without it is a partial
// snapshot an offline load must refuse. A marker an earlier release wrote is trusted as it is.
export const snapshotComplete = (commit, paths) => exists(markerIn(snapshotDir(commit, paths), paths));
// The finished copy in the store that holds these paths, the whole commit first, or null.
export function storedSnapshot(commit, paths) {
  if (snapshotComplete(commit)) return snapshotDir(commit);
  return paths && snapshotComplete(commit, paths) ? snapshotDir(commit, paths) : null;
}

// The commit's tracked files and links, as { mode, file }.
const trackedFiles = (dir, commit, env) => run('git', ['ls-tree', '-r', '-z', commit], { cwd: dir, env }).stdout.split('\0')
  .filter((entry) => entry.includes('\t')).map((entry) => ({ mode: entry.slice(0, 6), file: entry.slice(entry.indexOf('\t') + 1) }));
const atOrBelow = (file, paths) => paths.some((p) => file === p || file.startsWith(`${p}/`));

// The tracked paths of the checkout in dir, or those at or below `paths`, that are missing or differ from the commit
// (DH-1709): Git on Windows can skip a path that is too long and still exit 0. Gitlinks (mode 160000) have no files; lstat
// keeps a committed link unfollowed.
function snapshotGaps(dir, commit, env, paths) {
  const gaps = new Set();
  const status = run('git', ['-c', 'core.autocrlf=false', 'status', '--porcelain', '-z', '--untracked-files=no'], { cwd: dir, env }).stdout;
  for (const entry of status.split('\0')) if (entry.length > 3) gaps.add(entry.slice(3));
  for (const { mode, file } of trackedFiles(dir, commit, env)) {
    if (mode === '160000' || (paths && !atOrBelow(file, paths))) continue;
    try { fs.lstatSync(path.join(dir, file)); } catch { gaps.add(file); }
  }
  return [...gaps].sort();
}

// Keep a nonempty partial at a stable destination. A second caller that saw the same partial
// cannot rename a later winner over it, even if the first caller stopped just after the move.
function retirePartial(dir, marker) {
  try {
    const stat = fs.lstatSync(dir, { bigint: true });
    const files = fs.readdirSync(dir);
    if (files.includes(path.basename(marker)) || exists(marker)) return;
    if (!files.length) fs.rmdirSync(dir);
    else fs.renameSync(dir, `${dir}.partial-${stat.ino}`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

// The folder of a finished copy of the commit. `paths` (files and folders, relative to the repository root) asks for no more
// than those: a stored copy that holds them is used, else only they are downloaded, and when that fails the whole commit
// comes as without them, with one line that says why. A folder on this computer has no download to make smaller.
export function snapshotGit(source, commit, paths) {
  if (!COMMIT.test(commit ?? '')) throw new Error('the snapshot commit is not 40 lowercase hex characters; refusing to write or remove a snapshot folder from it');
  const stored = storedSnapshot(commit, paths);
  if (stored) return stored;
  if (paths && !ABSOLUTE_PATH.test(repoUrl(source))) {
    try {
      return publishSnapshot(commit, paths, (dir) => checkoutPart(source, commit, dir, paths));
    } catch (error) {
      console.error(`hb: ${repoUrl(source)}: the needed files alone could not be downloaded (${error.message.trim().replace(/\s+/g, ' ')}); downloading the whole repository`);
    }
  }
  return publishSnapshot(commit, undefined, (dir) => checkoutSnapshot(source, commit, dir));
}

// `fill` writes a checked copy into a scratch folder and returns the paths it holds, undefined for the whole commit.
function publishSnapshot(commit, paths, fill) {
  fs.mkdirSync(path.dirname(snapshotDir(commit)), { recursive: true });
  let scratch = fs.mkdtempSync(`${snapshotDir(commit)}-`);
  try {
    const held = fill(scratch);
    const dir = snapshotDir(commit, held);
    fs.rmSync(path.join(scratch, '.git'), { recursive: true, force: true });
    fs.writeFileSync(markerIn(scratch, held), '');
    retirePartial(dir, markerIn(dir, held));
    // A marked directory is nonempty, so rename cannot replace a concurrent winner.
    if (!snapshotComplete(commit, held)) {
      fs.renameSync(scratch, dir);
      scratch = null;
    }
    return dir;
  } catch (error) {
    const winner = storedSnapshot(commit, paths);
    if (!winner) throw error;
    return winner;
  } finally {
    if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function checkoutSnapshot(source, commit, dir) {
  const url = repoUrl(source);
  // On Windows core.longpaths=true for these Git processes only, as runs get it (DH-1551); no config file is written.
  const env = withLongPaths(process.env);
  run('git', ['init', '-q'], { cwd: dir, env });
  // The fallback takes every branch and tag: a pinned tag need not sit on the default branch, and a server may refuse fetch by SHA.
  if (!run('git', ['fetch', '-q', '--depth', '1', url, commit], { cwd: dir, env, allowFail: true }).ok) {
    run('git', ['fetch', '-q', url, '+refs/heads/*:refs/remotes/origin/*', '+refs/tags/*:refs/tags/*'], { cwd: dir, env });
    if (!run('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd: dir, env, allowFail: true }).ok) {
      const next = source.commit !== undefined
        ? 'set source.commit in the manifest to a commit the repository has now'
        : 'run hb update, which takes the newest version the manifest allows or says what to change there, and then hb upgrade --locked, which installs it';
      throw new Error(`${url} does not hold the pinned commit ${commit}; its history may have been replaced. First ask its maintainers why; to take another version, ${next}`);
    }
  }
  checkoutFiles(dir, commit, env);
}

// Fetches the commit without its files, then lets the checkout download the files at or below `paths`. The attributes files
// in the folders above them come along, because they set line endings. Returns what the copy holds: `paths`, or undefined.
function checkoutPart(source, commit, dir, paths) {
  const url = repoUrl(source);
  const local = withLongPaths(process.env);
  run('git', ['init', '-q'], { cwd: dir, env: local });
  // The checkout downloads too, so it gets the environment of a fetch. Background upkeep would write into .git while it is removed.
  const env = withConfigEntry(remoteGitEnv(['fetch'], local, dir), 'maintenance.auto', 'false');
  // The checkout asks the remote by its name, so a bare URL is not enough.
  run('git', ['remote', 'add', 'origin', url], { cwd: dir, env });
  run('git', ['fetch', '-q', '--depth', '1', '--no-tags', '--filter=blob:none', 'origin', commit], { cwd: dir, env });
  // A server that ignores the filter has sent every file; Git's own warning about it can be translated.
  if (!/^\?/m.test(run('git', ['rev-list', '--objects', '--missing=print', commit], { cwd: dir, env }).stdout)) {
    checkoutFiles(dir, commit, env);
    console.error(`hb: ${url}: its server has no partial downloads (uploadpack.allowFilter), so it sent the whole repository`);
    return undefined;
  }
  const link = trackedFiles(dir, commit, env).find(({ mode, file }) => mode === '120000' && paths.some((p) => atOrBelow(p, [file])));
  if (link) throw new Error(`${link.file} is a symbolic link`);
  const above = paths.flatMap((p) => p.split('/').map((_, i, parts) => [...parts.slice(0, i), '.gitattributes'].join('/')));
  const wanted = [...new Set([...paths, ...above])];
  fs.mkdirSync(path.join(dir, '.git/info'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git/info/sparse-checkout'), wanted.map((p) => `/${p.replace(/[\\*?[ ]/g, '\\$&')}\n`).join(''));
  checkoutFiles(dir, commit, withConfigEntry(withConfigEntry(env, 'core.sparseCheckout', 'true'), 'core.sparseCheckoutCone', 'false'), wanted);
  return paths;
}

// Line endings stay as committed so shell hooks keep working.
function checkoutFiles(dir, commit, env, paths) {
  const checkout = run('git', ['-c', 'core.autocrlf=false', 'checkout', '-q', commit], { cwd: dir, env });
  const gaps = snapshotGaps(dir, commit, env, paths);
  if (gaps.length) {
    const said = checkout.stderr.trim().slice(-800) || 'nothing';
    throw new Error(`snapshot of ${commit} is incomplete: ${gaps.length} files missing or changed (${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? ', ...' : ''}); git said: ${said}`);
  }
}

const SKIP = new Set(['.git', 'node_modules', '.hb-complete']);

// `include` entries are path prefixes relative to the component root. A symbolic link is refused rather than followed,
// so a component copies only the regular files it holds and never a link target; any other non-regular entry is
// refused the same way, like the host workflow source.
export function selectFiles(root, include, id, kind) {
  const files = walk(root, SKIP);
  for (const f of files) {
    const file = path.join(root, f);
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error(`${id ? `${id}: ` : ''}${file} is a symbolic link to ${fs.readlinkSync(file)}; refusing to copy through it`);
    if (!stat.isFile()) throw new Error(`${id ? `${id}: ` : ''}${file} is not a regular file; refusing to copy it`);
  }
  if (!include) return files;
  if (kind === 'workflows') {
    for (const entry of include) {
      const [name, ...rest] = entry.split('/');
      const current = currentWorkflow(name);
      if (current === name || (rest.length && rest.join('/') !== `${name}.yaml`) || exists(path.join(root, entry))) continue;
      const replacement = rest.length ? `${current}/${current}.yaml` : current;
      if (files.includes(`${current}/${current}.yaml`)) throw new Error([
        `components.${id}.include: replace ${entry} with ${replacement} in the project manifest.`,
        ...workflowMigration(),
      ].join('\n'));
    }
  }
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

function resolveLocal(id, c) {
  const root = localPath(c.source, id);
  if (!exists(root)) throw new Error(`local component not found: ${root}`);
  const files = selectFiles(root, c.include, id, c.kind);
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

class HttpStatusError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

// The one HTTP request an attempt makes, as a seam a test replaces to answer offline; the default defers to the
// runtime's fetch, which the existing tests replace, through the proxy the environment names.
export const http = { fetch: proxyFetch };

// One attempt; its 5-second timeout also covers the body read, and an expiry aborts the request.
async function fetchOnce(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ATTEMPT_TIMEOUT_MS);
  try {
    const res = await http.fetch(url, { signal: controller.signal });
    if (!res.ok) throw new HttpStatusError(res.status);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// Delays are fixed, so a Retry-After header cannot stretch them; every other failure is a network, body-read
// or timeout failure and is retried.
async function fetchText(id, url, what = 'checksum download') {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetchOnce(url);
    } catch (err) {
      if (err instanceof HttpStatusError && !RETRY_STATUS.has(err.status)) throw new Error(`${id}: ${url}: ${requestFailure(err)}`, { cause: err });
      if (attempt === RETRY_DELAYS_MS.length) throw new Error(`${id}: ${url}: ${what} failed after ${attempt + 1} attempts: ${requestFailure(err)}`, { cause: err });
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

// The sha256 GitHub computed for each uploaded asset of the resolved tag, by asset name. undefined when the source
// names no github.com repo, else a Map whose value is the sha256 hex digest or null when that asset reports none.
async function releaseDigests(id, source, tag) {
  if (typeof source.repo !== 'string') return undefined;
  const body = JSON.parse(await fetchText(id, `https://api.github.com/repos/${source.repo}/releases/tags/${tag}`, 'release metadata read'));
  const assets = Array.isArray(body?.assets) ? body.assets : [];
  return new Map(assets.map((a) => [a?.name, typeof a?.digest === 'string' ? a.digest : null]));
}

const moved = (id, locked, now) => `${id} ${locked.version}: tag ${locked.tag} moved from ${locked.commit} to ${now.commit}; refusing the moved release; to take another release, change source.constraint`;

// `locked` is the lock entry of an exact pin: a refresh must reproduce its commit and asset hashes or refuse.
async function resolveTool(id, c, pinned, locked) {
  if (pinned) return pinned;
  const url = repoUrl(c.source);
  const stable = latestStable(lsRemote(id, url, ['--tags', url]), c.source.constraint);
  if (!stable) throw new Error(`${id}: ${url}: no stable release`);
  if (locked && stable.commit !== locked.commit) throw new Error(moved(id, locked, stable));
  const sums = await fetchText(id, `${url}/releases/download/${stable.tag}/${c.checksums ?? 'checksums.txt'}`);
  // The digest GitHub computed for the upload is a second channel beside the checksums file published in the same
  // release; a failed read keeps the checksum-file result instead of blocking a refresh that works today.
  const digests = await releaseDigests(id, c.source, stable.tag).catch((err) => err);
  const assets = {};
  const unconfirmed = [];
  for (const [platform, name] of Object.entries(c.assets)) {
    const sum = sums.split('\n').map((l) => l.trim().split(/\s+\*?/)).find((p) => p[1] === name)?.[0];
    if (!sum) throw new Error(`${c.source.repo} ${stable.tag}: no checksum for ${name}`);
    const lockedSum = locked?.assets?.[platform]?.sha256;
    if (lockedSum !== undefined && lockedSum !== sum) throw new Error(`${id} ${stable.version}: ${name} sha256 is ${sum} in the release and ${lockedSum} in the lock; refusing the changed asset`);
    const digest = (digests instanceof Map ? digests.get(name) : null)?.match(/^sha256:([0-9a-f]{64})$/)?.[1];
    if (digest !== undefined) {
      if (digest !== sum) throw new Error(`${id} ${stable.version}: ${name} sha256 is ${sum} in the checksum file and ${digest} in the GitHub asset digest; refusing the changed asset`);
    } else unconfirmed.push(name);
    assets[platform] = { name, sha256: sum };
  }
  if (unconfirmed.length) {
    const status = digests instanceof Error ? digests.cause?.status : undefined;
    const why = digests instanceof Error ? `the release metadata could not be read (${digests.message})`
      : `${unconfirmed.join(', ')}: ${digests === undefined ? 'the source is not a github.com repository' : 'the release metadata reports no digest'}`;
    console.error(`hb: ${id} ${stable.version}: ${status === 403 || status === 429
      ? `GitHub did not give the release metadata (HTTP ${status}): this is its hourly limit for requests without a sign-in; the checksum file and the committed lock still hold, and there is nothing for you to do`
      : `${why}; using the checksum file, with the committed lock as the trust anchor`}`);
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
  checkSourceUrl(id, c.source);
  const source = sourceKey(c.source);
  const keep = !refresh && pinned && JSON.stringify(pinned.source) === JSON.stringify(source) ? pinned : undefined;
  const exact = exactPin(c.source);
  const locked = pinned && exact && sameRepo(pinned.source, source) && (exact.version ? pinned.version === exact.version : pinned.commit === exact.commit) ? pinned : undefined;
  if (c.kind === 'tool') return { kind: c.kind, ...(await resolveTool(id, c, keep, locked)) };
  if (c.source.type === 'local') return { kind: c.kind, ...resolveLocal(id, c) };
  // The remote path is checked before the first git command, like the download address.
  const sub = remotePath(id, c.source);
  const pin = keep ?? pinRemote(id, c.source);
  if (locked && pin.commit !== locked.commit) throw new Error(moved(id, locked, pin));
  // Both the on-disk lock's commit and a manifest-pinned commit are checked here, on every build path, so neither
  // reaches the snapshot folder or its recursive remove.
  if (!COMMIT.test(pin.commit ?? '')) {
    const field = keep ? 'the lock commit' : c.source.commit !== undefined ? 'source.commit' : 'the resolved commit';
    throw new Error(`${id}: ${field} is not 40 lowercase hex characters; refusing to write a snapshot from it${keep ? ' (run hb update to rewrite the lock)' : ''}`);
  }
  const snapshot = snapshotGit(c.source, pin.commit);
  const root = checkedRoot(path.join(snapshot, sub), [snapshot], id);
  const files = selectFiles(root, c.include, id, c.kind);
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
export function componentContent(id, c, entry, { offline = false } = {}) {
  if (c.source.type === 'local') {
    const root = localPath(c.source, id);
    return { root, files: selectFiles(root, c.include, id, c.kind) };
  }
  const sub = remotePath(undefined, c.source);
  if (offline && !COMMIT.test(entry.commit ?? '')) throw new Error('invalid offline component pin');
  const snapshot = offline ? storedSnapshot(entry.commit) : snapshotGit(c.source, entry.commit);
  if (!snapshot) throw new Error('component snapshot unavailable offline');
  const root = checkedRoot(path.join(snapshot, sub), [snapshot], id);
  return { root, files: selectFiles(root, c.include, id, c.kind) };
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
