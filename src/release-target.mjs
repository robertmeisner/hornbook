// The last locally observed task base and the checkout's activation are independent evidence.
import { bashQuote, powershellQuote } from '../components/backlog/lib/git-objects.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { STATE_DIRS, stateRel } from './names.mjs';
import { run } from './util.mjs';

// The workflow route of a run (DH-1073): origin, or the verified private remote. Its key is opaque, a hash of the alias
// and the endpoint identity, so launch evidence binds the destination without holding a URL or a credential.
export const runRoute = (project) => resolveWorkflowRoute(project, workflowConfig(project, routeGit), routeGit);

export function routeOf(project) {
  try {
    const config = workflowConfig(project, routeGit);
    if (config.manifestError) return { error: config.manifestError.message };
    return { route: resolveWorkflowRoute(project, config, routeGit) };
  } catch (e) { return { error: e.message }; }
}

// Even a blob read in a partial clone can otherwise start a fetch.
export const localGit = (project) => (...args) => run('git', args, {
  cwd: project, allowFail: true, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' },
});

function json(git, spec) {
  const blob = git('cat-file', 'blob', spec);
  try { return blob.ok && !blob.stdout.includes('\uFFFD') ? JSON.parse(blob.stdout) : null; } catch { return null; }
}

export function ledgerBranch(project, route, omitted = null, settings) {
  const git = localGit(project);
  if (settings === undefined) settings = json(git, `${route.ref('hb/backlog')}:hb.json`);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  if (!Object.hasOwn(settings, 'integration')) return omitted;
  const branch = settings.integration;
  return typeof branch === 'string' && !branch.includes('\0') &&
    git('check-ref-format', `refs/heads/${branch}`).ok ? branch : null;
}

const releaseId = (value) => typeof value === 'string' && value.trim() && !/[\\/\p{Cc}]/u.test(value) ? value : null;
const line = (result) => result.ok ? result.stdout.replace(/\r?\n$/, '') : '';
const tipOf = (git, ref) => line(git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)) || null;

// Pin both reads to one commit. A missing or unreadable activation cannot certify its ledger.
function records(git, tip) {
  const paths = STATE_DIRS.flatMap((dir) => ['active.json', 'ledger.json'].map((f) => `${dir}/${f}`));
  const tree = git('ls-tree', '--full-tree', tip, '--', ...paths);
  if (!tree.ok) return { unavailable: 'an unreadable release tree' };
  const entries = new Map(tree.stdout.trimEnd().split('\n').map((line) => {
    const [object, file] = line.split('\t');
    return [file, object];
  }));
  function read(file) {
    const entry = STATE_DIRS.map((dir) => entries.get(`${dir}/${file}.json`)).find(Boolean);
    const blob = /^100(?:644|755) blob ([a-f0-9]+)$/.exec(entry)?.[1];
    return blob ? releaseId(json(git, blob)?.release) : null;
  }
  const release = read('ledger'), active = read('active');
  const unavailable = !release ? 'no ledger or unreadable release' : !active ? 'activation unknown'
    : active !== release ? `ledger and activation (${active}) disagree` : null;
  return { release, active, unavailable };
}

// Older installations may still have a useful origin ref. It never substitutes for the ledger target.
function fallback(git, defaultBranch, remote = 'origin') {
  const refs = git('for-each-ref', '--format=%(refname:strip=3)', `refs/remotes/${remote}`).stdout.split(/\r?\n/).filter((r) => r && r !== 'HEAD');
  if (!refs.length) return { unavailable: git('remote', 'get-url', remote).ok
    ? `integration unknown: ${remote} is configured but none of its branches is fetched; run git fetch ${remote}`
    : 'no git remote: worktree runs need one (or --no-worktree)' };
  const upstream = git('rev-parse', '--symbolic-full-name', '@{upstream}').stdout.trim();
  const branch = [defaultBranch, 'main', upstream.replace(`refs/remotes/${remote}/`, '')].find((r) => refs.includes(r)) ?? (refs.length === 1 ? refs[0] : null);
  const tip = branch && tipOf(git, `refs/remotes/${remote}/${branch}`);
  return tip ? { fallback: { name: `${remote}/${branch}`, tip, ...records(git, tip) } } : {};
}

export function targetBranch(project, route, settings) {
  const setting = ledgerBranch(project, route, 'main', settings);
  return setting?.startsWith('-') || setting === 'HEAD' ? null : setting;
}

// `backlog: false` is a project without the backlog component (DH-3080): no ledger names its branch and none ever will, so the
// branch runs start from is the target itself.
export function releaseTarget(project, route = routeOf(project).route, { backlog = true } = {}) {
  if (!route) return { unavailable: 'workflow route unavailable' };
  const git = localGit(project);
  const remote = route.alias;
  const head = line(git('symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`));
  const prefix = `refs/remotes/${remote}/`;
  const defaultBranch = head.startsWith(prefix) && tipOf(git, head) ? head.slice(prefix.length) : null;
  const branch = targetBranch(project, route);
  const target = { remote, defaultBranch, branch, cached: true };
  const only = !branch && !backlog && fallback(git, defaultBranch, remote).fallback;
  if (only) return { ...target, branch: only.name.slice(remote.length + 1), ref: `refs/remotes/${only.name}`, ...only };
  if (!branch) return { ...target, unavailable: `${remote} integration branch is unavailable; inspect the ledger`,
    ...(!route.key && fallback(git, defaultBranch)) };
  const ref = route.ref(branch), name = `${remote}/${branch}`;
  return { ...target, ref, name, ...releaseAtRef(git, ref) };
}

function releaseAtRef(git, ref) {
  const tip = tipOf(git, ref);
  return { tip, ...(tip ? records(git, tip) : { unavailable: 'no readable tracking ref' }) };
}

// Preview the exact route and branch the checks reached. A private run may already have pinned its tip.
// Only a groom can proceed on a tracking ref after a failed fetch. A confirmed missing branch has no source.
export function taskSourceLines(project, active, { route, branch, target, baseline, fetched, tip }) {
  const name = `${route.alias}/${branch}`;
  const label = target ? 'build' : 'groom';
  const claim = target ? `, target ${route.alias}/${target}, claim baseline ${baseline ?? 'unavailable'}` : '';
  const cached = !target && !!fetched?.error;
  const ref = fetched?.ref ?? (cached && route.ref(branch));
  const evidence = ref && tip !== null ? releaseAtRef(localGit(project), tip ?? ref) : {};
  const where = evidence.tip ? ` at ${evidence.tip.slice(0, 10)}` : '';
  const state = evidence.tip ? (cached ? 'cached, fetch failed' : 'verified ref')
    : cached ? 'fetch failed' : 'ref unavailable';
  const details = [state, evidence.unavailable].filter(Boolean).join(', ');
  const lines = [`${label} source: ${name}${where}, release ${evidence.release ?? 'unavailable'} (${details})${claim}`];
  if (cached) lines.push(`Verify ${name} when the remote is reachable and retry preflight.`);
  else if (!target && evidence.release && evidence.release !== active) {
    lines.push(`Launch requires active release ${active}. Use a matching checkout or ask the coordinator to save only the intended activation on ${name}.`);
  }
  return lines;
}

// The printed command that fetches one branch into the ref hb reads it from, in the quoting of each shell where they differ.
export function fetchCommand(remote, branch, ref) {
  const spec = `refs/heads/${branch}:${ref}`;
  const bash = `git fetch ${remote} ${bashQuote(spec)}`, ps = `git fetch ${remote} ${powershellQuote(spec)}`;
  return bash === ps ? bash : `Bash: ${bash}; PowerShell: ${ps}`;
}

export function verifyTarget(target) {
  if (!target.remote) return 'verify the workflow remote with hb doctor --all';
  if (!target.tip && target.name && target.remote === 'origin') return fetchCommand('origin', target.branch, target.ref);
  return `verify ${target.name ?? target.remote} with hb task list and hb brief`;
}

function contains(git, commit, tip) {
  if (!commit || !tip) return null;
  const result = git('merge-base', '--is-ancestor', commit, tip);
  if (result.ok) return true;
  return result.status === 1 && !shallow(git) ? false : null;
}

function activationCommit(git) {
  const [commit, parent] = line(git('log', '-1', '--format=%H %P', 'HEAD', '--', ...STATE_DIRS.map((dir) => `${dir}/active.json`))).split(' ');
  if (!commit) return null;
  if (parent) return commit;
  // Git log also presents shallow boundaries as roots. Only a real root has no parent in the stored commit.
  const raw = git('cat-file', 'commit', commit);
  return raw.ok && /^tree [0-9a-f]+\n(?!parent )/.test(raw.stdout) ? commit : null;
}

const shallow = (git) => line(git('rev-parse', '--is-shallow-repository')) !== 'false';

// `next` is null when the target branch holds this activation. `short` marks a clone whose history ends before it can tell.
export function releaseComparison(project, id, route = routeOf(project).route, options) {
  const git = localGit(project);
  const head = git('symbolic-ref', '--quiet', 'HEAD');
  const branch = line(head).replace(/^refs\/heads\//, '') || null;
  const [up, remote] = branch ? line(git('for-each-ref', '--format=%(upstream)%00%(upstream:remotename)', line(head))).split('\0') : [];
  const upstream = up ? up.replace(/^refs\/(remotes|heads)\//, '') : null;
  const localUpstream = remote === '.';
  const privateWork = route?.key && branch;
  const pushBranch = privateWork ? `${route.alias}/${branch}` : localUpstream ? null : upstream;
  const pushRef = privateWork ? route.ref(branch) : localUpstream ? null : up;
  const path = stateRel(project, 'active.json');
  const status = git('status', '--porcelain', '--', path);
  const saved = releaseId(json(git, `HEAD:${path}`)?.release);
  const committed = !status.ok || (!saved && !status.stdout.trim()) ? null : saved === id && !status.stdout.trim();
  const activation = saved && activationCommit(git);
  const target = releaseTarget(project, route, options);
  const pushTip = !route || !pushRef ? null : pushRef === target.ref ? target.tip : tipOf(git, pushRef);
  const reached = contains(git, activation, pushTip);
  const pushed = !pushRef && !upstream ? 'no upstream' : reached === null ? 'unknown' : reached ? 'pushed' : 'not pushed';
  target.containsActivation = pushTip === target.tip ? reached : contains(git, activation, target.tip);
  const short = Boolean(route && (target.unavailable || target.containsActivation === null) && git('rev-parse', '--is-inside-work-tree').ok && shallow(git));
  const next = short ? `this clone holds only part of the history, so its release cannot be compared: run git fetch --unshallow ${route.alias} "+refs/heads/*:${route.ref('*')}"`
    : target.unavailable ? verifyTarget(target)
    : !committed || !target.containsActivation || target.release !== id
      ? `ask the coordinator to compare the activation with ${target.name} before updating it` : null;
  return { id, branch, detached: head.status === 1, upstream, localUpstream, pushBranch, pushTip, committed, saved, activation, pushed, target, next, ...(short && { short }) };
}

// `setup` is the one step a setup that was never pushed still needs (src/setup-saved.mjs); nothing else matters before it.
export function comparisonLine({ setup, id, branch, detached, upstream, localUpstream, pushBranch, committed, saved, pushed, target, next }) {
  if (setup) return `next: ${setup.line}`;
  const here = branch ?? (detached ? 'detached HEAD' : 'branch unknown');
  const state = committed === null ? 'commit unknown' : committed ? 'committed' : 'uncommitted';
  const work = `${here} ${id} (${state}`;
  const up = localUpstream ? `, local upstream ${upstream}` : upstream && (!saved || upstream !== pushBranch) ? `, upstream ${upstream}` : '';
  const stateOfPush = pushed === 'unknown' ? 'push unknown' : pushed;
  const push = saved ? `, ${committed ? '' : `last saved ${saved} `}${stateOfPush}${pushBranch ? ` on ${pushBranch}` : ''}` : '';
  if (!next && pushed === 'pushed' && pushBranch === target.name && !up && (!target.defaultBranch || target.defaultBranch === target.branch)) {
    return `${work}, pushed). Default task has the same release on ${target.name} (cached ${target.tip.slice(0, 10)})`;
  }
  const base = target.name ? `${target.name} ${target.release ?? 'unknown'}${target.tip ? ` at ${target.tip.slice(0, 10)}` : ''}` : '';
  const reason = target.unavailable ?? (target.containsActivation === false ? 'activation absent' : target.containsActivation === null ? 'activation ancestry unknown' : '');
  const head = target.defaultBranch && target.defaultBranch !== target.branch ? `, remote default ${target.remote}/${target.defaultBranch}` : '';
  return `${work}${up}${push}). Default task (cached) ${base}${base && reason ? ', ' : ''}${reason}${head}${next ? `. Next: ${next}` : ''}`;
}
