import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const block = readme.split('## Quickstart')[1].split('```sh\n')[1].split('```')[0];
test('quickstart hb commands exist', () => {
  const commands = [...new Set([...block.matchAll(/^hb (\w+)/gm)].map(match => match[1]))];
  assert.deepEqual(commands, ['init', 'apply', 'start', 'doctor', 'task', 'deliver']);
  for (const command of commands) {
    const result = spawnSync(process.execPath, ['bin/hb.mjs', command, '--help'], { encoding: 'utf8', windowsHide: true });
    assert.equal(result.status, 0, `${command}: ${result.stderr}`);
  }
});

// DH-3064: a person who sets hb up by hand follows the lines from top to bottom and ends with a first task.
test('the quickstart block works from top to bottom up to a first task', () => {
  assert.equal(block.match(/^npm install /gm)?.length, 1, 'one install');
  assert.doesNotMatch(block, /bin\/hb\.mjs/, 'plain hb after the install');
  const order = [/^npm install -g /m, /^hb init /m, /^hb apply /m, /^# COPY THIS STEP[^\n]*Setup files to save/m, /^git commit /m, /^git push /m,
    /^hb task init --prefix APP /m, /^hb task new /m, /^hb task goal-fit APP-1 yes /m, /^#[^\n]*starts AI work[^\n]*\nhb deliver APP-1 --as \S+\n$/m];
  const at = order.map((line) => block.search(line));
  assert.ok(at.every((i) => i >= 0), order.filter((_, i) => at[i] < 0).join(', '));
  assert.deepEqual([...at].sort((a, b) => a - b), at, 'steps in order');
  assert.equal(block.match(/^# COPY/gm).length, 1, 'one step is copied');
  // Each commit goes by names, so nothing else the person had staged is pushed with it.
  for (const commit of block.match(/^git commit .*$/gm)) assert.match(commit, /--pathspec-from-file=| -- /, commit);
  // The lists they and the comment beside them name are the ones hb apply writes.
  const written = readFileSync(new URL('../src/apply.mjs', import.meta.url), 'utf8');
  const lists = [...block.matchAll(/--git-path ([\w-]+)/g)].map((m) => m[1]);
  assert.equal(lists.length, 2);
  for (const list of lists) assert.ok(written.includes(`'${list}'`), list);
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
