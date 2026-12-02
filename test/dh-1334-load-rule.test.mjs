// DH-1334: a build shows load-sensitivity by faking time, never by creating real machine load.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const PINNED = ['busy loops', 'more processes than'];
const FAKES = ['injected clock', 'stubbed timer', 'lowered limit'];

function has(sentence, phrases, where) {
  for (const phrase of phrases) assert.ok(sentence.includes(phrase), `${where} names "${phrase}" in the rule: ${sentence}`);
}

test('the hb-testing skill states the load rule in its no-wall-clock bullet', () => {
  const bullet = read('components/delivery/skills/hb-testing/SKILL.md').split('\n').find((line) => line.startsWith('- No network, sleeps or wall-clock time.'));
  assert.ok(bullet, 'the skill keeps its no-wall-clock bullet');
  has(bullet, [...PINNED, ...FAKES, 'stress tools', 'parallel suites'], 'the skill');
});

test('the implement prompt of hornbook-task states the load rule after its time rule', () => {
  const yaml = read('components/workflows/hornbook-task/hornbook-task.yaml');
  const implement = yaml.slice(yaml.indexOf('  - id: implement\n'), yaml.indexOf('  - id: implement-decision\n'));
  const lines = implement.split('\n').map((line) => line.trim()).filter(Boolean);
  const time = lines.findIndex((line) => line.startsWith('Time rule:'));
  assert.ok(time >= 0, 'the implement prompt has its time rule');
  assert.match(lines[time + 1], /^Load rule:/, 'the load rule follows the time rule');
  has(lines[time + 1], [...PINNED, ...FAKES, 'stress tools', 'parallel suites'], 'the implement prompt');
});

test('docs/testing.md states the load rule under its busy-machine time limits', () => {
  const doc = read('docs/testing.md');
  const start = doc.indexOf('## Time limits on a busy machine');
  assert.ok(start >= 0, 'the section exists');
  const section = doc.slice(start, doc.indexOf('\n## ', start + 1));
  const bullet = section.split('\n').find((line) => line.startsWith('- ') && line.includes('busy loops'));
  assert.ok(bullet, 'a bullet of the section names busy loops');
  has(bullet, PINNED, 'docs/testing.md');
});
