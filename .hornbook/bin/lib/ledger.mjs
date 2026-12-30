// The ledger branch: reads from one commit, writes by compare-and-swap push.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir, forgetFetch, goneBranches, recordFetch, recordGone } from './cache.mjs';
import { parseTask, parseYaml } from './format.mjs';
import { identityGone, processStart } from './heavy-checks.mjs';
import { joinEdit } from './merge-card.mjs';
import { manifestPath } from './names.mjs';
import { forgetRemoteMemo, originRoute, pushWorkflowRefs, remoteGit } from './remotes.mjs';
import { connectionLost, fetchFailure, heldLock, heldLockRefusal, isLockRace, LOCK_ATTEMPTS, lockRetry, NET_RETRY_MS, netRetry, noAnswer, signInWanted } from './ref-lock.mjs';
import { sweepRunRefs } from './run-refs.mjs';

export { fetchFailure, isLockRace, lockRetry } from './ref-lock.mjs';

export const BRANCH = 'hb/backlog';
export const REMOTE_REF = `refs/remotes/origin/${BRANCH}`;

// The environment every git process of the current call gets; task.mjs sets it per call and resets it after.
let callEnv = process.env;
export const setGitEnv = (env = process.env) => { callEnv = env; };
export const gitEnv = () => callEnv;
// Where the line naming a run branch ref removed before a fetch goes (DH-1754); task.mjs sets it per call.
const toStderr = (line) => { process.stderr.write(`${line}\n`); };
let refNotice = toStderr;
export const setRefNotice = (fn = toStderr) => { refNotice = fn; };

// One policy for every git start in this file (DH-17). A start the computer refused for lack of resources (EAGAIN or
// ENOMEM, as on a busy machine) is tried again up to four times, 25, 50, 100 and 200 ms apart; when it is still refused
// the call throws, so a caller never reads a start that did not happen as a git answer such as "not an ancestor". A
// process that started is never run again, whatever its exit. Any other start error throws too, with its code, unless
// the caller asked for failures back (allowFail), which keeps what such a caller gets today.
const RETRY_MS = [25, 50, 100, 200];
const pause = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };
// `start` is the process that stands for the git command: git itself, or the watch around a read (DH-2982).
const spawnHidden = (command, args, options, start = { command, args }) => spawnSync(start.command, start.args, { ...options, windowsHide: true });
let starter = { spawn: spawnHidden, sleep: pause };
// Test seam: replace the spawn and the sleep; no argument restores them.
export const setGitSpawn = (over = {}) => { starter = { spawn: spawnHidden, sleep: pause, ...over }; };
const notStarted = (res) => res.error?.syscall?.startsWith('spawnSync') && res.status === null && res.signal === null;
const refused = (res) => notStarted(res) && ['EAGAIN', 'ENOMEM'].includes(res.error.code);
export function spawnGit(args, options, { allowFail = false } = {}) {
  // Retry diagnostics are parsed in English, including direct batch/status calls.
  const start = remoteGit(args, options?.env ?? process.env, options?.cwd);
  const childOptions = { ...options, env: { ...start.env, LC_ALL: 'C', LANG: 'C', LANGUAGE: 'C' } };
  let res = starter.spawn('git', args, childOptions, start);
  for (const ms of RETRY_MS) {
    if (!refused(res)) break;
    starter.sleep(ms);
    res = starter.spawn('git', args, childOptions, start);
  }
  if (res.error && (refused(res) || !allowFail)) {
    const ended = silentEnd(res);
    throw Object.assign(new Error(`git ${args.join(' ')}: ${ended}`), { ended });
  }
  return res;
}
// How a git process that printed nothing ended, or why it did not start, so the next such failure can be told apart.
const silentEnd = (res) => res.error
  ? `Git ${notStarted(res) ? 'could not run' : 'did not complete'} (${res.error.code ?? 'no code'}: ${res.error.message})`
  : `Git printed nothing; ${res.signal ? `it was ended by signal ${res.signal}` : `exit status ${res.status}`}`;

// What git printed, and the signal when one ended it after that, since the text alone would look like the whole cause.
const withSignal = (res, text) => (text && res.signal ? `${text}\nGit was ended by signal ${res.signal}` : text);

// Git reads these like its own -c options, after GIT_CONFIG_COUNT and prior inherited -c options.
export function configEnv(env, config) {
  if (!config) return env;
  const quote = (text) => `'${text.replace(/['!]/g, (c) => `'\\${c}'`)}'`;
  return { ...env, GIT_CONFIG_PARAMETERS: [env.GIT_CONFIG_PARAMETERS, ...config.map(([key, value]) => `${quote(key)}=${quote(value)}`)].filter(Boolean).join(' ') };
}

// With `ended`, a failed result that printed no error also says how git ended, in a field of that name (DH-2578).
export function git(cwd, args, { input, env, allowFail = false, raw = false, bytes = false, config, ended = false } = {}) {
  // An empty run branch ref left by an interrupted start makes every fetch fail with "bad object" (DH-1754).
  if (args[0] === 'fetch') for (const line of sweepRunRefs(cwd)) refNotice(line);
  const effective = configEnv({ ...callEnv, ...env }, config);
  const res = spawnGit(args, { cwd, input, encoding: bytes ? 'buffer' : 'utf8', maxBuffer: 1 << 28, env: effective, windowsHide: true }, { allowFail });
  if (res.status !== 0 && !allowFail) {
    const detail = (res.stderr?.length ? res.stderr : res.stdout ?? '').toString().trim();
    throw new Error(`git ${args.join(' ')}: ${withSignal(res, detail) || silentEnd(res)}`);
  }
  const out = bytes ? res.stdout ?? Buffer.alloc(0) : res.stdout ?? '';
  const err = withSignal(res, (res.stderr ?? '').toString().trim());
  return { ok: res.status === 0, status: res.status, out: bytes || raw ? out : out.trim(), err, ...(ended && res.status !== 0 && !err ? { ended: silentEnd(res) } : {}) };
}

// route.run for a backlog fetch, which says how a silent git ended. A private route's refusal hides a start the computer
// refused, so that is added to it here.
function runFetch(repo, route, args, specs, options) {
  let failed;
  const run = (cwd, list, given) => {
    try { return git(cwd, list, { ...given, ...options, ended: true }); } catch (e) { failed = e; throw e; }
  };
  try { return route.run(run, repo, args, specs); } catch (e) {
    if (e !== failed && failed?.ended) e.message += `; ${failed.ended}`;
    throw e;
  }
}

export const repoRoot = (cwd) => git(cwd, ['rev-parse', '--show-toplevel']).out;

// Where a fetch lands origin's refs before hb moves the tracking refs from them (DH-1864).
const fetchedPrefix = (route) => `refs/hb/fetched/${route.key ?? 'origin'}`;

// Whether git takes `name` as a branch name; asked once per name and process.
const branchNames = new Map();
const validBranch = (repo, name) => {
  if (!branchNames.has(name)) branchNames.set(name, git(repo, ['check-ref-format', `refs/heads/${name}`], { allowFail: true }).ok);
  return branchNames.get(name);
};

// The branches besides hb/* that hb reads (DH-2250, on a plain origin DH-3116): the ledger settings' integration and
// legacyIntegration (main when neither is set) and every task card's integration at ledger commit `commit`, and the
// integration.allow targets of the primary checkout's manifest. Names stay literal; a name git rejects is left out.
export function routeBranches(repo, route, commit) {
  const names = [];
  let settings = {};
  if (commit) {
    const shown = git(repo, ['cat-file', 'blob', `${commit}:hb.json`], { allowFail: true, raw: true });
    try { if (shown.ok) settings = JSON.parse(shown.out) ?? {}; } catch {}
    // shortcut: a body line starting with "integration:" also counts; it costs at most one more fetch, upgrade if one shows.
    const cards = git(repo, ['grep', '-h', '-e', '^integration:', commit, '--', 'tasks/*.md'], { allowFail: true, raw: true });
    for (const line of new Set(cards.out.split('\n'))) {
      try { names.push(parseYaml(line.replace(/\r$/, '')).integration); } catch {}
    }
  }
  names.push(settings.integration, settings.legacyIntegration);
  if (typeof settings.integration !== 'string' && typeof settings.legacyIntegration !== 'string') names.push('main');
  let allow = [];
  try { allow = JSON.parse(fs.readFileSync(manifestPath(route.primary), 'utf8')).integration?.allow; } catch {}
  for (const e of Array.isArray(allow) ? allow : []) {
    if (typeof e?.target === 'string') names.push(e.target.startsWith('refs/heads/') ? e.target.slice(11) : e.target);
  }
  return [...new Set(names)].filter((n) => typeof n === 'string' && n && !n.startsWith('hb/') && validBranch(repo, n));
}

// Fetches a private route's hb/* branches and the branches `names` into `dest`/, forced and pruned; `leaveOut` is neither
// fetched nor removed. A failed fetch asks the remote for its branches once and fetches again only the named ones it has.
// Then every ref under `dest`/ outside hb/* and the names fetched goes, which --prune leaves: it drops only refs a
// refspec matches (DH-2250). Returns { ok, err, names } with the names fetched.
export function fetchRouteBranches(repo, route, dest, names, { leaveOut } = {}) {
  const fetch = (list) => netRetry(() => lockRetry(() => runFetch(repo, route, ['fetch', '-q', '--prune', '--refmap='], [
    `+refs/heads/hb/*:${dest}/hb/*`, ...(leaveOut ? [`^refs/heads/${leaveOut}`] : []), ...list.map((n) => `+refs/heads/${n}:${dest}/${n}`),
  ])), starter.sleep);
  let kept = [...new Set(names)];
  let res = fetch(kept);
  // A remote that did not answer is not asked once more.
  if (!res.ok && kept.length && !noAnswer(res.err)) {
    // Raw: a branch name may end in a character trim() drops, such as a non-breaking space.
    const heads = runFetch(repo, route, ['ls-remote', '--heads'], [], { raw: true });
    if (heads.ok) {
      const has = new Set(heads.out.split('\n').map((line) => line.slice(line.indexOf('\t') + 1)).filter((ref) => ref.startsWith('refs/heads/')).map((ref) => ref.slice(11)));
      kept = kept.filter((n) => has.has(n));
      res = fetch(kept);
    }
  }
  if (!res.ok) return { ...res, names: kept };
  const keep = new Set([...kept, leaveOut]);
  const batch = git(repo, ['for-each-ref', '--format=%(refname)', `${dest}/`], { raw: true }).out.split('\n').filter(Boolean)
    .filter((ref) => { const name = ref.slice(dest.length + 1); return !name.startsWith('hb/') && !keep.has(name); })
    .map((ref) => `delete ${ref}\n`);
  staleRefs(repo);
  if (!batch.length) return { ...res, names: kept };
  const upd = lockRetry(() => git(repo, ['update-ref', '--stdin'], { input: batch.join(''), allowFail: true }));
  staleRefs(repo);
  return upd.ok ? { ...res, names: kept } : { ...upd, err: `git update-ref --stdin: ${upd.err}`, names: kept };
}

// Fetches a plain origin's hb/* branches and the integration branches the backlog names into hb's private copy, and no
// tag (DH-3116). The names come from the ledger here; one more fetch brings those the ledger that arrived names for the
// first time. A name origin lacks is left out and remembered. Returns { ok, err, names } with the names fetched.
// Each copy has one flat name, so `release` of an older ledger never stands in the way of `release/1`, and lies beside
// `ns`/, not in it: an older release in this repository takes everything in there for a branch hb/*.
const copies = (ns) => `${ns}-into/`;
const branchCopy = (ns, name) => copies(ns) + encodeURIComponent(name);
function fetchOrigin(repo, route, ns, before) {
  const gone = goneBranches(commonDir(repo));
  const names = [];
  const fetch = (own, list) => netRetry(() => lockRetry(() => runFetch(repo, route, ['fetch', '-q', '--prune', '--no-tags', '--no-recurse-submodules', '--refmap='],
    [...own, ...list.map((n) => `+refs/heads/${n}:${branchCopy(ns, n)}`)])), starter.sleep);
  const bring = (own, asked) => {
    let list = asked.filter((n) => !gone.has(n));
    if (!own.length && !list.length) return { ok: true };
    let res = fetch(own, list);
    if (!res.ok && list.length && /couldn't find remote ref/i.test(res.err)) {
      const heads = runFetch(repo, route, ['ls-remote', '--heads'], list.map((n) => `refs/heads/${n}`), { raw: true });
      if (!heads.ok) return heads;
      const has = new Set(heads.out.split('\n').map((line) => line.slice(line.indexOf('\t') + 1)));
      for (const n of list) if (!has.has(`refs/heads/${n}`)) gone.set(n, Date.now());
      recordGone(commonDir(repo), gone);
      list = list.filter((n) => !gone.has(n));
      res = own.length || list.length ? fetch(own, list) : { ok: true };
    }
    names.push(...list);
    return res;
  };
  const known = before ? routeBranches(repo, route, before) : [];
  let res = bring([`+refs/heads/hb/*:${ns}/hb/*`], known);
  const fetched = res.ok && git(repo, ['rev-parse', '-q', '--verify', `${ns}/${BRANCH}^{commit}`], { allowFail: true }).out;
  if (fetched && fetched !== before) res = bring([], routeBranches(repo, route, fetched).filter((n) => !known.includes(n)));
  return { ...res, names };
}

export function fetchLedger(repo, route = originRoute) {
  // Every route also tracks the integration branches hb reads, so a gate never answers from an old, public or local
  // tip; no other branch of that remote is copied (DH-2250, DH-3116). A glob refspec with no matches succeeds, --prune
  // drops stale refs and a named branch the remote lacks is dropped on retry, so any failure is a real one.
  staleRefs(repo);
  const held = refs(repo, route);
  const before = tip(repo, route);
  const ns = fetchedPrefix(route);
  // DH-1864: a forced fetch straight into the tracking refs can move the ledger ref back over a write another process
  // made after origin answered. The fetch fills a private copy (--refmap= keeps git's configured refspec out of it).
  let res;
  if (route.key) {
    const names = routeBranches(repo, route, before);
    res = fetchRouteBranches(repo, route, ns, names);
    // Branches the fetched ledger names for the first time, fetched with the whole set so the first fetch's copies stay.
    const fetched = res.ok && git(repo, ['rev-parse', '-q', '--verify', `${ns}/${BRANCH}^{commit}`], { allowFail: true }).out;
    const more = fetched && fetched !== before ? routeBranches(repo, route, fetched).filter((n) => !names.includes(n)) : [];
    if (more.length) res = fetchRouteBranches(repo, route, ns, [...res.names, ...more]);
  } else {
    res = fetchOrigin(repo, route, ns, before);
  }
  // A private route's message leaves out the text it is given, so the ending follows it.
  if (!res.ok) throw Object.assign(new Error(fetchFailure(BRANCH, res.err || res.ended, route) + (route.key && res.ended ? `; ${res.ended}` : '')), { signIn: signInWanted(res.err) });
  const tracked = route.ref(route.key ? '' : 'hb/');
  const copy = new Map();
  const landed = new Map(route.key ? [] : res.names.map((n) => [branchCopy(ns, n), n]));
  const batch = [];
  const moves = [];
  // Raw: a ref name may end in a character trim() drops, such as a non-breaking space.
  for (const line of git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', `${ns}/`, ...(route.key ? [] : [copies(ns)])], { raw: true }).out.split('\n').filter(Boolean)) {
    const [sha, ref] = line.split(' ');
    if (landed.has(ref)) moves.push([route.ref(landed.get(ref)), sha]);
    else if (ref.startsWith(copies(ns))) batch.push(`delete ${ref}\n`);
    else copy.set(route.ref(ref.slice(ns.length + 1)), sha);
  }
  // Every other branch is forced and pruned, as the fetch did before.
  staleRefs(repo);
  const ledgerRef = route.ref(BRANCH);
  for (const [ref, sha] of copy) if (ref !== ledgerRef && refs(repo, route).get(ref) !== sha) batch.push(`update ${ref} ${sha}\n`);
  for (const ref of refs(repo, route).keys()) if (ref.startsWith(tracked) && ref !== ledgerRef && !copy.has(ref)) batch.push(`delete ${ref}\n`);
  if (batch.length) {
    const upd = lockRetry(() => git(repo, ['update-ref', '--stdin'], { input: batch.join(''), allowFail: true }));
    if (!upd.ok) throw new Error(`git update-ref --stdin: ${upd.err}`);
  }
  // The integration branches first, so nobody reads a ledger that says a task landed beside a branch without it.
  for (const [ref, sha] of moves) {
    const err = moveRef(repo, route, ref, held.get(ref) ?? null, sha);
    if (err === null) continue;
    if (isLockRace(err)) throw new Error(`git update-ref ${ref}: ${err}`);
    // Such as a leftover origin/release beside a new release/1: it must not end every backlog read.
    refNotice(`note: ${ref} stays as it was: ${err.split('\n')[0]}`);
  }
  const err = moveRef(repo, route, ledgerRef, before, copy.get(ledgerRef) ?? null);
  if (err !== null) throw new Error(`git update-ref ${ledgerRef}: ${err}`);
  staleRefs(repo);
  recordFetch(commonDir(repo), route.key);
  const after = tip(repo, route);
  // A ledger rewritten on origin is still taken; record it so verify reports it.
  if (before && after && before !== after && !git(repo, ['merge-base', '--is-ancestor', before, after], { allowFail: true }).ok) {
    const file = ledgerPath(repo, 'ledger-rewrites', route);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${before} replaced by ${after}\n`);
  }
  return after;
}

// Moves the tracking ref `ref` to origin's answer `fetched` (null: origin has no such branch) by compare-and-swap from
// `before`. A ref another process moved meanwhile is kept when `fetched` is its ancestor, and swapped from its new value
// otherwise, so a fetch never moves a write back that origin had not yet shown it (DH-1864). Returns null, or git's error.
function moveRef(repo, route, ref, before, fetched) {
  const zero = '0'.repeat((fetched ?? before ?? '').length || 40);
  let from = before;
  let res;
  for (let i = 0; i < LOCK_ATTEMPTS; i++) {
    if (i) starter.sleep(100 + Math.random() * 400);
    staleRefs(repo);
    const now = refs(repo, route).get(ref) ?? null;
    if (now === fetched) return null;
    if (now !== from) {
      if (fetched && now && git(repo, ['merge-base', '--is-ancestor', fetched, now], { allowFail: true }).ok) return null;
      from = now;
    }
    res = git(repo, fetched ? ['update-ref', ref, fetched, from ?? zero] : ['update-ref', '-d', ref, from], { allowFail: true });
    if (res.ok) return null;
    if (!isLockRace(res.err)) break;
  }
  return res.err;
}

// The refs under refs/heads and refs/remotes/origin, read from the loose and packed ref files without starting git.
// null when git must list them: another ref storage (reftable), or a ref file this reader does not understand.
const LISTED = ['refs/heads', 'refs/remotes/origin'];
function refFiles(common, prefixes) {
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
        else if (text.startsWith('ref: ') && prefixes.some((p) => text.startsWith(`ref: ${p}/`))) links.set(child, text.slice(5));
        else throw new Error(`unknown ref file ${child}`);
      }
    };
    // Loose refs first, then packed-refs only for refs not seen, as git reads them: a pack-refs between the two reads
    // moves a ref from its loose file into packed-refs, so this order still sees it.
    for (const p of prefixes) if (fs.existsSync(path.join(common, p))) walk(p);
    let packed = '';
    try { packed = fs.readFileSync(path.join(common, 'packed-refs'), 'utf8'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    for (const line of packed.split('\n')) {
      const m = line.match(/^([0-9a-f]{40}|[0-9a-f]{64}) (refs\/[^\x00-\x20\x7f]+)\r?$/);
      if (m && prefixes.some((p) => m[2].startsWith(`${p}/`)) && !map.has(m[2]) && !links.has(m[2])) map.set(m[2], m[1]);
    }
    for (const [ref, target] of links) { if (!map.has(target)) return null; map.set(ref, map.get(target)); }
    return map;
  } catch { return null; }
}

// One ref listing per command, listed again after anything that moves refs: a fetch or a push.
const listings = new Map();
export function refs(repo, route = originRoute) {
  const key = `${repo}\0${route.key ?? ''}`;
  if (!listings.has(key)) {
    const prefixes = route.prefix ? [...LISTED, route.prefix] : LISTED;
    let map = refFiles(commonDir(repo), prefixes);
    if (!map) {
      map = new Map();
      for (const line of git(repo, ['for-each-ref', '--format=%(objectname) %(refname)', ...prefixes], { allowFail: true, raw: true }).out.split('\n')) {
        const [sha, ref] = line.split(' ');
        if (ref) map.set(ref, sha);
      }
    }
    listings.set(key, map);
  }
  return listings.get(key);
}
export const staleRefs = (repo) => { for (const key of listings.keys()) if (key.startsWith(`${repo}\0`)) listings.delete(key); };
export const clearRefs = () => { listings.clear(); gitPaths.clear(); };
export const tip = (repo, route = originRoute) => refs(repo, route).get(route.ref(BRANCH)) ?? null;

// The files this script keeps in the git directory, resolved by one rev-parse per command (cleared with the listings).
const GIT_PATHS = ['info/exclude', 'hb/ledger-rewrites', 'hb/ledger-tip'];
export const ledgerPath = (repo, file, route) => route.key ? path.join(commonDir(repo), 'hb', 'workflow', route.key, file) : gitPath(repo, `hb/${file}`);
const gitPaths = new Map();
export function gitPath(repo, name) {
  if (!gitPaths.has(repo)) {
    const lines = git(repo, ['rev-parse', ...GIT_PATHS.flatMap((p) => ['--git-path', p])]).out.split('\n');
    gitPaths.set(repo, new Map(GIT_PATHS.map((p, i) => [p, path.resolve(repo, lines[i].trim())])));
  }
  return gitPaths.get(repo).get(name);
}

// The commit a checkout of this repository is at, read from its .git file, its HEAD and the ref listing.
// git answers when the files say anything else, or name a ref the listing does not hold.
export function checkoutHead(repo, dir) {
  try {
    const gitdir = path.resolve(dir, fs.readFileSync(path.join(dir, '.git'), 'utf8').match(/^gitdir:\s*(.+?)\s*$/m)[1]);
    const head = fs.readFileSync(path.join(gitdir, 'HEAD'), 'utf8').trim();
    if (/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) return head;
    const sha = head.startsWith('ref: ') && refs(repo).get(head.slice(5));
    if (sha) return sha;
  } catch {}
  return git(dir, ['rev-parse', 'HEAD']).out;
}

// Every file of the ledger at one commit as [path, blob, content] in ls-tree order, and the receipt order as
// [path, index, commit] in addedOrder order. A cached snapshot whose texts are all stored starts no git process; a text the
// blob store lacks is read with cat-file (DH-2307). A miss whose ancestor has a stored snapshot builds from it and the commits
// between (DH-994); any other miss reads the whole tree, only blobs the cache lacks.
export function readLedger(repo, commit, cache) {
  if (!commit) return { commit, files: [], order: [] };
  const fill = (blobs) => { const texts = new Map(); catBlobs(repo, blobs, undefined, texts); return texts; };
  const hit = cache?.snapshot(commit, fill);
  if (hit) return hit;
  const snap = (cache && fromAncestor(repo, commit, cache, fill)) || readWhole(repo, commit, cache);
  cache?.putSnapshot(snap);
  return snap;
}

// Blobs per cat-file --batch, so one answer stays well below the 256 MB buffer however large the ledger grows (DH-2139).
const BLOB_CHUNK = 500;

// The text of each blob in `blobs` into `known`, by one cat-file --batch per BLOB_CHUNK blobs; returns what `settings` (a
// blob id or undefined) holds as hb.json, a diagnostic placeholder when it is not valid UTF-8 or cannot be read.
function catBlobs(repo, blobs, settings, known) {
  let settingsText;
  for (let i = 0; i < blobs.length; i += BLOB_CHUNK) settingsText = catChunk(repo, blobs.slice(i, i + BLOB_CHUNK), settings, known) ?? settingsText;
  return settingsText;
}

function catChunk(repo, blobs, settings, known) {
  let settingsText;
  const buf = spawnGit(['cat-file', '--batch'], { cwd: repo, input: `${blobs.join('\n')}\n`, maxBuffer: 1 << 28, env: callEnv, windowsHide: true }).stdout;
  let pos = 0;
  for (const blob of blobs) {
    const nl = buf.indexOf(10, pos);
    const size = Number(buf.subarray(pos, nl).toString().split(' ')[2]);
    if (!Number.isSafeInteger(size) || size < 0 || nl < 0 || nl + 1 + size >= buf.length) {
      known.set(blob, '');
      if (blob === settings) settingsText = '\0hb.json: unreadable blob';
      pos = nl < 0 ? buf.length : nl + 1;
      continue;
    }
    const bytes = buf.subarray(nl + 1, nl + 1 + size);
    const text = bytes.toString('utf8');
    known.set(blob, text);
    if (blob === settings) settingsText = Buffer.from(text, 'utf8').equals(bytes) ? text : '\0hb.json: invalid UTF-8';
    pos = nl + 1 + size + 1;
  }
  return settingsText;
}

// The reference: the whole tree and the whole receipt history of one commit.
function readWhole(repo, commit, cache) {
  // -t includes even an empty hb.json tree; -z keeps non-ASCII names unquoted.
  const entries = git(repo, ['ls-tree', '-r', '-t', '-z', commit]).out.split('\0').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t');
    const [mode, type, blob] = line.slice(0, tab).split(' ');
    return [line.slice(tab + 1), blob, type, mode];
  }).filter(([p, , type]) => type !== 'tree' || p === 'hb.json');
  const known = cache?.blobs(commit, new Set(entries.filter(([, , type]) => type !== 'tree').map(([, blob]) => blob))) ?? new Map();
  // Diagnostic placeholders in a settings snapshot are not the underlying bytes of a shared blob.
  for (const [blob, text] of known) if (text.startsWith('\0hb.json:')) known.delete(blob);
  const settings = entries.find(([p, , type, mode]) => p === 'hb.json' && type === 'blob' && ['100644', '100755'].includes(mode))?.[1];
  // A cached blob may have been decoded for a different path, so always validate settings bytes on a cache miss.
  const wanted = [...new Set(entries.filter(([, , type]) => type !== 'tree').map(([, blob]) => blob).filter((b) => !known.has(b) || b === settings))];
  const settingsText = catBlobs(repo, wanted, settings, known);
  const order = [...addedOrder(repo, commit)].map(([p, o]) => [p, o.index, o.commit]);
  return { commit, files: entries.map(([p, blob]) => [p, blob, p === 'hb.json' ? (blob === settings ? settingsText : '\0hb.json: must be a file') : known.get(blob)]), order };
}

// Whether `old` lies on the first-parent chain of `commit`, which receipt order follows: the first-parent walk from `commit`
// down to `old` ends at a commit whose first parent is `old`. A commit git does not know, or not an ancestor, is no.
function onFirstParentChain(repo, old, commit) {
  const res = git(repo, ['rev-list', '--first-parent', '--parents', `${old}..${commit}`], { allowFail: true });
  return res.ok && res.out.split('\n').pop().split(' ')[1] === old;
}

const ORDINARY = '(?:000000|100644|100755)';
const FILE_CHANGE = new RegExp(`^:${ORDINARY} ${ORDINARY} (?:[0-9a-f]{40}|[0-9a-f]{64}) ([0-9a-f]{40}|[0-9a-f]{64}) ([ADM])$`);
const FOLDER_CHANGE = /^:(?:000000|040000) (?:000000|040000) /;
const byPath = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

// DH-994: the snapshot of `commit` from the newest stored snapshot of an ancestor, or null for the whole read: no such
// snapshot, a change to hb.json or to anything but an ordinary file, or an ancestor whose hb.json is not a file (whose
// place in ls-tree order differs). The result is what readWhole gives: files in path byte order with the changed blobs
// read, the receipts added since in first-parent order after the stored ones. Only the ancestor's id is judged before
// its file is parsed.
function fromAncestor(repo, commit, cache, fill) {
  const old = cache.nearest(commit, (id) => onFirstParentChain(repo, id, commit), fill);
  if (!old || old.files.some(([p, , c]) => p === 'hb.json' && c.startsWith('\0hb.json: must be a file'))) return null;
  // -t also lists the folders that changed, so a folder named hb.json shows.
  const gone = new Set();
  const put = new Map();
  const records = git(repo, ['diff-tree', '-r', '-t', '--no-renames', '-z', old.commit, commit]).out.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < records.length; i += 2) {
    const [header, p] = [records[i], records[i + 1]];
    if (p === 'hb.json' || p.startsWith('hb.json/')) return null;
    if (FOLDER_CHANGE.test(header)) continue;
    const m = FILE_CHANGE.exec(header);
    if (!m) return null;
    if (m[2] === 'D') gone.add(p); else put.set(p, m[1]);
  }
  const texts = new Map();
  catBlobs(repo, [...new Set(put.values())], undefined, texts);
  const files = old.files.filter(([p]) => !gone.has(p) && !put.has(p));
  for (const [p, blob] of put) {
    let lo = 0, hi = files.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (byPath(files[mid][0], p) < 0) lo = mid + 1; else hi = mid; }
    files.splice(lo, 0, [p, blob, texts.get(blob)]);
  }
  const adds = addedIn(repo, `${old.commit}..${commit}`);
  let order = old.order;
  if (adds.length) {
    // The next index is one more than the largest stored one, as pushedSnapshot has it; a path added again keeps its place.
    const placed = new Map(order.map((o) => [o[0], o]));
    let next = order.reduce((m, o) => Math.max(m, o[1]), -1) + 1;
    for (const [p, c] of adds) placed.set(p, [p, next++, c]);
    order = [...placed.values()];
  }
  return { commit, files, order };
}

// A point reader answers "what did the ledger hold at this commit?" for one task: the parsed task file and the text of
// config.yml, read straight from the commit's objects, so no snapshot of that commit is built (DH-811). `requests` are
// { commit, id, file }; the result lists, in the same order, { config, task, broken } (null where the commit has no such
// file; `broken` when the task is not there but a file that could have held it does not parse) or null for a request
// git cannot read when `lenient`, else that request throws, naming the commit. A commit is probed as <commit>^{commit},
// because cat-file prints "missing" alike for an absent path and an absent commit, and an absent path is confirmed
// against the commit's tree before it counts as absent, because it prints "missing" for an unreadable blob too. Any git
// process that exits non-zero, is killed, prints to stderr or answers fewer or more objects than asked throws, so a
// partial batch gives no answer at all. A task whose file is gone or holds another id at that commit is looked for in
// that commit's tasks/ folder only. One process names the objects of all requests; old commits share most of their texts,
// so each different one is then read once, BLOB_CHUNK a process, and parsed once: requests share a task, which nobody changes.
const HEADER = /^([0-9a-f]+) (\w+) (\d+)$/;
const chunksOf = (list, size) => Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));
// Paths per ls-tree, which takes them as arguments: Windows limits the length of a command line.
const PATH_CHUNK = 200;
export function pointReader(repo) {
  const run = (args, input) => {
    const res = spawnGit(args, { cwd: repo, input, maxBuffer: 1 << 28, env: callEnv, windowsHide: true });
    const err = (res.stderr ?? '').toString().trim();
    if (res.status !== 0 || res.signal || err) throw new Error(`git ${args.join(' ')}: ${withSignal(res, err) || silentEnd(res)}`);
    return res.stdout;
  };
  // The objects `names` mean, as { oid, type }, null for a missing one.
  const resolve = (names) => {
    const lines = run(['cat-file', '--batch-check'], names.map((n) => `${n}\n`).join('')).toString('utf8').split('\n');
    if (lines.pop() !== '' || lines.length !== names.length) throw new Error(`git cat-file --batch-check did not give one complete answer for each of the ${names.length} objects asked for`);
    return lines.map((line, i) => {
      if (line === `${names[i]} missing`) return null;
      const m = HEADER.exec(line);
      if (!m) throw new Error(`git cat-file --batch-check gave ${JSON.stringify(line)} for ${names[i]}`);
      return { oid: m[1], type: m[2] };
    });
  };
  // One cat-file --batch over `names`: each blob's text, false for another kind of object, null for a missing one.
  const batch = (names) => {
    const buf = run(['cat-file', '--batch'], names.map((n) => `${n}\n`).join(''));
    let pos = 0;
    const out = names.map((name) => {
      const nl = buf.indexOf(10, pos);
      const line = nl < 0 ? '' : buf.subarray(pos, nl).toString();
      if (line === `${name} missing`) { pos = nl + 1; return null; }
      const m = HEADER.exec(line);
      const end = m ? nl + 1 + Number(m[3]) : -1;
      if (!m || buf[end] !== 10) throw new Error(`git cat-file --batch gave ${line ? JSON.stringify(line) : 'no complete answer'} for ${name}`);
      pos = end + 1;
      return m[2] === 'blob' ? buf.subarray(nl + 1, end).toString('utf8') : false;
    });
    if (pos !== buf.length) throw new Error(`git cat-file --batch answered more than the ${names.length} objects asked for`);
    return out;
  };
  // The files of one commit that a path names, by ls-tree: what cat-file calls missing but the tree lists is unreadable.
  const listed = (commit, paths) => chunksOf(paths, PATH_CHUNK).flatMap((some) => run(['ls-tree', '-z', commit, '--', ...some], undefined).toString('utf8').split('\0').filter(Boolean).map((l) => l.slice(l.indexOf('\t') + 1)));
  // Task files of one commit's tasks/ folder, by id, for the ids asked about; `broken` when a file does not parse.
  const scan = (commit, ids) => {
    const entries = run(['ls-tree', '-z', commit, 'tasks/'], undefined).toString('utf8').split('\0').filter(Boolean)
      .map((line) => ({ type: line.split(' ')[1], oid: line.split(' ')[2].split('\t')[0], file: line.slice(line.indexOf('\t') + 1) }))
      .filter((e) => e.type === 'blob' && /^tasks\/[^/]+\.md$/.test(e.file));
    const found = new Map();
    let broken = false;
    batch(entries.map((e) => e.oid)).forEach((text, i) => {
      if (text === null) throw new Error(`cannot read ${entries[i].file} at ledger commit ${commit}`);
      try { const t = parseTask(text); if (ids.has(t.meta.id) && !found.has(t.meta.id)) found.set(t.meta.id, t); } catch { broken = true; }
    });
    return { found, broken };
  };
  return {
    read(requests, { lenient = false } = {}) {
      if (!requests.length) return [];
      // Three objects per request: the commit itself, its config.yml, its task file.
      const objects = resolve(requests.flatMap((q) => [`${q.commit}^{commit}`, `${q.commit}:config.yml`, q.file ? `${q.commit}:${q.file}` : `${q.commit}:`]));
      const results = requests.map((q, k) => {
        if (objects[3 * k] !== null) return { config: null, task: null, broken: false };
        if (lenient) return null;
        throw new Error(`cannot read ledger commit ${q.commit}`);
      });
      // Absent paths, confirmed against each commit's tree.
      const absent = new Map();
      requests.forEach((q, k) => {
        if (!results[k]) return;
        const paths = [objects[3 * k + 1] === null && 'config.yml', q.file && objects[3 * k + 2] === null && q.file].filter(Boolean);
        if (paths.length) absent.set(q.commit, [...(absent.get(q.commit) ?? []), { k, paths }]);
      });
      for (const [commit, asked] of absent) {
        const present = listed(commit, [...new Set(asked.flatMap(({ paths }) => paths))]);
        for (const { k, paths } of asked) {
          if (!paths.some((p) => present.includes(p))) continue;
          if (!lenient) throw new Error(`cannot read ${present.join(', ')} at ledger commit ${commit}`);
          results[k] = null;
        }
      }
      const blob = (k, n) => (objects[3 * k + n]?.type === 'blob' ? objects[3 * k + n].oid : null);
      const wanted = [...new Set(requests.flatMap((_, k) => (results[k] ? [blob(k, 1), blob(k, 2)] : [])).filter(Boolean))];
      const texts = new Map();
      for (const oids of chunksOf(wanted, BLOB_CHUNK)) {
        batch(oids).forEach((text, j) => {
          if (typeof text !== 'string') throw new Error(`cannot read object ${oids[j]} of the ledger`);
          texts.set(oids[j], text);
        });
      }
      const parsed = new Map();
      const parse = (oid) => {
        if (!parsed.has(oid)) {
          let entry = { task: null, broken: true };
          try { entry = { task: parseTask(texts.get(oid)), broken: false }; } catch { /* broken */ }
          parsed.set(oid, entry);
        }
        return parsed.get(oid);
      };
      const lost = new Map();
      requests.forEach((q, k) => {
        if (!results[k]) return;
        results[k].config = texts.get(blob(k, 1)) ?? null;
        const { task, broken } = blob(k, 2) ? parse(blob(k, 2)) : { task: null, broken: false };
        results[k].broken = broken;
        if (task?.meta.id === q.id) results[k].task = task;
        else lost.set(q.commit, [...(lost.get(q.commit) ?? []), k]);
      });
      for (const [commit, ks] of lost) {
        const { found, broken } = scan(commit, new Set(ks.map((k) => requests[k].id)));
        for (const k of ks) {
          results[k].task = found.get(requests[k].id) ?? null;
          results[k].broken = !results[k].task && (results[k].broken || broken);
        }
      }
      return results;
    },
  };
}

export const readTree = (repo, commit) => new Map(readLedger(repo, commit).files.map(([p, , c]) => [p, c]));

// The receipt files the first-parent commits of `revs` (a commit or a range) added, oldest first, as [path, commit].
function addedIn(repo, revs) {
  const out = git(repo, ['log', '--reverse', '--first-parent', '--diff-filter=A', '--name-only', '--format=%x00%H', revs, '--', 'receipts']).out;
  const added = [];
  let current = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('\0')) current = line.slice(1);
    else if (line.trim()) added.push([line.trim(), current]);
  }
  return added;
}

// Order of receipt files by the ledger commit that added them.
export function addedOrder(repo, commit) {
  if (!commit) return new Map();
  const order = new Map();
  const added = addedIn(repo, commit);
  // The one commit a recorded store began with (task.mjs, wrap) holds every older receipt; their names start with their time.
  if (callEnv.HB_RECORDED === '1') {
    const first = added[0]?.[1], old = added.filter(([, c]) => c === first);
    const name = ([p]) => path.posix.basename(p);
    added.splice(0, old.length, ...old.sort((a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0)));
  }
  added.forEach(([p, c], index) => order.set(p, { index, commit: c }));
  return order;
}

// Whether git printed a rejection of the ledger ref, in whatever words (a non-fast-forward, a lost ref lock, a
// hook): the caller retries only when the ledger has also moved since the push was built, so a refusal that left
// the ledger as it was is reported as it is. A lost connection holds no rejection line; pushFault answers it.
const rejectedLedger = (output) => output.split('\n').some((line) => line.includes(`:refs/heads/${BRANCH}\t`) && /\[(remote )?rejected\] /.test(line));

// Whether a failed push met a server fault (GitHub's `Internal Server Error`, an HTTP 5xx as git prints it, DH-1120) or
// lost its connection (DH-1495) and nothing else: a rejection of the ledger or a refused credential wins, so those are
// reported as today.
const serverError = (output) => /Internal Server Error|\bHTTP 5\d\d\b|returned error: 5\d\d\b/.test(output);
const pushFault = (output) => (serverError(output) || connectionLost(output))
  && !output.split('\n').some((line) => line.includes(`:refs/heads/${BRANCH}\t`) && line.includes('[rejected] '))
  && !/\bHTTP 40[13]\b|returned error: 40[13]\b|Authentication failed|Permission denied|Permission to \S+ denied/.test(output);

// An atomic claim can also lose its explicitly leased task branch; prepare must read it again.
function leasedRefMoved(repo, output, plan, route) {
  const lines = output.split('\n').filter((line) => line.startsWith('!\t'));
  const lock = output.match(/cannot lock ref '(refs\/heads\/[^']+)': is at ([0-9a-f]+) but expected ([0-9a-f]+)/);
  for (const lease of plan.leases ?? []) {
    const [ref, expected] = lease.split(':');
    const stale = lines.some((line) => line.includes(`:${ref}\t[rejected] (stale info)`))
      && lines.some((line) => line.includes(':refs/heads/hb/backlog\t[rejected] (atomic push failed)'))
      && lines.every((line) => /\[rejected\] \((stale info|atomic push failed)\)$/.test(line));
    const locked = lock && lock[1] === ref && lock[3] === expected && (output.match(/cannot lock ref /g) ?? []).length === 1
      && lines.some((line) => line.includes(`:${ref}\t[remote rejected] (atomic transaction failed)`))
      && lines.some((line) => line.includes(':refs/heads/hb/backlog\t[remote rejected] (atomic transaction failed)'))
      && lines.every((line) => line.endsWith('[remote rejected] (atomic transaction failed)'));
    if (!stale && !locked) continue;
    const remote = route.run(git, repo, ['ls-remote', '--refs'], [ref]);
    const actual = remote.out.split('\t')[0];
    if (remote.ok && actual !== expected && (!locked || actual === lock[2])) return true;
  }
  return false;
}

// One git fast-import stores the blobs, the tree on top of base and the commit, and prints their ids; it writes no ref.
// The commit equals the one read-tree, hash-object, update-index, write-tree and commit-tree built with the hb identity.
export function buildCommit(repo, base, changes, message) {
  // fast-import would need these paths quoted; the ledger never writes them.
  for (const p of changes.keys()) if (p.startsWith('"') || /[\n\0]/.test(p)) throw new Error(`cannot store ledger path ${JSON.stringify(p)}`);
  const seconds = Math.floor(Date.now() / 1000);
  const offset = -new Date(seconds * 1000).getTimezoneOffset();
  const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
  const who = `hb task <hb@localhost> ${seconds} ${offset < 0 ? '-' : '+'}${hhmm(Math.abs(offset))}`;
  const ref = `refs/hb/import-${process.pid}`;
  const parts = [];
  const text = (t) => parts.push(Buffer.from(t, 'utf8'));
  const data = (content) => { const b = Buffer.from(content, 'utf8'); text(`data ${b.length}\n`); parts.push(b); text('\n'); };
  const stored = [...changes.keys()].filter((p) => changes.get(p) !== null);
  stored.forEach((p, n) => { text(`blob\nmark :${n + 1}\n`); data(changes.get(p)); });
  const mark = stored.length + 1;
  text(`commit ${ref}\nmark :${mark}\nauthor ${who}\ncommitter ${who}\n`);
  data(message);
  if (base) text(`from ${base}\n`);
  for (const [p, c] of changes) text(c === null ? `D ${p}\n` : `M 100644 :${stored.indexOf(p) + 1} ${p}\n`);
  for (let k = 1; k <= mark; k++) text(`get-mark :${k}\n`);
  // A reset to the null id leaves no ref behind.
  text(`reset ${ref}\nfrom ${'0'.repeat(base?.length ?? 40)}\n\ndone\n`);
  const ids = git(repo, ['fast-import', '--quiet', '--done'], { input: Buffer.concat(parts) }).out.split('\n').map((l) => l.trim());
  if (ids.length !== mark || !ids.every((id) => /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(id))) throw new Error(`git fast-import printed ${JSON.stringify(ids)}`);
  return { commit: ids[mark - 1], blobs: new Map(stored.map((p, n) => [p, ids[n]])) };
}

// A change between two ledger commits is the own record of a task when it touches its file under tasks/, its
// receipts/<id>/ folder or a ledger-wide record; any other change (other tasks' records, versions/ snapshots, other
// files) is unrelated to it (DH-1699).
const LEDGER_WIDE = /^(?:receipts\/_global\/|config\.yml$|hb\.json$)/;
export const ownRecord = (file, ids) => LEDGER_WIDE.test(file)
  || ids.some((id) => { const f = file.toLowerCase(), k = id.toLowerCase(); return f.startsWith(`tasks/${k} - `) || f.startsWith(`receipts/${k}/`); });
// The task ids whose records a write's changed paths touch.
export const taskIdsOf = (paths) => [...new Set([...paths].map((p) => (p.match(/^receipts\/([^/]+)\//)?.[1] ?? p.match(/^tasks\/(.+?) - /)?.[1])?.toLowerCase()))]
  .filter((id) => id && id !== '_global');
// Whether the ledger moved an own record of `ids` from `from` to `to`, and its newest commit as `<id> "<subject>"`. A `to`
// that does not descend from `from` (a rewritten ledger) counts as own.
export function ledgerMoves(repo, from, to, ids) {
  const last = `${to.slice(0, 12)} "${git(repo, ['log', '-1', '--format=%s', to]).out}"`;
  if (from === to) return { own: false, last };
  if (!from || !git(repo, ['merge-base', '--is-ancestor', from, to], { allowFail: true }).ok) return { own: true, last };
  const own = git(repo, ['diff', '--name-only', '-z', '--no-renames', from, to]).out.split('\0').some((f) => f && ownRecord(f, ids));
  return { own, last };
}

// shortcut: HB_TEST_LEDGER_WAIT_MS caps the waits after a race and the limit of a turn for tests.
const waitCap = (ms) => { const test = callEnv.HB_TEST_LEDGER_WAIT_MS; return /^\d+$/.test(test ?? '') ? Math.min(Number(test), ms) : ms; };

// The wait after the nth race (from 0) lost only to unrelated writes, or before a landing's nth validation round again:
// 100 ms doubling to 2 s, each spread between half and all of it so racing writers part.
export function raceWait(n) {
  const ms = Math.min(waitCap(2000), 100 * 2 ** n);
  return ms / 2 + Math.random() * (ms / 2);
}
export const UNRELATED_ATTEMPTS = 20;

// The writers of one repository and route on this computer take turns, linked worktrees included, so a quick write does
// not land during a slow one's preparation and make it start again (DH-2800). A turn only saves that work: the push
// still decides. TURN_MS is both the longest wait and the age at which a turn is put aside.
const TURN_MS = 120_000;
const TURN_NOTICE_MS = 5000;
const TURN_POLL_MS = 100;

// Whether the turn in `text` no longer counts: its process has ended (by number alone where the system gives no start
// time, as on Windows), it is older than `limit`, or it is damaged, since a turn is always written whole.
function turnOver(text, limit) {
  try {
    const { pid, start, at } = JSON.parse(text);
    if (!(Math.abs(Date.now() - Date.parse(at)) < limit) || identityGone({ pid, start })) return true;
    process.kill(pid, 0);
    return false;
  } catch (e) { return e.code !== 'EPERM'; }
}

// Waits for the turn and takes it. Returns { waited, end }, where end() gives the turn back; without a turn, because the
// wait reached its limit or none can be kept here, the write goes on all the same.
// Not withSlotGuard: it removes its file whoever holds it, so a writer put aside for its age would free its successor's.
function takeTurn(repo, route) {
  const turn = { waited: false, end: () => {} };
  const common = commonDir(repo);
  if (!common) return turn;
  const file = path.join(common, 'hb', ...(route.key ? ['workflow', route.key] : []), 'ledger-turn');
  const tmp = `${file}.${process.pid}.tmp`;
  const read = () => { try { return fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };
  const limit = waitCap(TURN_MS);
  const from = performance.now();
  let said = false;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (;;) {
      const held = read();
      if (held === null) {
        const mine = JSON.stringify({ pid: process.pid, start: processStart(process.pid), at: new Date().toISOString() });
        try {
          fs.writeFileSync(tmp, mine);
          fs.linkSync(tmp, file);
          turn.end = () => { try { if (read() === mine) fs.rmSync(file, { force: true }); } catch {} };
          return turn;
        } catch (e) { if (e.code !== 'EEXIST') throw e; } finally { fs.rmSync(tmp, { force: true }); }
      } else if (turnOver(held, limit)) {
        // shortcut: two waiters can both put it aside and then both write, which costs one repeated preparation.
        fs.rmSync(file, { force: true });
        continue;
      }
      const waited = performance.now() - from;
      if (waited >= limit) return turn;
      if (!said && waited >= TURN_NOTICE_MS) {
        said = true;
        refNotice('note: this write waits for another write to the backlog on this computer; nothing is written yet');
      }
      turn.waited = true;
      starter.sleep(TURN_POLL_MS);
    }
  } catch { return turn; }
}

// The claims this computer wrote, one receipt name a line, by which hb ui knows its own work (src/ui-elsewhere.mjs, DH-3081).
// It lies in the common Git folder, so every worktree writes and reads the same one.
export const ownClaimsPath = (repo, route) => path.join(commonDir(repo), 'hb', ...(route.key ? ['workflow', route.key] : []), 'own-claims');
const OWN_CLAIM = /^receipts\/[^/]+\/[^/]+-claim-[^/]+$/;
// Noted before the push: a page may fetch the claim before the push is answered, and a line for a claim that never landed
// does no harm. The note is a help for the page alone, so a claim never fails on it.
function noteOwnClaims(repo, route, changes) {
  const names = [...changes].filter(([name, text]) => text !== null && OWN_CLAIM.test(name)).map(([name]) => `${name}\n`);
  if (!names.length) return;
  try {
    const file = ownClaimsPath(repo, route);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, names.join(''));
  } catch { /* git's log of the backlog is what the page still has */ }
}

// One ledger write, in this computer's turn. The tip the caller fetched is old once the write had to wait.
export function casWrite(repo, prepare, options = {}) {
  const turn = takeTurn(repo, options.route ?? originRoute);
  try { return pushWrite(repo, prepare, turn.waited ? { ...options, fetched: null } : options); } finally { turn.end(); }
}

// Builds a commit on top of the fetched tip without touching any working tree, then pushes it.
// prepare(tip) returns { changes: Map<path, content|null>, message, extraRefs: [refspec], leases: [lease] } or throws.
// A race lost to a change of the write's own records (ownRecord) counts against `attempts`; one lost only to unrelated
// changes counts against `unrelatedAttempts`, with a longer wait. Every attempt prepares the write again on the new tip.
// So does a push that found a ref locked in the remote, after a wait (DH-2776).
function pushWrite(repo, prepare, { attempts = 5, unrelatedAttempts = UNRELATED_ATTEMPTS, trailers = {}, cache, route = originRoute, fetched: first = null } = {}) {
  let lastErr = '';
  // The tip the rejection check fetched, the next attempt's base: a lost race fetches once, not twice (DH-994).
  // `fetched` names a tip the caller has just fetched, the first attempt's base.
  let fetched = first;
  // Pushes sent and server faults answered across the whole write, so a lost race does not reset the retry budget.
  let pushes = 0;
  let faults = 0;
  // Waits for a lock another process holds in the remote, also across the whole write.
  let locks = 0;
  let own = 0, unrelated = 0, last = null, i = 0;
  for (; ; i++) {
    const base = fetched ?? fetchLedger(repo, route);
    fetched = null;
    const plan = prepare(base, i);
    if (!plan) return { commit: base, unchanged: true };
    const body = Object.entries({ ...trailers, ...plan.trailers }).map(([k, v]) => `${k}: ${v}`).join('\n');
    const { commit, blobs } = buildCommit(repo, base, plan.changes, `${plan.message}\n\n${body}\n`);
    const leases = [...(plan.leases ?? []), ...(route.key ? [`refs/heads/${BRANCH}:${base ?? ''}`] : [])];
    const flags = ['--porcelain', ...(plan.extraRefs?.length ? ['--atomic'] : []), ...leases.map((l) => `--force-with-lease=${l}`)];
    const send = () => {
      plan.beforeSend?.();
      pushes++;
      return pushWorkflowRefs(repo, git, flags, [`${commit}:refs/heads/${BRANCH}`, ...(plan.extraRefs ?? [])], { route, env: callEnv });
    };
    noteOwnClaims(repo, route, plan.changes);
    let res = send();
    let landed = false;
    // A push answered with a server fault or a lost connection may still have landed, so the ledger is read before the
    // same push is sent again. A lost connection still refused keeps the message it had before it was retried.
    while (!res.ok && Number.isInteger(res.status) && pushFault(`${res.err}\n${res.out}`)) {
      lastErr = `${res.err}\n${res.out}`;
      const wait = NET_RETRY_MS[faults++];
      if (wait) starter.sleep(wait);
      const now = fetchLedger(repo, route);
      landed = Boolean(now) && (now === commit || git(repo, ['merge-base', '--is-ancestor', commit, now], { allowFail: true }).ok);
      if (landed) break;
      if (!wait) throw new Error(`push failed${serverError(lastErr) ? ` after ${pushes} attempts` : ''}: ${route.detail(lastErr)}`);
      if (now !== base) { fetched = now; break; }
      res = send();
    }
    if (fetched) continue;
    if (res.ok || landed) {
      // With the default fetch refspec the push has already moved the remote-tracking ref. Otherwise it moves only
      // from base: a ref another process has moved since is left alone, so it never goes backwards.
      const moved = () => { staleRefs(repo); return tip(repo, route) !== base; };
      const update = ['update-ref', route.ref(BRANCH), commit, base ?? '0'.repeat(commit.length)];
      const upd = lockRetry(() => (moved() ? { ok: true } : git(repo, update, { allowFail: true })));
      let trackingError;
      if (!upd.ok && !isLockRace(upd.err)) throw new Error(`git ${update.join(' ')}: ${upd.err}`);
      if (!upd.ok && !moved()) { trackingError = upd.err.split('\n')[0]; forgetFetch(commonDir(repo), route.key); }
      staleRefs(repo);
      if (cache) { try { cache.putSnapshot(pushedSnapshot(readLedger(repo, base, cache), plan.changes, blobs, commit)); } catch {} }
      return { commit, attempts: i + 1, result: plan.result, ...(trackingError ? { trackingError } : {}), ...(faults ? { serverFaultPush: pushes } : {}) };
    }
    lastErr = `${res.err}\n${res.out}`;
    if (!Number.isInteger(res.status)) throw new Error(`push failed: ${route.detail(lastErr)}`);
    let raced = rejectedLedger(lastErr) ? fetchLedger(repo, route) : base;
    const held = raced === base && heldLock(lastErr);
    if (held) {
      const wait = NET_RETRY_MS[locks++];
      if (!wait) throw new Error(heldLockRefusal(held, pushes, route));
      starter.sleep(wait);
      raced = fetchLedger(repo, route);
      if (raced === base) { fetched = raced; continue; }
    }
    const ledgerRace = raced !== base;
    if (ledgerRace) fetched = raced;
    if (!ledgerRace && !leasedRefMoved(repo, lastErr, plan, route)) throw new Error(`push failed: ${route.detail(lastErr)}`);
    // A leased task branch that moved is the write's own race.
    const move = ledgerRace && raced ? ledgerMoves(repo, base, raced, taskIdsOf(plan.changes.keys())) : { own: true, last };
    last = move.last;
    if (move.own ? ++own >= attempts : ++unrelated >= unrelatedAttempts) break;
    starter.sleep(move.own ? 10 * 2 ** (own - 1) : raceWait(unrelated - 1));
  }
  const e = new Error(`contention: the ledger moved during ${i + 1} attempts${last ? `; the last move was ${last}` : ''}; run the command again`);
  e.contention = true;
  throw e;
}

// What readLedger gives for the pushed commit: files in path byte order (ls-tree -r order), and the base order followed
// by the commit's new receipts in path byte order, set as addedOrder's loop sets them. Contents pass through UTF-8 as
// readLedger decodes the stored bytes.
function pushedSnapshot(base, changes, blobs, commit) {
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
  const res = spawnGit(['status', '--porcelain', '-z', '-uall'], { cwd: dir, encoding: 'utf8', env: callEnv, windowsHide: true });
  if (res.status !== 0) throw new Error(`git status in ${dir}: ${res.stderr.trim() || silentEnd(res)}`);
  const entries = res.stdout.split('\0').filter(Boolean);
  const files = [];
  // A rename or copy entry is followed by its source path, which has no status columns.
  for (let i = 0; i < entries.length; i++) {
    files.push(entries[i].slice(3));
    if (/^[RC]/.test(entries[i])) files.push(entries[++i]);
  }
  return files;
}

// A task's file name holds spaces; double quotes keep it one argument in Bash and in PowerShell.
export const RECOVERY = (file, route = originRoute) => `copy your edit of backlog/${file} aside, run git -C backlog checkout -- "${file}" and git -C backlog merge --ff-only ${route.ref(BRANCH)}, then make the same change again in the new file (do not copy the old file over it) and save`;

// Moves backlog/ to the ledger tip past this write's own changes and keeps every other unsaved edit.
// `saved` maps checkout paths to the content this write committed (null for a deletion). Another unsaved file the
// ledger also changed, or a saved file edited again since it was read, keeps the checkout where it is, unless it is a
// task file whose edit an earlier save has brought to the ledger already (DH-2679).
// `cache` gives the checkout's own copies of the saved files without starting git when it holds that commit.
// Returns { state: 'absent' | 'current' | 'behind', conflicts: [path] }.
// `target` is the commit to move to, the ledger's remote-tracking ref unless a write could not update that ref.
export function syncCheckout(repo, saved = new Map(), { cache, route = originRoute, target = route.ref(BRANCH) } = {}) {
  const dir = path.join(repo, 'backlog');
  if (!fs.existsSync(path.join(dir, '.git'))) return { state: 'absent', conflicts: [] };
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n') : null);
  const put = (f, content) => (content === null ? fs.rmSync(path.join(dir, f), { force: true }) : fs.writeFileSync(path.join(dir, f), content));
  // The exact bytes, so a refused merge gives back the user's line endings too.
  const rawOf = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f)) : null);
  // Fast path: each saved file goes back to the checkout's copy, then one merge; git refuses when another edit is in the way.
  const kept = new Map();
  if (saved.size) {
    const heads = headCopies(repo, dir, [...saved.keys()], cache);
    for (const [f, content] of saved) {
      const head = heads.get(f);
      if (read(f) !== content || (head?.replace(/\r\n/g, '\n') ?? null) === content) continue;
      kept.set(f, rawOf(f));
      put(f, head);
    }
  }
  const fast = git(dir, ['merge', '--ff-only', '-q', target], { allowFail: true });
  if (fast.ok) { staleRefs(repo); return { state: 'current', conflicts: [] }; }
  for (const [f, bytes] of kept) put(f, bytes);
  // Refused: the full check, which names the unsaved edits in the way.
  const dirty = dirtyFiles(dir);
  const changed = new Set(git(dir, ['diff', '--name-only', '-z', 'HEAD', target]).out.split('\0').filter(Boolean));
  const ours = dirty.filter((f) => (saved.has(f) && read(f) === saved.get(f)) || (changed.has(f) && onLedger(dir, f, read(f), target)));
  const conflicts = dirty.filter((f) => changed.has(f) && !ours.includes(f));
  if (conflicts.length) return { state: 'behind', conflicts };
  const raw = new Map(ours.map((f) => [f, rawOf(f)]));
  for (const f of ours) {
    if (git(dir, ['cat-file', '-e', `HEAD:${f}`], { allowFail: true }).ok) git(dir, ['checkout', '-q', 'HEAD', '--', f]);
    else put(f, null);
  }
  const res = git(dir, ['merge', '--ff-only', '-q', target], { allowFail: true });
  if (res.ok) { staleRefs(repo); return { state: 'current', conflicts: [] }; }
  for (const f of ours) put(f, raw.get(f));
  return { state: 'behind', conflicts: dirty.filter((f) => res.err.includes(f)) };
}

// Whether the card at `target` holds everything the unsaved edit of a task file says: joining the edit changes nothing.
function onLedger(dir, file, typed, target) {
  if (!file.startsWith('tasks/') || typed === null) return false;
  const [seen, ledger] = ['HEAD', target].map((at) => git(dir, ['show', `${at}:${file}`], { allowFail: true, raw: true }).out.replace(/\r\n/g, '\n'));
  if (!seen || !ledger) return false;
  try {
    const { text, clashes } = joinEdit(seen, ledger, typed);
    return !clashes.length && text === ledger;
  } catch { return false; } // a card that cannot be read is an unsaved edit
}

// The checkout HEAD's content of each path (null when HEAD has no such file): from the cached snapshot of that
// commit, or else from one cat-file --batch.
function headCopies(repo, dir, paths, cache) {
  const head = checkoutHead(repo, dir);
  const snap = cache?.snapshot(head);
  if (snap) {
    const files = new Map(snap.files.map(([p, , c]) => [p, c]));
    return new Map(paths.map((p) => [p, files.get(p) ?? null]));
  }
  const buf = spawnGit(['cat-file', '--batch'], { cwd: dir, input: paths.map((p) => `${head}:${p}\n`).join(''), maxBuffer: 1 << 28, env: callEnv, windowsHide: true }).stdout;
  const copies = new Map();
  let pos = 0;
  for (const p of paths) {
    const nl = buf.indexOf(10, pos);
    const header = buf.subarray(pos, nl).toString();
    if (header.endsWith(' missing')) { copies.set(p, null); pos = nl + 1; continue; }
    const size = Number(header.split(' ')[2]);
    copies.set(p, buf.subarray(nl + 1, nl + 1 + size).toString('utf8'));
    pos = nl + 1 + size + 1;
  }
  return copies;
}

// Refuses a non-empty backlog/ folder that is not the ledger checkout, so an init that would refuse it can
// check before it fetches or writes anything.
export function assertCheckoutRoute(repo, route) {
  const dir = path.join(repo, 'backlog');
  if (fs.existsSync(path.join(dir, '.git'))
    && git(dir, ['symbolic-ref', '-q', 'HEAD'], { allowFail: true }).out !== `refs/heads/${route.branch}`) {
    throw new Error('backlog/ is checked out for a different ledger route; use a checkout for the selected ledger');
  }
}

// Refuses the checkout that Git would refuse, because another worktree of the project has the backlog/ folder, and says
// where the task files are and how to use them from here (DH-2679). Nothing happens when none has it or its folder is gone.
export function assertNotElsewhere(repo, route = originRoute) {
  const { ok, out } = git(repo, ['worktree', 'list', '--porcelain'], { allowFail: true });
  const lines = ok ? out.split(/\r?\n/) : [];
  const dir = lines.map((line, i) => (line === `branch refs/heads/${route.branch}` ? lines.slice(0, i).findLast((l) => l.startsWith('worktree '))?.slice(9) : null))
    .find((d) => d && path.basename(d) === 'backlog' && fs.existsSync(path.join(d, '.git')));
  if (dir) throw new Error(`no backlog/ checkout here: this project's task files are in "${dir}", because only one of its worktrees can hold them; edit them there, and from here add --project "${path.dirname(dir)}" to the hb command, or change parts of one card from here with hb task edit <id> --file changes.json --as <actor>`);
}

export function assertCheckoutFree(repo, route = originRoute) {
  const dir = path.join(repo, 'backlog');
  if (fs.existsSync(path.join(dir, '.git'))) return assertCheckoutRoute(repo, route);
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} exists and is not the ledger checkout`);
}

export function ensureCheckout(repo, route = originRoute) {
  const dir = path.join(repo, 'backlog');
  setExclude(repo, '/backlog/');
  assertCheckoutFree(repo, route);
  if (fs.existsSync(path.join(dir, '.git'))) return syncCheckout(repo, undefined, { route }).state;
  assertNotElsewhere(repo, route);
  if (!git(repo, ['rev-parse', '-q', '--verify', `refs/heads/${route.branch}`], { allowFail: true }).ok) { git(repo, ['branch', '-q', route.branch, route.ref(BRANCH)]); staleRefs(repo); }
  git(repo, ['worktree', 'add', '-q', dir, route.branch]);
  forgetRemoteMemo();
  return syncCheckout(repo, undefined, { route }).state;
}

export function setExclude(repo, line) {
  const file = gitPath(repo, 'info/exclude');
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(line)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${text.replace(/\s*$/, text ? '\n' : '')}${line}\n`);
}

// DH-2192: the redaction receipt on `head` (hb task redact, DH-2191) whose replaced head `old` equals or is an ancestor
// of, as { file, replacedHead, rewrittenHead }, or null. A clone that never fetched the replaced head lacks its commit;
// there `old`'s history must match the rewritten history's first commits by author, committer and their dates, which
// the rewrite keeps, so a commit origin never had does not count.
export function redactionOf(repo, head, old) {
  if (!head || !old) return null;
  const ancestor = (a, b) => a === b || git(repo, ['merge-base', '--is-ancestor', a, b], { allowFail: true }).ok;
  const listed = git(repo, ['ls-tree', '-r', '-z', '--name-only', head, 'receipts/_global/'], { allowFail: true, raw: true }).out;
  for (const file of listed.split('\0').filter((f) => /-redaction-[0-9a-f]{8}\.json$/.test(f))) {
    let r;
    try { r = JSON.parse(git(repo, ['show', `${head}:${file}`]).out); } catch { continue; }
    const sha = (v) => typeof v === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v);
    if (r.type !== 'redaction' || !sha(r.replacedHead) || !sha(r.rewrittenHead) || !ancestor(r.rewrittenHead, head)) continue;
    const known = git(repo, ['cat-file', '-e', `${r.replacedHead}^{commit}`], { allowFail: true }).ok;
    if (known ? ancestor(old, r.replacedHead) : sameHistory(repo, old, r.rewrittenHead)) return { file, replacedHead: r.replacedHead, rewrittenHead: r.rewrittenHead };
  }
  return null;
}

function sameHistory(repo, old, rewritten) {
  // The ledger has no merge commits (verify), so the two histories pair up in order.
  const people = (commit) => git(repo, ['log', '--reverse', '--format=%an%x01%ae%x01%aI%x01%cn%x01%ce%x01%cI', commit], { allowFail: true }).out.split('\n').filter(Boolean);
  const [a, b] = [people(old), people(rewritten)];
  return a.length > 0 && a.length <= b.length && a.every((l, i) => l === b[i]);
}

// Force-push detection relative to the last tip this clone saw.
export function checkLastSeen(repo, current, route = originRoute) {
  const file = ledgerPath(repo, 'ledger-tip', route);
  const seen = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
  let ok = true;
  if (seen && current && seen !== current) ok = git(repo, ['merge-base', '--is-ancestor', seen, current], { allowFail: true }).ok;
  if (current && ok) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${current}\n`); }
  return { seen, ok };
}
