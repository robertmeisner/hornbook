// DH-2186: the shipped policy, hb-coordinator and hb-po tell agents to name accounts by profile or role and keep people's
// e-mail addresses out of the backlog. Offline: reads the three shipped source texts.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const RULE = ['profile or role', 'e-mail address'];

test('criterion 1: the policy\'s Secrets line names accounts by profile or role and keeps people\'s e-mail addresses out', () => {
  const line = read('components/policy/policy.md').split('\n').find((l) => l.startsWith('- Secrets stay out'));
  assert.ok(line, 'the policy has its Secrets line');
  for (const phrase of [...RULE, "people's e-mail addresses"]) assert.ok(line.includes(phrase), phrase);
});

for (const name of ['hb-coordinator', 'hb-po']) {
  test(`criterion 2: ${name} names accounts by profile or role and keeps e-mail addresses out`, () => {
    const text = read(`components/delivery/skills/${name}/SKILL.md`);
    for (const phrase of RULE) assert.ok(text.includes(phrase), `${name}: ${phrase}`);
  });
}
