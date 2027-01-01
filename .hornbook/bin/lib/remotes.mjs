import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { commonDir } from './cache.mjs';
import { manifestName } from './names.mjs';
import { settingsFault } from './settings-fault.mjs';
import { isRemoteRead, LIMIT_KEYS, limitedEnv, watchedGit } from './silent-remote.mjs';

const refuse = (why) => new Error(`workflowRemote routing refused: ${why}`);
const hash = (value) => createHash('sha256').update(value).digest('hex');
export const quietRouteTrace = { GIT_TRACE2: '0', GIT_TRACE2_EVENT: '0', GIT_TRACE2_PERF: '0' };
export const quietHostedTrace = { ...quietRouteTrace, GIT_TRACE: '0', GIT_TRACE_CURL: '0', GIT_CURL_VERBOSE: undefined };
const real = (dir) => { try { return fs.realpathSync(dir); } catch { return null; } };
const gitContext = { GIT_DIR: undefined, GIT_COMMON_DIR: undefined, GIT_WORK_TREE: undefined };

// DH-2300: while one task-script call runs (open in begin(), close in end()), each read-only remote-settings question
// below is asked once per folder and exact arguments; every other git command, transfers included, runs every time.
// A remote changed by another process during the call takes effect from the next call. hb does the same while it checks one
// hb task command, and hands its answers to the script it then runs in its own process (remoteAnswers, DH-3186): the key and
// the { ok, status, out, err } of an answer are therefore shared with the scripts of other releases.
const REMEMBERED = new RegExp(`^(?:${[
  'rev-parse\0--show-toplevel\0--absolute-git-dir',
  'rev-parse\0--path-format=absolute\0--git-path\0config',
  '(?:--git-dir\0[^\0]+\0)?rev-parse\0--path-format=absolute\0--git-common-dir',
  'rev-parse\0--resolve-git-dir\0[^\0]+',
  'rev-parse\0--show-toplevel',
  'worktree\0list\0--porcelain(?:\0-z)?',
  'config\0--file\0[^\0]+\0--no-includes\0--null\0--get-all\0core\\.worktree',
  'config\0--null\0--get-regexp\0\\^remote\\\\\\.[^\0]+',
  'remote\0get-url\0--all(?:\0--push)?\0[^\0]+',
  'remote\0get-url\0origin',
].join('|')})$`);
let memo = null;
export const openRemoteMemo = (answers) => { memo = new Map(answers); };
export const remoteAnswers = () => [...memo ?? []];
// Called right after the call adds a worktree or writes a remote's URL, a url.* rewrite or core.worktree.
export const forgetRemoteMemo = () => { memo?.clear(); };
// A failed transfer may be retried within the call (a lost race or connection): the retry checks the route afresh.
const settled = (res) => { if (!res?.ok) forgetRemoteMemo(); return res; };
export const closeRemoteMemo = () => { memo = null; };
export const remembered = (git) => (cwd, args, options) => {
  const key = memo && REMEMBERED.test(args.join('\0')) && JSON.stringify([cwd, args, Boolean(options?.bytes), Boolean(options?.raw)]);
  if (!key) return git(cwd, args, options);
  if (!memo.has(key)) memo.set(key, git(cwd, args, options));
  return memo.get(key);
};

// The git process of one command, { command, args, env }, with git's settings read at most once. A read from a remote gets
// the limits for a remote that does not answer (DH-2982).
export function remoteGit(args, env, cwd) {
  const plain = { command: 'git', args, env };
  const read = isRemoteRead(args);
  if (!read && args[0] !== 'push') return plain;
  const source = env ?? process.env;
  let entries;
  // [key, value] each; null when the settings could not be read. Git returns 1 for no matches.
  const settings = () => {
    if (entries !== undefined) return entries;
    const config = spawnSync('git', ['config', '--null', '--get-regexp', REMOTE_KEYS], { cwd, env: source, encoding: 'utf8', windowsHide: true });
    entries = config.error || (config.status !== 0 && config.status !== 1) ? null
      : config.stdout.split('\0').filter(Boolean).map((entry) => { const [key, ...value] = entry.split('\n'); return [key, value.join('\n')]; });
    return entries;
  };
  const local = withoutWindowsPath(env, settings);
  if (!read) return { ...plain, env: local };
  const known = settings() ?? [];
  return watchedGit(args, limitedEnv(local ?? source, known), known);
}
export const remoteGitEnv = (args, env, cwd) => remoteGit(args, env, cwd).env;
export const REMOTE_KEYS = `^(core\\.askpass|credential(\\..*)?\\.helper|${LIMIT_KEYS})$`;

// On WSL, credential helpers can spend seconds searching Windows directories on each trip.
function withoutWindowsPath(env, settings) {
  if (process.platform !== 'linux' || !/microsoft/i.test(os.release())) return env;
  const source = env ?? process.env;
  if (!source.PATH) return env;
  const PATH = source.PATH.split(':').filter((dir) => !/^\/mnt\/[a-zA-Z]\//.test(dir)).join(':');
  if (PATH === source.PATH) return env;
  const windowsProgram = (value) => /\.exe(?:["'\s]|$)/i.test(value);
  if ([source.GIT_SSH_COMMAND, source.GIT_SSH, source.GIT_ASKPASS, source.SSH_ASKPASS].some(windowsProgram)) return env;

  // Keep PATH intact if settings could not be read.
  const known = settings();
  if (!known || known.some(([key, value]) => /^(core|credential)\./.test(key) && windowsProgram(value))) return env;
  return { ...source, PATH };
}

export function guardWorkflowGitContext(env) {
  const override = Object.keys(gitContext).find((key) => env[key] !== undefined);
  if (override) throw refuse(`unset ${override} and select the project checkout directly`);
}

function* parents(dir) {
  while (path.dirname(dir) !== dir) {
    dir = path.dirname(dir);
    yield dir;
  }
}

// Windows realpath can preserve the caller's drive and directory casing.
function directoryKey(dir) {
  if (!dir || process.platform !== 'win32') return dir;
  try {
    const stat = fs.statSync(dir, { bigint: true });
    if (stat.isDirectory() && stat.ino > 0n) return `${stat.dev}:${stat.ino}`;
  } catch { /* An unresolved directory cannot prove ownership. */ }
  return null;
}

export function sameDirectory(left, right) {
  const key = directoryKey(left);
  return Boolean(key) && key === directoryKey(right);
}

function checkoutGitDir(candidate, git, options) {
  const marker = path.join(candidate, '.git');
  if (!fs.existsSync(marker)) return null;
  const pointer = git(candidate, ['rev-parse', '--resolve-git-dir', marker], options);
  return pointer.ok ? real(path.resolve(candidate, pointer.out.replace(/\r?\n$/, ''))) : null;
}

function primaryCheckout(dir, ancestors, shared, git, options) {
  const unidentified = () => refuse('the primary checkout could not be identified; run from the primary checkout');

  const pointsToPrimary = (candidate) => sameDirectory(checkoutGitDir(candidate, git, options), shared);

  // Use the invocation's repository even if core.worktree points Git's reported root at another clone.
  const worktrees = git(dir, ['worktree', 'list', '--porcelain', '-z'], options);
  const legacy = worktrees.status === 129;
  if (legacy) {
    // Older Git writes unescaped paths. Use the first entry only after tying it to the shared Git directory.
    const listing = git(dir, ['worktree', 'list', '--porcelain'], options);
    const [entry, head] = listing.out.split('\n');
    const candidate = entry.startsWith('worktree ') && !hasReplacement(entry) && real(entry.slice(9));
    // Git reports a bare main explicitly: there is no primary checkout and so no hidden manifest.
    if (listing.ok && head === 'bare' && sameDirectory(candidate, shared)) return null;
    if (!listing.ok || !candidate || !/^HEAD [0-9a-f]{40,64}$/.test(head)) throw unidentified();
    if (sameDirectory(path.join(candidate, '.git'), shared)) return candidate;
    if (!sameDirectory(candidate, shared)) throw unidentified();
  } else {
    const first = worktrees.out.split('\0');
    const root = first[0]?.startsWith('worktree ') && first[0].slice(9);
    if (worktrees.ok && first[1] === 'bare' && sameDirectory(real(root), shared)) return null;
    if (!worktrees.ok || !root || first[1] === 'bare') throw unidentified();
    if (!sameDirectory(real(root), shared)) {
      if (!pointsToPrimary(root)) throw unidentified();
      return root;
    }
  }

  // A separate Git directory has no backlink to its primary checkout.
  const configured = git(dir, ['config', '--file', path.join(shared, 'config'), '--no-includes', '--null', '--get-all', 'core.worktree'], options);
  if (configured.ok) {
    const [worktree, end, ...extra] = configured.out.split('\0');
    if (!worktree || end !== '' || extra.length) throw unidentified();
    const candidate = path.resolve(shared, worktree);
    if (!pointsToPrimary(candidate)) throw unidentified();
    return candidate;
  }
  if (legacy || configured.status !== 1 || configured.err) throw unidentified();
  const ledgerParents = worktrees.out.split('\0\0').flatMap((record) => {
    const [entry, ...fields] = record.split('\0');
    if (!entry.startsWith('worktree ') || fields.some((field) => field === 'prunable' || field.startsWith('prunable '))) return [];
    const tree = entry.slice(9);
    if (path.basename(tree) !== 'backlog' || !fields.some((field) => /^branch refs\/heads\/hb\/(?:backlog|ledger\/[a-f0-9]{64})$/.test(field))) return [];
    return [path.dirname(tree)];
  });
  const candidates = new Map();
  for (const candidate of new Set([...ancestors, ...parents(shared), ...ledgerParents].map(real))) {
    if (!candidate || !pointsToPrimary(candidate)) continue;
    const key = directoryKey(candidate);
    if (!key) throw unidentified();
    candidates.set(key, candidate);
  }
  if (candidates.size !== 1) {
    throw refuse('the primary checkout could not be identified from this linked worktree of a --separate-git-dir repository.\nRun hb from the primary checkout.');
  }
  return candidates.values().next().value;
}

function manifestRoute(dir) {
  const name = manifestName(dir);
  const invalid = (issue) => ({ alias: 'origin', manifestError: refuse(`${name}: ${issue}; fix the project manifest before writing Hornbook refs`) });
  let text, manifest;
  try { manifest = JSON.parse(text = fs.readFileSync(path.join(dir, name), 'utf8')); }
  catch (e) {
    if (e.code === 'ENOENT') return { alias: 'origin' };
    // JSON.parse can quote the manifest in its error message.
    const issue = e instanceof SyntaxError ? `invalid JSON${settingsFault(text, e)}` : `could not be read (${e.code ?? e.name})`;
    return invalid(issue);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return invalid('expected a JSON object');
  if (!Object.hasOwn(manifest, 'workflowRemote')) return { alias: 'origin' };
  const alias = manifest.workflowRemote;
  if (alias === 'origin') throw refuse('omit workflowRemote to use the default origin route; choose a different alias for private routing');
  if (typeof alias !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(alias)) throw refuse('set workflowRemote to a configured Git remote alias');
  return { alias };
}

// Linked worktrees share the primary checkout's manifest. Their own manifest can be part of a proposed change; when it
// names a private route the primary does not use, writes are refused while reads go on the primary's route (DH-2224).
export function workflowConfig(project, run) {
  const git = remembered(run);
  const options = { allowFail: true, raw: true, env: { ...quietRouteTrace, ...gitContext } };
  const dir = real(project) ?? path.resolve(project);
  const ancestors = [dir, ...parents(dir)];
  const nearestGit = ancestors.find((candidate) => fs.existsSync(path.join(candidate, '.git')));
  let checkout = project;
  let primary = project;
  let worktree;
  let bare = false;
  if (nearestGit) {
    const paths = git(dir, ['rev-parse', '--show-toplevel', '--absolute-git-dir'], { ...options, ended: true });
    const [top, admin, end, ...extra] = paths.out.split(/\r?\n/);
    checkout = real(top);
    const gitDir = real(admin);
    if (!paths.ok || !checkout || !gitDir || end !== '' || extra.length) {
      const said = paths.ok ? '' : paths.err || paths.ended; // all of it: Git names the cause first and the way out last
      throw refuse(`the checkout root could not be identified${said ? `: ${said}` : ''}`);
    }
    worktree = sameDirectory(real(path.join(nearestGit, '.git')), gitDir) ? nearestGit
      : ancestors.find((candidate) => sameDirectory(checkoutGitDir(candidate, git, options), gitDir));
    if (!worktree) throw refuse('the worktree could not be identified');
    // A linked .git symlink can look like a directory even though Git uses a separate administrative directory.
    if (fs.existsSync(path.join(gitDir, 'commondir'))) {
      const config = git(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'config'], options);
      const shared = config.ok && real(path.dirname(config.out.replace(/\r?\n$/, '')));
      if (!shared) throw refuse('the primary checkout could not be identified; run from the primary checkout');
      const found = primaryCheckout(dir, ancestors, shared, git, options);
      bare = found === null;
      primary = found ?? worktree;
    } else {
      primary = worktree;
    }
  }
  // The host can use a manifest below the worktree root. It cannot safely stage a separately routed project there.
  let nestedError;
  if (worktree && !sameDirectory(dir, worktree)) {
    const primaryDir = path.join(primary, path.relative(worktree, dir));
    const nested = manifestRoute(dir);
    const primaryNested = sameDirectory(primaryDir, dir) ? nested : manifestRoute(primaryDir);
    if (nested.alias !== 'origin' || primaryNested.alias !== 'origin') {
      throw refuse('a nested project configures a private route; set workflowRemote in the primary checkout root');
    }
    nestedError = nested.manifestError ?? primaryNested.manifestError;
  }
  const { alias, manifestError } = manifestRoute(primary);
  // Branch content in a bare repository's worktree must not choose the destination; the default route stays.
  if (bare && alias !== 'origin') throw refuse('a linked worktree of a bare repository has no primary checkout to set workflowRemote; remove it from the worktree manifest');
  if (alias !== 'origin') {
    const gitCommonDir = (cwd) => {
      const result = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'], options);
      return result.ok && real(result.out.replace(/\r?\n$/, ''));
    };
    const invokedCommon = nearestGit && gitCommonDir(dir);
    const checkoutCommon = nearestGit && gitCommonDir(checkout);
    const locations = `invocation: ${JSON.stringify(invokedCommon || dir)}, checkout: ${JSON.stringify(checkoutCommon || checkout)}`;
    if (!invokedCommon || !checkoutCommon) throw refuse(`the common Git directory could not be identified (${locations})`);
    if (!sameDirectory(invokedCommon, checkoutCommon)) throw refuse(`the checkout root belongs to a different Git repository (${locations})`);
  }
  const mismatch = worktree && !sameDirectory(worktree, primary) && !manifestError && !nestedError ? routeMismatch(worktree, primary, alias) : null;
  if (mismatch) return { primary, checkout, alias, manifestError: mismatch, routeMismatch: true };
  return { primary, checkout, alias, manifestError: manifestError ?? nestedError };
}

// The refusal for a linked worktree whose own root manifest names a private alias other than the primary's route.
function routeMismatch(worktree, primary, alias) {
  let own = 'origin';
  try { const route = manifestRoute(worktree); if (!route.manifestError) own = route.alias; } catch { /* an invalid setting names no route */ }
  if (own === 'origin' || own === alias) return null;
  const wtFile = path.join(worktree, manifestName(worktree));
  const primaryFile = path.join(primary, manifestName(primary));
  return refuse(`this worktree's ${wtFile} sets workflowRemote ${own}, but the primary checkout's ${primaryFile}, which chooses the route, `
    + `${alias === 'origin' ? 'sets none, so the route is origin' : `sets ${alias}`}; no Hornbook ref is written from here.\n`
    + 'Move the primary checkout to the commit that sets the route, such as the private integration branch, and run hb sync there.');
}

export function guardWorkflowWrite({ manifestError }) {
  if (manifestError) throw manifestError;
}

// DH-1076: the split-routing capability. The current CLI reads this exact line in a candidate release's backlog payload
// (bin/lib/remotes.mjs) and in a retained host (components/backlog/lib/remotes.mjs) before it activates or runs either on
// a private workflow route; code without it may ignore workflowRemote and write Hornbook refs to origin.
export const SPLIT_ROUTING = 1;

// DH-2616: the fixed-route capability, read as text like the marker above. While HB_PUMP_ROUTE holds the key of the
// private route a pump was admitted on, this code refuses every other route, origin included; older code ignores the key.
export const FIXED_ROUTE = 1;
export const ROUTE_CHANGED = 'is not the private workflow route this pump was started on';
export const NO_FIXED_ROUTE = 'cannot check the private workflow route a pump is bound to';

export function hasFixedRoute(file) {
  try { return /^export const FIXED_ROUTE = 1;$/m.test(fs.readFileSync(file, 'utf8')); } catch { return false; }
}

function boundRoute(route) {
  const key = process.env.HB_PUMP_ROUTE;
  if (key && route.key !== key) throw refuse(`the current route, ${route.alias}, ${ROUTE_CHANGED}; nothing was sent`);
  return route;
}

// Why each command that cannot tell the private workflow remote from public origin stays unavailable on a private route.
const UNROUTED = {
  // Plain hb clean works there, for the folders of landings only (DH-2562).
  'clean --archive': "it takes folders by origin's backlog and branches; plain hb clean removes the folders of proven landings here",
  'clean --records': "it reads finished tasks from origin's backlog",
  'clean --completed-worktrees-only': 'it deletes run branches; plain hb clean removes the folders of proven landings here',
  'uninstall --all': 'it removes Hornbook branches on origin',
  promote: 'it plans a pull request between origin branches, while accepted work is on the private remote; the owner publishes reviewed code by hand',
  release: "the source-builder release pushes the builder's tags and branches to origin",
  bench: 'benchmark projects keep their own origin',
  probe: 'probes start workflows that are not checked against the route',
  push: 'this push is not bound to the route',
};

export function guardWorkflowRemote(alias, command, supported = false) {
  if (alias !== 'origin' && !supported) {
    // DH-2259: a landed release task still needs its activation on this route, so the release refusal names that step.
    const step = command === 'release' ? `After the task lands, verify the integration branch with hb brief. From its clean, current checkout run hb upgrade --locked --bump patch --as <host:name>, commit only the reviewed setup as Activate <release id> and, if authorized, push to the private integration branch on ${alias} only. Only the owner publishes to origin by hand` : 'Run it in a clone without workflowRemote only where origin may hold Hornbook refs';
    throw refuse(`hb ${command} is unavailable on the private workflow route ${alias}: ${UNROUTED[command] ?? 'it cannot tell the private workflow remote from public origin'}. ${step}`);
  }
}

// Whether this command keeps the guard on a private route.
export const unroutedCommand = (command) => Object.hasOwn(UNROUTED, command);

// Null when `file` carries this split-routing marker, else why the code it belongs to may not run on a private route.
export function splitRoutingRefusal(file, what) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); }
  catch (e) { return refuse(`${what} has no readable split-routing marker (${e.code ?? e.name}); build or select a release from a current builder`); }
  const found = /^export const SPLIT_ROUTING = (\d+);$/m.exec(text);
  if (!found) return refuse(`${what} lacks the split-routing marker, so it may write Hornbook refs to origin; build or select a release from a current builder`);
  if (Number(found[1]) !== SPLIT_ROUTING) return refuse(`${what} has split-routing marker ${found[1]}, which this hb (marker ${SPLIT_ROUTING}) does not support; use matching releases`);
  return null;
}

export function guardSplitRouting(file, what) {
  const refusal = splitRoutingRefusal(file, what);
  if (refusal) throw refusal;
}

// The role of each remote on this route, by alias only: never a URL, which can carry credentials.
export const remoteRoles = ({ alias }) => (alias === 'origin'
  ? [{ alias: 'origin', role: 'code, backlog ledger and task branches' }]
  : [{ alias: 'origin', role: 'public, Hornbook reads it and never writes to it, and only the owner publishes there, by hand' }, { alias, role: 'private workflow route: integration branch, backlog ledger and task branches' }]);

export const originRoute = {
  alias: 'origin',
  ref: (branch) => `refs/remotes/origin/${branch}`,
  branch: 'hb/backlog',
  detail: (text) => text.trim(),
  run: (git, cwd, args, refs, env) => settled(git(cwd, [...args, 'origin', ...refs], { allowFail: true, env })),
};

export const workflowRef = (model, branch) => (model.route ?? originRoute).ref(branch);

// The branch a new project lands tasks on, asked by hb init for integration.allow and by hb task init for the ledger, so
// the two agree (DH-2723). On a private route it is the primary checkout's branch. On the default route: the branch of
// origin the checked-out one follows (hb init --local-remote publishes a worktree branch as main), else the checked-out
// one when origin has it, else the one origin/HEAD names, else the main checkout's, so a new worktree's own branch is
// never taken for the project's. Reads only what is fetched here.
export function projectBranch(project, route, git) {
  // Only the line end goes: a branch name may end in a space character that trim() would take.
  const read = (cwd, ...args) => { const res = git(cwd, args, { allowFail: true, raw: true }); return res.ok ? res.out.replace(/\r?\n$/, '') : ''; };
  if (route.key) return read(route.primary, 'branch', '--show-current') || 'main';
  const current = read(project, 'branch', '--show-current');
  if (current) {
    const [remote, ref = ''] = read(project, 'for-each-ref', '--format=%(upstream:remotename) %(upstream:remoteref)', `refs/heads/${current}`).split(' ');
    if (remote === 'origin' && ref.startsWith('refs/heads/')) return ref.slice('refs/heads/'.length);
    if (read(project, 'rev-parse', '--verify', '--quiet', route.ref(current))) return current;
  }
  const head = read(project, 'symbolic-ref', '-q', 'refs/remotes/origin/HEAD');
  if (head.startsWith('refs/remotes/origin/')) return head.slice('refs/remotes/origin/'.length);
  // The shared Git folder's own HEAD is the main checkout's, or a bare repository's default branch.
  const shared = read(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  return (shared && read(project, '--git-dir', shared, 'branch', '--show-current')) || 'main';
}

export function workflowPushRoute(project, git, { route, env = process.env } = {}) {
  guardWorkflowGitContext(env);
  const config = workflowConfig(project, git);
  guardWorkflowWrite(config);
  if (route && config.alias !== route.alias) throw refuse('the workflow remote changed during the command; retry');
  guardWorkflowRemote(config.alias, 'push', Boolean(route));
  return boundRoute(route ?? originRoute);
}

export function pushWorkflowRefs(project, git, flags, refs, { cwd = project, route, run = git, env } = {}) {
  return workflowPushRoute(project, git, { route, env }).run(run, cwd, ['push', ...flags], refs);
}

const hasReplacement = (text) => text.includes('\uFFFD');
function localPathText(bytes) {
  const value = bytes.toString('utf8');
  if (hasReplacement(value)) throw new Error('ambiguous UTF-8 path');
  return value;
}
const realLocalPath = (target) => localPathText(fs.realpathSync.native(target, { encoding: 'buffer' }));

function endpoint(cwd, url, git, alias) {
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(url);
  const scp = !hasScheme && !path.isAbsolute(url) && /^(?:([^@/:]+)@)?(\[[0-9a-f:.]+\]|[^@/:\[\]]+):([^:].*)$/i.exec(url);
  const ambiguousLocal = !scp && !hasScheme && (url.includes('::') || !path.isAbsolute(url) && /^[^/]*:/.test(url));
  if (!url || /[\r\n\0]/.test(url) || ambiguousLocal) throw refuse(`the Git endpoint for ${alias} is ambiguous or unsupported`);
  if (scp || (hasScheme && !/^file:\/\//i.test(url))) {
    let host, repo, identity, sshPath;
    if (scp) {
      const [, user = '', name, location] = scp;
      try { host = name.startsWith('[') ? new URL(`ssh://${name}`).hostname : name.toLowerCase(); }
      catch { throw refuse('an SSH Git endpoint has an invalid host'); }
      repo = location;
      sshPath = repo;
      identity = ['scp', user, host, repo].join('\0');
    } else {
      let parsed;
      try { parsed = new URL(url); } catch { throw refuse('a hosted Git endpoint is invalid'); }
      if (parsed.protocol === 'ssh:' && /[?#]/.test(url)) throw refuse('an SSH Git endpoint has an ambiguous path');
      if (!['https:', 'http:', 'ssh:', 'git:'].includes(parsed.protocol) || !parsed.hostname || parsed.hash || parsed.search) throw refuse('a hosted Git endpoint is ambiguous or unsupported');
      host = parsed.hostname;
      repo = parsed.pathname;
      // URL parsing can collapse dot segments which Git still passes to the SSH server.
      if (parsed.protocol === 'ssh:') sshPath = url.slice(url.indexOf('://') + 3).replace(/^[^/]*/, '');
      identity = [parsed.protocol, host, parsed.port, parsed.protocol === 'ssh:' ? parsed.username : '', repo].join('\0');
    }
    // Git percent-decodes URL paths and passes SCP-style paths literally.
    if (!scp) {
      try {
        repo = decodeURIComponent(repo);
        if (sshPath !== undefined) sshPath = decodeURIComponent(sshPath);
      } catch { throw refuse('a hosted Git endpoint has an invalid path'); }
    }
    if (sshPath?.split(/[\\/]/).some((part) => part === '.' || part === '..')) throw refuse('an SSH Git endpoint has an ambiguous path');
    const repository = path.posix.normalize(`/${repo}`).replace(/\/$/, '').replace(/\.git$/i, '');
    return { identity, repository: `${host.replace(/\.$/, '')}${repository}`, url, hosted: true };
  }
  try {
    const fileUrl = /^file:\/\//i.test(url);
    // Git file transports differ in their handling of URL escaping. Accept a literal local path or a file URL that holds the literal path.
    if (url.startsWith('~') || url.split(/[\\/]/).includes('..') || (fileUrl && /[%?#]/.test(url))) throw new Error();
    let target = fileUrl ? fileURLToPath(url) : url;
    if (fileUrl && decodeURI(pathToFileURL(target).href) !== url) throw new Error();
    if (!path.isAbsolute(target)) {
      const top = git(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true, bytes: true });
      if (!top.ok) throw new Error();
      const root = localPathText(top.out).replace(/\n$/, '');
      target = `${root}${root.endsWith('/') ? '' : '/'}${target}`;
    }
    const identityAt = (location) => {
      const dotGit = path.join(location, '.git');
      const resolved = git(cwd, ['--git-dir', fs.existsSync(dotGit) ? dotGit : location, 'rev-parse', '--path-format=absolute', '--git-common-dir'],
        { allowFail: true, bytes: true, env: gitContext });
      if (!resolved.ok) throw new Error();
      const gitdir = realLocalPath(localPathText(resolved.out).replace(/\n$/, ''));
      const stat = fs.statSync(gitdir, { bigint: true });
      if (!stat.isDirectory()) throw new Error();
      return `local:${stat.dev}:${stat.ino}`;
    };
    const local = realLocalPath(target);
    const identity = identityAt(target);
    // Git resolves relative gitfile pointers from the supplied path, including when the gitfile is a symlink.
    if (local !== target && identityAt(local) !== identity) throw new Error();
    // Git's transport tries a nested .git first. Keep the path we verified instead of replacing it with its common dir.
    return { identity, repository: identity, url: local };
  } catch { throw refuse(`a local Git endpoint for ${alias} could not be resolved to a Git repository with an unambiguous UTF-8 path`); }
}

function configured(cwd, alias, git, resolve) {
  const config = git(cwd, ['config', '--null', '--get-regexp', `^remote\\.${alias.replaceAll('.', '\\.')}\\.(url|pushurl|vcs|uploadpack|receivepack)$`], { allowFail: true, raw: true });
  if (!config.ok) throw refuse(`configure the ${alias} remote with readable fetch and push destinations`);
  const entries = config.out.split('\0').filter(Boolean).map((line) => {
    const i = line.indexOf('\n');
    return [line.slice(0, i).split('.').at(-1), line.slice(i + 1)];
  });
  if (entries.some(([key, value]) => !['url', 'pushurl'].includes(key) || !value || /[\r\n]/.test(value))) {
    throw refuse(`${alias} has ambiguous URLs or custom Git pack commands`);
  }
  const count = (kind) => entries.filter(([key]) => key === kind).length;
  const urls = (push) => {
    const res = git(cwd, ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), alias], { allowFail: true, bytes: true });
    if (!res.ok || !res.out.length) throw refuse(`configure the ${alias} remote with readable fetch and push destinations`);
    const text = res.out.toString('utf8');
    // Invalid bytes and literal U+FFFD must never become an identity for a different path.
    if (hasReplacement(text)) throw refuse(`${alias} has an ambiguous Git URL (invalid UTF-8 or a replacement character)`);
    const values = text.replace(/\n$/, '').split('\n');
    if (values.length > ((push && count('pushurl')) || count('url'))) throw refuse(`${alias} has ambiguous rewritten Git URLs`);
    return values.map((url) => resolve(url, alias));
  };
  return { fetch: urls(false), push: urls(true) };
}

// The Git view hb gives the Archon process of one launch (workflowBaseView in src/archon-gitconfig.mjs) redirects origin to
// the private remote until the run branch exists, and the run's steps inherit it. Its folder lies in the repository's own
// Git folder, so its place shows that hb made it. Besides the redirect it holds exactly these settings.
export const runViewRoot = (project) => path.join(commonDir(project), 'hb');
export const RUN_VIEW_FOLDER = 'hb-view-';
export const RUN_VIEW_FILE = 'view.gitconfig';
// Origin follows no tags, prunes nothing and keeps its HEAD ref, so Archon's fetch writes only the base's tracking ref.
export const RUN_VIEW_SETTINGS = [['remote.origin.tagOpt', '--no-tags'], ['remote.origin.prune', 'false'], ['remote.origin.pruneTags', 'false'], ['remote.origin.followRemoteHEAD', 'never']];

// The environment entries that put hb's own redirect out of force: each include of it gets a key Git does not use. Every
// other setting in the environment, another redirect included, stays. A view that is already gone needs none.
function withoutRunView(primary, git, env) {
  const own = (file) => {
    const found = path.isAbsolute(file) && real(file);
    if (!found || path.basename(found) !== RUN_VIEW_FILE) return false;
    const dir = path.dirname(found);
    if (!path.basename(dir).startsWith(RUN_VIEW_FOLDER) || !sameDirectory(path.dirname(dir), real(runViewRoot(primary)))) return false;
    const held = git(primary, ['config', '--file', found, '--no-includes', '--null', '--list'], { allowFail: true, raw: true, env: quietRouteTrace });
    const [redirect, ...rest] = held.out.split('\0').filter(Boolean);
    return held.ok && /^url\..+\.insteadof\n/.test(redirect) && rest.join('\0') === RUN_VIEW_SETTINGS.map(([key, value]) => `${key.toLowerCase()}\n${value}`).join('\0');
  };
  const off = {};
  for (let i = 0; i < (Number(env.GIT_CONFIG_COUNT) || 0); i++) {
    if (/^includeIf\.gitdir:.+\.path$/.test(env[`GIT_CONFIG_KEY_${i}`]) && own(env[`GIT_CONFIG_VALUE_${i}`] ?? '')) off[`GIT_CONFIG_KEY_${i}`] = 'hb.unusedView';
  }
  return off;
}

// `env` is the environment `git` runs with.
export function resolveWorkflowRoute(project, { primary, checkout, alias }, git, env = process.env) {
  if (alias === 'origin') return boundRoute(originRoute);
  const direct = withoutRunView(primary, git, env);
  const routeGit = remembered((cwd, args, options) => git(cwd, args, { ...options, env: { ...quietRouteTrace, ...direct, ...options?.env } }));
  const verify = (cwd) => {
    const endpoints = new Map();
    const resolve = (url, name) => {
      if (!endpoints.has(url)) endpoints.set(url, endpoint(cwd, url, routeGit, name));
      return endpoints.get(url);
    };
    const { fetch, push } = configured(cwd, alias, routeGit, resolve);
    if (fetch.length !== 1 || push.length !== 1 || fetch[0].identity !== push[0].identity) throw refuse(`${alias} must have one fetch and one push destination for the same repository`);
    const origin = configured(cwd, 'origin', routeGit, resolve);
    if ([...origin.fetch, ...origin.push].some((other) => other.repository === fetch[0].repository
      || (other.hosted && fetch[0].hosted && other.repository.toLowerCase() === fetch[0].repository.toLowerCase()))) {
      throw refuse(`${alias} must be distinct from origin's fetch and push destinations`);
    }
    return { fetch: fetch[0], push: push[0] };
  };
  const expected = verify(primary).fetch;
  const check = (cwd) => {
    const actual = verify(cwd);
    if (actual.fetch.identity !== expected.identity) throw refuse(`${alias} resolves to a different repository in this Git invocation`);
    return actual;
  };
  if (project !== primary) check(project);
  if (checkout !== project && checkout !== primary) check(checkout);
  const key = hash(`${alias}\0${expected.identity}`);
  const prefix = `refs/hb/workflow/${key}`;
  return boundRoute({
    alias, key, primary, prefix,
    ref: (branch) => `${prefix}/${branch}`,
    branch: `hb/ledger/${key}`,
    detail: () => `Git did not complete the request to ${alias}; check its access and repository hooks`,
    // The verified fetch URL, for an invocation-local Git view (src/archon-gitconfig.mjs). Never written to evidence.
    fetchUrl: (cwd) => check(cwd).fetch.url,
    matchesReadOnly: (cwd, value) => {
      try { return endpoint(cwd, value, routeGit, alias).repository === expected.repository; } catch { return false; }
    },
    run(transfer, cwd, args, refs) {
      const actual = check(cwd);
      const selected = args[0] === 'push' ? actual.push : actual.fetch;
      // A one-use alias and explicit pushurl make Git's rewrite a single substitution. A change to the configured
      // remote after validation cannot change this command's destination, and pushInsteadOf never applies to it.
      const alias = `hb-bound-${randomBytes(16).toString('hex')}`;
      const token = `${alias}:`;
      // Supply the destination via the environment so credentials stay out of argv and diagnostics.
      const settings = [
        [`url.${selected.url}.insteadOf`, token],
        [`remote.${alias}.url`, token],
        [`remote.${alias}.pushurl`, token],
        [`remote.${alias}.fetch`, `+refs/heads/*:${prefix}/*`],
      ];
      if (selected.hosted && /^https?:/i.test(selected.url)) {
        settings.push(['http.followRedirects', 'false'], [`http.${selected.url}.followRedirects`, 'false']);
      }
      try {
        const isolated = args[0] === 'push' ? ['--recurse-submodules=no', '--no-follow-tags']
          : args[0] === 'fetch' ? ['--recurse-submodules=no', '--no-tags', '--no-prune-tags'] : [];
        const env = selected.hosted ? quietHostedTrace : quietRouteTrace;
        return settled(transfer(cwd, [...args, ...isolated, alias, ...refs], { allowFail: true, config: settings, env }));
      } catch { throw refuse(`Git could not run the bound request to ${this.alias}`); }
    },
  });
}
