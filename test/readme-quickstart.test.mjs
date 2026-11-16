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

test('diagrams regenerate byte for byte', () => {
  const paths = ['architecture', 'workflow'].map(name => new URL(`../docs/assets/readme-${name}.svg`, import.meta.url));
  const before = paths.map(path => readFileSync(path, 'utf8'));
  const result = spawnSync(process.execPath, ['scripts/readme-graphics.mjs'], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(paths.map(path => readFileSync(path, 'utf8')), before);
});
