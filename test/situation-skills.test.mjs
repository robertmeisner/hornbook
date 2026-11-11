// The skills by situation: hb-review and hb-batch ship beside hb-delivery on both surfaces, say when to load them, stay
// short, and the generated guide routes to them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readJson } from '../src/util.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const skill = (name) => read(`components/delivery/skills/${name}/SKILL.md`);

for (const name of ['hb-review', 'hb-batch']) {
  test(`${name} has a load-when description, fits one reading, ships to Codex and is routed to by the guide`, () => {
    const text = skill(name);
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: [^\\n:]*\\bLoad it when [^\\n:]*\\n---\\n`));
    assert.ok(Buffer.byteLength(text) <= 6000, `${name} is ${Buffer.byteLength(text)} bytes`);
    for (const part of ['## Worked example', '## Refusals']) assert.ok(text.includes(part), `${name}: ${part}`);
    assert.ok(readJson(path.join(REPO, 'profiles/default/harness.json')).components.delivery.codexSkills.includes(name));
    assert.match(read('docs/agent-guide.md'), new RegExp(`\`${name}\` (for|when)`));
  });
}

test('hb-review asks for defects only, with a checklist per kind of change', () => {
  const text = skill('hb-review');
  assert.match(text, /\*\*Defects only\.\*\*/);
  const kinds = ['Code that pushes, writes or records evidence', 'Gates and stop conditions', 'Rules that drop, expire or settle something', 'Limits and guards', 'Anything published', 'Tests'];
  for (const kind of kinds) assert.ok(text.includes(`- **${kind}`), kind);
  for (const q of ['before it writes', 'after a crash between two of its steps', 'between the check and its use', 'by accident', 'cannot be read', 'disappear by silence',
    'refused that must proceed', 'proceeds that must be refused', 'private text can reach', 'fail if the rule it covers were removed']) assert.ok(text.includes(q), q);
  assert.equal((text.match(/^ {2}- \[ \] /gm) ?? []).length, 10);
});
