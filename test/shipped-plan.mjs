// DH-3128: a shipped workflow's definition for the tests of the run pages, read from its source in components/workflows/ with
// its rounds written out as a release does. Not from the copy installed in this repository: an activation changes that one
// after the check of the landing, so a test that read it would turn red only on the main branch.
import fs from 'node:fs';
import { expandRounds } from '../src/build.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';

export function shippedPlan(name) {
  const source = fs.readFileSync(new URL(`../components/workflows/${name}/${name}.yaml`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  return parseDefinition(expandRounds(source, `${name}.yaml`), name);
}
