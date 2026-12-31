// DH-1091: the guidance agents always load says how to extend the harness and move a base on purpose.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
// The text of one `## ` section, up to the next one.
const section = (text, heading) => {
  const start = text.indexOf(`\n${heading}\n`);
  assert.ok(start >= 0, `${heading} is present`);
  const end = text.indexOf('\n## ', start + heading.length + 2);
  return text.slice(start, end < 0 ? undefined : end);
};
const COMMANDS = ['hb component add', '--local', 'hb update', 'hb upgrade', 'hb rollback', 'hb outdated'];
const projectNeutral = (text, label) => {
  assert.doesNotMatch(text, /DH-[0-9]/, label);
  assert.doesNotMatch(text, /human:/, label);
};

test('AC 4: the hb-guide says how to extend the harness and move a base on purpose', () => {
  const text = section(read('docs/agent-guide.md'), '## Improving the harness');
  for (const phrase of [...COMMANDS, 'token-saving', 'extends', 'shipped workflows', 'upstream', 'hb guide customising']) assert.ok(text.includes(phrase), phrase);
  const extending = text.slice(text.indexOf('**Extending.**'), text.indexOf('**Upstream route.**'));
  assert.ok(extending.length > 0, 'the Extending paragraph comes before the upstream route');
  projectNeutral(extending, 'hb-guide Extending paragraph');
});

test('AC 5: the coordinator playbook has an Extending the harness section the hb-delivery router links', () => {
  const text = section(read('components/delivery/skills/hb-delivery/coordinator-playbook.md'), '## Extending the harness');
  for (const phrase of [...COMMANDS, 'hb guide customising#building-a-domain-harness']) assert.ok(text.includes(phrase), phrase);
  projectNeutral(text, 'playbook section');
  const router = read('components/delivery/skills/hb-delivery/SKILL.md');
  const row = router.split('\n').find((line) => line.includes('coordinator-playbook.md#extending-the-harness'));
  assert.ok(row, 'the router links the section');
  projectNeutral(row, 'router row');
});
