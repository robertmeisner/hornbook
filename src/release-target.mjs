// The last locally observed task base and the checkout's activation are independent evidence.
import { bashQuote, powershellQuote } from '../components/backlog/lib/git-objects.mjs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { STATE_DIRS, stateRel } from './names.mjs';
import { run } from './util.mjs';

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
  try { return blob.ok ? JSON.parse(blob.stdout) : null; } catch { return null; }
}

export function ledgerBranch(project, route, omitted = null) {
  const git = localGit(project);
  const settings = json(git, `${route.ref('hb/backlog')}:hb.json`);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  if (!Object.hasOwn(settings, 'integration')) return omitted;
  const branch = settings.integration;
  return typeof branch === 'string' && !branch.startsWith('-') && !branch.includes('\0') &&
    git('check-ref-format', `refs/heads/${branch}`).ok ? branch : null;
}

const releaseId = (value) => typeof value === 'string' && /^[\w+-][\w.+-]*$/.test(value) ? value : null;
const tipOf = (git, ref) => git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`).stdout.trim() || null;

// Pin both reads to one commit. A missing or unreadable activation cannot certify its ledger.
function records(git, tip) {
  const paths = STATE_DIRS.flatMap((dir) => ['active.json', 'ledger.json'].map((f) => `${dir}/${f}`));
  const tree = git('ls-tree', '--full-tree', tip, '--', ...paths);
  if (!tree.ok) return { unavailable: 'release tree unreadable' };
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
function fallback(git, defaultBranch) {
  const refs = git('for-each-ref', '--format=%(refname:strip=3)', 'refs/remotes/origin').stdout.split(/\r?\n/).filter((r) => r && r !== 'HEAD');
  if (!refs.length) return { unavailable: git('remote', 'get-url', 'origin').ok
    ? 'integration unknown: origin is configured but none of its branches is fetched; run git fetch origin'
    : 'no git remote: worktree runs need one (or --no-worktree)' };
  const upstream = git('rev-parse', '--symbolic-full-name', '@{upstream}').stdout.trim();
  const branch = [defaultBranch, 'main', upstream.replace(/^refs\/remotes\/origin\//, '')].find((r) => refs.includes(r)) ?? (refs.length === 1 ? refs[0] : null);
  const tip = branch && tipOf(git, `refs/remotes/origin/${branch}`);
  return tip ? { fallback: { name: `origin/${branch}`, tip, ...records(git, tip) } } : {};
}

export function releaseTarget(project, route = routeOf(project).route) {
  if (!route) return { unavailable: 'workflow route unavailable' };
  const git = localGit(project);
  const remote = route.alias;
  const head = git('symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`).stdout.trim();
  const prefix = `refs/remotes/${remote}/`;
  const defaultBranch = head.startsWith(prefix) && tipOf(git, head) ? head.slice(prefix.length) : null;
  const branch = ledgerBranch(project, route, 'main');
  const target = { remote, defaultBranch, branch, cached: true };
  if (!branch) return { ...target, unavailable: `${remote} integration branch is unavailable; inspect the ledger`,
    ...(!route.key && fallback(git, defaultBranch)) };
  const ref = route.ref(branch), name = `${remote}/${branch}`;
  const tip = tipOf(git, ref);
  return { ...target, ref, name, tip, ...(tip ? records(git, tip) : { unavailable: 'tracking ref unavailable' }) };
}

export function verifyTarget(target) {
  if (!target.remote) return 'verify the workflow remote with hb doctor';
  if (!target.tip && target.name && target.remote === 'origin') {
    const ref = `refs/heads/${target.branch}:${target.ref}`;
    const command = (quote) => `git fetch origin ${quote(ref)}`;
    const bash = command(bashQuote), ps = command(powershellQuote);
    return bash === ps ? bash : `Bash: ${bash}; PowerShell: ${ps}`;
  }
  return `verify ${target.name ?? target.remote} with hb task list and hb brief`;
}

function contains(git, commit, tip) {
  if (!commit || !tip) return null;
  const result = git('merge-base', '--is-ancestor', commit, tip);
  return result.ok ? true : result.status === 1 ? false : null;
}

export function releaseComparison(project, id, route = routeOf(project).route) {
  const git = localGit(project);
  const branch = git('symbolic-ref', '--quiet', 'HEAD').stdout.trim().replace(/^refs\/heads\//, '') || null;
  const up = branch && git('rev-parse', '--symbolic-full-name', '@{upstream}');
  const upstream = up?.ok ? up.stdout.trim().replace(/^refs\/(remotes|heads)\//, '') : null;
  const privateWork = route?.key && branch;
  const pushBranch = privateWork ? `${route.alias}/${branch}` : upstream;
  const pushRef = privateWork ? route.ref(branch) : upstream && up.stdout.trim();
  const path = stateRel(project, 'active.json');
  const status = git('status', '--porcelain', '--', path);
  const saved = releaseId(json(git, `HEAD:${path}`)?.release);
  const committed = status.ok && !status.stdout.trim() && saved === id;
  const activation = saved && git('log', '-1', '--format=%H', 'HEAD', '--', ...STATE_DIRS.map((dir) => `${dir}/active.json`)).stdout.trim() || null;
  const target = releaseTarget(project, route);
  const pushTip = pushRef === target.ref ? target.tip : pushRef && tipOf(git, pushRef);
  const reached = contains(git, activation, pushTip);
  const pushed = !pushTip ? 'no upstream' : reached === null ? 'unknown' : reached ? 'pushed' : 'not pushed';
  target.containsActivation = pushTip === target.tip ? reached : contains(git, activation, target.tip);
  const next = target.unavailable ? verifyTarget(target)
    : !committed || !target.containsActivation || target.release !== id
      ? `ask the coordinator to compare the activation with ${target.name} before updating it` : null;
  return { id, branch, upstream, pushBranch, committed, saved, activation, pushed, target, next };
}

export function comparisonLine({ id, branch, upstream, pushBranch, committed, saved, pushed, target, next }) {
  const work = `${branch ?? 'detached HEAD'} ${id} (${committed ? 'committed' : 'uncommitted'}`;
  const up = upstream && upstream !== pushBranch ? `, upstream ${upstream}` : '';
  const push = saved ? `, ${committed ? '' : `last saved ${saved} `}${pushed}${pushBranch ? ` on ${pushBranch}` : ''}` : '';
  const base = target.name ? `${target.name} ${target.release ?? 'unknown'}${target.tip ? ` at ${target.tip.slice(0, 10)}` : ''}` : '';
  const reason = target.unavailable ?? (target.containsActivation === false ? 'activation absent' : target.containsActivation === null ? 'activation ancestry unknown' : '');
  const head = target.defaultBranch && target.defaultBranch !== target.branch ? `, remote default ${target.remote}/${target.defaultBranch}` : '';
  return `${work}${up}${push}); default task (cached) ${base}${base && reason ? ', ' : ''}${reason}${head}${next ? `. Next: ${next}` : ''}`;
}
