// Stand-in skill folders for fixture projects that build the real harness-task workflow: its skill-rules tokens need
// a SKILL.md for each skill they name, and the real skills come from git sources that tests may not reach.
import fs from 'node:fs';
import path from 'node:path';
import { writeFile } from '../src/util.mjs';

export const FIXTURE_SKILLS = ['ds-blueprint', 'ds-principles', 'ds-blast-radius', 'ponytail', 'hb-testing'];

// Writes <dir>/<name>/SKILL.md for each named fixture skill and returns the component entry that ships them.
export function skillsComponent(dir, names = FIXTURE_SKILLS) {
  for (const name of names) {
    writeFile(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: fixture skill\n---\n\n# ${name}\n\nFixture rule of ${name}.\n`);
  }
  return { kind: 'skills', source: { type: 'local', path: dir } };
}
