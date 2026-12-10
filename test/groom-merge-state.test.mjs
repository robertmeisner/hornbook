// DH-1774: the task branch's merge state is not part of the task text. Both grill prompts tell the reviewer to report a
// conflict as a nit naming hornbook-conflict, never as an observation that saveGrill would turn into a blocker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SENTENCE = "The task branch's merge state with the integration branch is not part of the task text: never record it as an observation; when the task branch does not merge cleanly with the integration branch, raise one nit finding that names the conflicted files and the next step `hb run hornbook-conflict --task <id>`, and name in rechecked as resolved any listed earlier finding that concerns only that merge state.";

test('both grill prompts with the contradicted-prerequisite rule treat the merge state as a nit, never an observation', () => {
  const yaml = fs.readFileSync(path.join(import.meta.dirname, '../components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  const rules = yaml.split('\n').filter((line) => line.includes('contradicted prerequisite or invariant among them also as a blocker finding'));
  assert.equal(rules.length, 2, 'the combined grill-structure prompt and the pair grill-risk prompt');
  for (const line of rules) assert.ok(line.includes(SENTENCE), line.slice(0, 120));
});
