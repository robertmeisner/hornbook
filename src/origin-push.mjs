// DH-2683: in a clone whose project keeps its workflow on a private remote, a push to the public origin by name leads
// nowhere, so a hasty `git push` publishes nothing. hb sets remote.origin.pushurl to an address of its own, takes only
// that address away again, and never prints the address of origin.
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { manifestPath } from './names.mjs';
import { exists, git } from './util.mjs';

// .invalid never resolves (RFC 2606). Git shows the address in its error. Later releases must recognise it: never change it.
const ADDRESS = 'https://only-the-owner-publishes-to-origin.invalid/hb-guide/origin-push.md';
const KEY = 'remote.origin.pushurl';
const GUIDE = 'docs/guide/origin-push.md';
const PUBLISH = 'git push "$(git remote get-url origin)" <commit>:refs/heads/<branch>';

// 'off' when a push to origin leads to hb's address only, 'other' when the clone has a push address hb did not set or a
// URL rewrite that changes hb's, 'unset' when it has none, null without an origin.
function pushState(project) {
  const push = git(project, 'remote', 'get-url', '--push', '--all', 'origin');
  if (!push.ok) return null;
  if (push.stdout.trim() === ADDRESS) return 'off';
  return git(project, 'config', '--get-all', KEY).status === 1 ? 'unset' : 'other';
}

export const originPushOff = (project) => pushState(project) === 'off';

const removeAddress = (project) => git(project, 'config', '--local', '--unset-all', KEY, `^${ADDRESS.replaceAll('.', '\\.')}$`);

// The project's route, or null when its manifest is missing or cannot be read: that says nothing about the route.
function routeConfig(project) {
  const config = workflowConfig(project, routeGit);
  return config.manifestError || !exists(manifestPath(config.primary)) ? null : config;
}

// Part of the local setup. A Git setting that cannot be read or written (a sandbox) never stops the command.
export function syncOriginPush(project) {
  try {
    const config = routeConfig(project);
    if (!config) return;
    if (config.alias === 'origin') { removeAddress(project); return; }
    resolveWorkflowRoute(project, config, routeGit);
    if (pushState(project) !== 'unset' || !git(project, 'config', '--local', KEY, ADDRESS).ok) return;
    console.error(`pushing to origin is now off in this clone: push your work with git push ${config.alias} <branch>; the owner publishes with ${PUBLISH} (${GUIDE})`);
  } catch { /* a private remote this clone lacks, or cannot resolve, changes nothing */ }
}

// The worktrees share the setting, so only the root of the primary checkout takes it away.
export function removeOriginPush(project) {
  const [gitDir, common, prefix] = git(project, 'rev-parse', '--git-dir', '--git-common-dir', '--show-prefix').stdout.split(/\r?\n/);
  if (gitDir && gitDir === common && prefix === '') removeAddress(project);
}

// Doctor's facts on a private route: { state, alias }, where 'unresolved' is an unset address in a clone whose private
// remote is missing or cannot be used; null on the default route, without an origin or when the manifest cannot be read.
export function originPushStatus(project) {
  try {
    const config = routeConfig(project);
    const state = config && config.alias !== 'origin' && pushState(project);
    if (!state) return null;
    const { alias } = config;
    if (state !== 'unset') return { state, alias };
    try { resolveWorkflowRoute(project, config, routeGit); } catch { return { state: 'unresolved', alias }; }
    return { state, alias };
  } catch { return null; }
}

export function originPushLine({ state, alias }) {
  const open = 'origin: pushing to origin is not off in this clone';
  return {
    off: `origin: pushing to origin is off in this clone; push your work with git push ${alias} <branch>; the owner publishes as ${GUIDE} says`,
    unset: `${open}, so a git push there publishes your work; run hb sync to turn it off (${GUIDE})`,
    unresolved: `${open}: its private remote ${alias} is missing or cannot be used; add or correct it, then run hb sync (${GUIDE})`,
    other: `${open}: it has its own push address or URL rewrite for origin, which hb leaves as it is (${GUIDE})`,
  }[state];
}
