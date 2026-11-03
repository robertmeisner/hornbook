import { buildRelease, builderIdentity, lockProject } from './build.mjs';
import { install, readActive } from './project.mjs';
import { validateRelease } from './validate.mjs';

// One step from "is there anything newer?" to an activated, validated release. Nothing is activated
// unless validation passes, and the previous release stays one `hb rollback` away.
export async function upgrade(project, { only = [], bump = 'minor', activateNow = true, validate = validateRelease } = {}) {
  const active = readActive(project);
  const { diff, lock } = await lockProject(project, { refresh: true, only });
  const builder = builderIdentity();
  // Compare with what the active release was built from, not with the lock file, which a failed upgrade may have advanced.
  if (active.release && lock.fingerprint === active.lockFingerprint && active.builder?.fingerprint === builder.fingerprint) {
    return { upToDate: true, active: active.release, message: 'nothing newer: pins and the builder are unchanged' };
  }
  const built = await buildRelease(project, { bump });
  const validation = validate(built.dir);
  const failed = validation.results?.filter((r) => !r.ok) ?? [];
  if (!validation.ok) {
    return { release: built.id, lockDiff: diff, activated: false, failed, message: `${built.id} failed validation; nothing was activated, ${active.release ?? 'no release'} stays active` };
  }
  const result = install(project, built.dir, { activateNow });
  return {
    release: built.id, lockDiff: diff, activated: activateNow, previous: active.release ?? null, written: result.written,
    message: activateNow
      ? `${built.id} is active. Review the changes, commit and push them; hb rollback returns to ${active.release ?? 'nothing'}.`
      : `${built.id} is installed but not active; hb activate ${built.id} switches to it.`,
  };
}
