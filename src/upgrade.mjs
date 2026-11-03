import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildRelease, lockProject } from './build.mjs';
import { LOCK, MANIFEST } from './manifest.mjs';
import { install, readActive } from './project.mjs';
import { exists } from './util.mjs';
import { validateRelease } from './validate.mjs';

// One step from "is there anything newer?" to an activated, validated release. Nothing is activated
// unless validation passes, a failed upgrade leaves harness.json and the lock as they were, and the
// previous release stays one `hb rollback` away.
export async function upgrade(project, { only = [], bump = 'minor', activateNow = true, validate = validateRelease } = {}) {
  const active = readActive(project);
  const saved = Object.fromEntries([MANIFEST, LOCK].map((f) => [f, exists(path.join(project, f)) ? fs.readFileSync(path.join(project, f)) : null]));
  const restore = () => { for (const [f, data] of Object.entries(saved)) if (data) fs.writeFileSync(path.join(project, f), data); else fs.rmSync(path.join(project, f), { force: true }); };
  try {
    const { diff } = await lockProject(project, { refresh: true, only });
    // Up to date means a release built now, under the active version number, would hold exactly the active content.
    // This also catches edits to checks, policy and settings in harness.json, which change no pin.
    if (active.release) {
      const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-upgrade-'));
      try {
        const probe = await buildRelease(project, { outDir: probeDir, recovery: true });
        const content = JSON.parse(fs.readFileSync(path.join(probe.dir, 'release.json'), 'utf8')).content;
        if (probe.id === active.release && content === active.content) {
          restore();
          return { upToDate: true, active: active.release, message: 'nothing newer: a release built now would match the active one' };
        }
      } finally { fs.rmSync(probeDir, { recursive: true, force: true }); }
    }
    const built = await buildRelease(project, { bump });
    const validation = validate(built.dir);
    const failed = validation.results?.filter((r) => !r.ok) ?? [];
    if (!validation.ok) {
      restore();
      return { release: built.id, lockDiff: diff, activated: false, failed,
        message: `${built.id} failed validation; nothing was activated, ${active.release ?? 'no release'} stays active, and harness.json and the lock are unchanged` };
    }
    const result = install(project, built.dir, { activateNow });
    return {
      release: built.id, lockDiff: diff, activated: activateNow, previous: active.release ?? null, written: result.written ?? 0,
      message: activateNow
        ? `${built.id} is active. Review the changes, commit and push them; hb rollback returns to ${active.release ?? 'nothing'}.`
        : `${built.id} is installed but not active; hb activate ${built.id} switches to it.`,
    };
  } catch (err) {
    restore();
    throw err;
  }
}
