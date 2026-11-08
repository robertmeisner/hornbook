import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { documents, refused, sources } from '../components/backlog/lib/documents.mjs';
import { makeProject, git, task } from './backlog-helpers.mjs';

 test('refresh copies committed documents and preserves unchanged copies', () => {
  const { root, project } = makeProject();
  try {
    for (const [source] of sources) {
      fs.mkdirSync(path.dirname(path.join(project, source)), { recursive: true });
      fs.writeFileSync(path.join(project, source), 'first\r\nsecond\rthird\n');
    }
    git(project, 'add', '.'); git(project, 'commit', '-qm', 'sources');
    task(project, ['init', '--prefix', 'DH'], { as: 'test:actor' });
    const before = task(project, ['list', '--json']);
    const output = task(project, ['docs', 'refresh'], { as: 'test:actor' });
    assert.match(output, /doc-9 README.md added/);
    const dir = path.join(project, 'backlog/docs');
    const files = fs.readdirSync(dir).sort();
    assert.equal(files.length, 9);
    const first = fs.readFileSync(path.join(dir, 'doc-1 - Guide.md'), 'utf8');
    assert.match(first, /source: docs\/guide.md\n---\nCopy of docs\/guide.md, last changed at commit [a-f0-9]{12}\. Edit the source file, not this copy\.\n\nfirst\nsecond\nthird\n$/);
    const second = task(project, ['docs', 'refresh'], { as: 'test:actor' });
    assert.equal((second.match(/unchanged/g) ?? []).length, 9);
    assert.deepEqual(task(project, ['list', '--json']).tasks, before.tasks);
    task(project, ['verify']);
    task(project, ['new', 'Example'], { as: 'test:actor' });
    assert.equal(fs.readFileSync(path.join(dir, 'doc-1 - Guide.md'), 'utf8'), first);
    fs.writeFileSync(path.join(project, 'README.md'), 'changed\n');
    git(project, 'add', 'README.md'); git(project, 'commit', '-qm', 'change');
    assert.match(task(project, ['docs', 'refresh'], { as: 'test:actor' }), /doc-9 README.md updated/);
    assert.equal(fs.readFileSync(path.join(dir, 'doc-1 - Guide.md'), 'utf8'), first);
    assert.throws(() => documents(project, 'no-such-ref', new Map(), new Date().toISOString()), /no-such-ref/);
    fs.unlinkSync(path.join(project, 'README.md')); git(project, 'add', '-A'); git(project, 'commit', '-qm', 'missing');
    assert.throws(() => documents(project, 'HEAD', new Map(), new Date().toISOString()), /README.md/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('copy rule refuses sensitive lines and accepts relative lines', () => {
  for (const line of ['token=abcdefghijklmnop', 'a@example.com', '/home/alice/file', 'cat C:\\Users\\alice\\file']) assert.equal(refused(line), true, line);
  for (const line of ['rounds/1/split/', 'npm test', '[guide](docs/guide.md)', 'C:/...', '~/.dev-harness']) assert.equal(refused(line), false, line);
});

test('repository sources pass the copy rule at HEAD', () => {
  assert.doesNotThrow(() => documents(process.cwd(), 'HEAD', new Map(), new Date().toISOString()));
});
