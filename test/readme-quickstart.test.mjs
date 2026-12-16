import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
test('quickstart hb commands exist', () => {
  const block = readme.split('## Quickstart')[1].split('```sh\n')[1].split('```')[0];
  const commands = [...block.matchAll(/node \.\.\/hornbook\/bin\/hb\.mjs (\w+)/g)].map(match => match[1]);
  assert.ok(commands.length);
  for (const command of commands) {
    const result = spawnSync(process.execPath, ['bin/hb.mjs', command, '--help'], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  }
});

// DH-2261: a person in a coding chat pastes one prompt that points the agent at the Start here script.
test('the Quickstart leads with the chat prompt', () => {
  const quickstart = readme.split('## Quickstart')[1].split('\n## ')[0];
  const prompt = quickstart.indexOf('```text\n');
  assert.ok(prompt >= 0, 'the Quickstart has a fenced `text` block');
  assert.ok(prompt < quickstart.indexOf('```sh\n'), 'the prompt comes before the command block');
  const block = quickstart.slice(prompt + 8).split('```')[0];
  assert.match(block, /Start here/);
  assert.match(block, /docs\/readme-reference\.md/);
  const reference = readFileSync(new URL('../docs/readme-reference.md', import.meta.url), 'utf8');
  assert.match(reference, /^## Start here$/m);
});

test('diagrams regenerate byte for byte', () => {
  const paths = ['architecture', 'workflow', 'how-it-works', 'before-after', 'hb-ui',
    'how-it-works-narrow', 'before-after-narrow', 'hb-ui-narrow'].map(name => new URL(`../docs/assets/readme-${name}.svg`, import.meta.url));
  const before = paths.map(path => readFileSync(path, 'utf8'));
  const result = spawnSync(process.execPath, ['scripts/readme-graphics.mjs'], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(paths.map(path => readFileSync(path, 'utf8')), before);
});

// The visible text of a generated diagram: every <text> and <tspan> body, entities decoded.
const visibleText = (svg) => [...svg.matchAll(/<(text|tspan)\b[^>]*>([^<]*)(?=<)/g)].map(match => match[2]
  .replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')).join(' ');

test('the workflow diagram shows the eight stages in order and the fast lane', () => {
  const text = visibleText(readFileSync(new URL('../docs/assets/readme-workflow.svg', import.meta.url), 'utf8'));
  const stages = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];
  const at = stages.map(stage => text.search(new RegExp(`\\b${stage}\\b`)));
  assert.ok(at.every(index => index >= 0), `stages shown: ${stages.filter((_, i) => at[i] >= 0)}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'stages appear in order');
  assert.match(text, /fast lane/i);
});
