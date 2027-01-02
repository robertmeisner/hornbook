// The active release folder taken back from this copy's own history (DH-2853). After a rollback the manifest and the lock
// describe the newer release, so no rebuild gives the active one; the integration branch still holds its folder from the
// commit that saved it. Only history this copy already has is read, and only the content active.json records is kept.
import fs from 'node:fs';
import { manifestName } from './names.mjs';
import { proveRelease } from './project.mjs';
import { releaseRefs, restoreRelease } from './release-restore.mjs';
import { releaseDamage } from './release-damage.mjs';
import { git } from './util.mjs';

// Whether `dir` holds the release as active.json records it; an altered release.json can be no JSON at all.
export const recorded = (dir, active) => { try { return proveRelease(dir).release?.content === active.content; } catch { return false; } };

// Writes the folder to `target`. Returns { restored: true }, or { reasons, alias }: why no history gave the release, and the remote that holds the rest.
export function restoreActiveRelease(project, active, target) {
  let route;
  try { route = releaseRefs(project, { active: true }); }
  catch (e) { return { reasons: [`the project's workflow remote could not be read: ${e.message}`], alias: null }; }
  const { refs } = route;
  let missingFiles = !!route.missingFiles;
  const reasons = route.error ? [route.error] : [];
  for (const ref of refs.length || route.error ? refs : [null]) {
    const copy = restoreRelease(project, active.release, () => ref, target);
    // Read in any case: another command may have put the folder back meanwhile.
    if (recorded(target, active)) return { restored: true };
    if (copy.dir) fs.rmSync(copy.dir, { recursive: true, force: true });
    missingFiles ||= copy.kind === 'files';
    reasons.push(copy.dir ? `the copy in commit ${copy.commit.slice(0, 12)} is not the content that active.json records, so it was removed again` : copy.reason);
  }
  return { reasons, alias: route.alias, missingFiles };
}

// What a person reads when neither way gave the release back.
export function recoveryFailure(project, active, rebuild, { reasons, alias, missingFiles }, state = 'missing') {
  const shallow = git(project, 'rev-parse', '--is-shallow-repository');
  const fetch = !shallow.ok || !alias ? null
    : missingFiles ? `run \`git fetch --refetch --no-filter ${alias}\`, then this command again`
    : shallow.stdout.trim() === 'true' ? `this clone holds only part of the history: run \`git fetch --unshallow ${alias}\`, then this command again`
      : `if this copy lacks newer commits, run \`git fetch ${alias}\`, then this command again`;
  const repair = state === 'not whole' && releaseDamage(project)?.step;
  const apply = repair || `${fetch ? 'or ' : ''}run \`hb apply --as <host>:<name> --ignore-unreadable-runs\` to take the release ${manifestName(project)} describes; after a rollback this gives up the rollback. Without the folder hb cannot list the runs in progress, so first make sure that none is going in this copy`;
  return `active release ${active.release} is ${state} and could not be put back. From the manifest and the lock: ${rebuild}. From the history: ${reasons.join('; ')}. What helps: ${[fetch, apply].filter(Boolean).join('; ')}`;
}
