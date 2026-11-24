import path from 'node:path';
import { noHarnessProject } from './brief.mjs';
import { folderInForce, namedFolder } from './claude-config.mjs';
import { claudeTrustStep, codexTrustStep } from './doctor.mjs';

// The exact trust steps for each named project folder, from the source hb doctor uses; it prints them and performs none
// of them. Read only: every block is rendered before anything is printed, so an unusable Claude config folder prints no
// step. `text` is what stdout prints, empty when no named folder is a project; `refused` holds one { folder, reason } per
// folder refused, by resolved path.
export function trustReport(folders, env = process.env) {
  const config = folderInForce(env);
  const claude = claudeTrustStep(namedFolder(config));
  const blocks = [];
  const refused = [];
  for (const name of folders) {
    const folder = path.resolve(name);
    try {
      if (noHarnessProject(folder)) { refused.push({ folder, reason: 'is not a project' }); continue; }
    } catch (e) { refused.push({ folder, reason: `cannot be read: ${e.message}` }); continue; }
    blocks.push(`${folder}\nClaude Code: ${claude}\nCodex: ${codexTrustStep}`);
  }
  const text = blocks.length ? [`Claude config folder ${config.dir} (from ${config.source})`, ...blocks].join('\n\n') : '';
  return { text, refused };
}
