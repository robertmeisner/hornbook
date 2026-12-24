// The active release folder taken back from this copy's own history (DH-2853). After a rollback the manifest and the lock
// describe the newer release, so no rebuild gives the active one; the integration branch still holds its folder from the
// commit that saved it. Only history this copy already has is read, and only the content active.json records is kept.
import fs from 'node:fs';
import { git as routeGit } from '../components/backlog/lib/ledger.mjs';
import { resolveWorkflowRoute, workflowConfig } from '../components/backlog/lib/remotes.mjs';
import { routeIntegration } from './app-worktrees.mjs';
import { manifestName } from './names.mjs';
import { readRelease } from './project.mjs';
import { restoreRelease } from './release-restore.mjs';
import { integrationBranch } from './session.mjs';
import { git } from './util.mjs';

// A partial clone would otherwise ask its remote for each file it lacks.
const offline = () => ({ ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' });

// The release folder as active.json records it; an altered release.json can be no JSON at all.
const recorded = (project, active) => { try { return readRelease(project, active.release).release?.content === active.content; } catch { return false; } };

// Returns { restored: true }, or { reasons, alias }: why no history gave the release, and the remote that holds the rest.
export function restoreActiveRelease(project, active) {
  let route;
  try { route = resolveWorkflowRoute(project, workflowConfig(project, routeGit), routeGit); }
  catch (e) { return { reasons: [`the project's workflow remote could not be read: ${e.message}`], alias: null }; }
  // The branch the ledger names, then the main worktree's: a new clone has not fetched the ledger yet.
  const branches = [routeIntegration(project, route), integrationBranch(project)].filter(Boolean);
  // A new clone of a private remote has only Git's ordinary tracking refs, not hb's own.
  const refs = [...new Set(branches.flatMap((branch) => [route.ref(branch), `refs/remotes/${route.alias}/${branch}`]))];
  const reasons = [];
  for (const ref of refs.length ? refs : [null]) {
    const copy = restoreRelease(project, active.release, () => ref, { env: offline() });
    // Read in any case: another command may have put the folder back meanwhile.
    if (recorded(project, active)) return { restored: true };
    if (copy.dir) fs.rmSync(copy.dir, { recursive: true, force: true });
    reasons.push(copy.dir ? `the copy in commit ${copy.commit.slice(0, 12)} is not the content that active.json records, so it was removed again` : copy.reason);
  }
  return { reasons, alias: route.alias };
}

// What a person reads when neither way gave the release back.
export function recoveryFailure(project, active, rebuild, { reasons, alias }) {
  const shallow = git(project, 'rev-parse', '--is-shallow-repository');
  const fetch = !shallow.ok || !alias ? null
    : shallow.stdout.trim() === 'true' ? `this clone holds only part of the history: run \`git fetch --unshallow ${alias}\`, then this command again`
      : `if this copy lacks newer commits, run \`git fetch ${alias}\`, then this command again`;
  const apply = `${fetch ? 'or ' : ''}run \`hb apply --as <host>:<name> --ignore-unreadable-runs\` to take the release ${manifestName(project)} describes; after a rollback this gives up the rollback. Without the folder hb cannot list the runs in progress, so first make sure that none is going in this copy`;
  return `active release ${active.release} is missing and could not be put back. From the manifest and the lock: ${rebuild}. From the history: ${reasons.join('; ')}. What helps: ${[fetch, apply].filter(Boolean).join('; ')}`;
}
