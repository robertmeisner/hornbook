// DH-1956: the contributor guide, the change history and the issue templates people outside the team read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => {
  assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} exists`);
  return fs.readFileSync(path.join(ROOT, file), 'utf8');
};

test('CONTRIBUTING.md says how to run the checks and propose a change, and links SECURITY.md', () => {
  const body = read('CONTRIBUTING.md');
  assert.match(body, /`npm test`/);
  assert.match(body, /\bissue\b/i);
  assert.doesNotMatch(body, /go straight to a pull request|^\s*(?:\d+\.\s*)?\**open a pull request/im);
  assert.match(body, /\bprivate(?:ly)?\b[^.]*\]\((?:\.\/)?SECURITY\.md\)/i);
  assert.match(body, /\]\((?:\.\/)?SECURITY\.md\)/);
});

for (const file of ['CONTRIBUTING.md', 'docs/guide/maintainers.md', 'AGENTS.md']) {
  test(file + ' routes typos through issues and limits pull requests to collaborators', () => {
    const body = read(file);
    assert.match(body, /\bissues?\b[^.]*\btypos?\b/i);
    assert.match(body, /\bonly (?:repository )?collaborators (?:may|can) (?:open|create) (?:a )?pull requests?\b/i);
    assert.doesNotMatch(body, /issue or pull request/i);
  });
}

test('CHANGELOG.md has an Unreleased section and a version section, and names no task id', () => {
  const body = read('CHANGELOG.md');
  assert.match(body, /^## Unreleased$/m);
  // Heading form only: the package version changes with every release.
  assert.match(body, /^## \[\d+\.\d+\.\d+\] - \d{4}-\d{2}-\d{2}$/m);
  const ids = body.split('\n').filter((line) => /\bDH-\d+/.test(line));
  assert.deepEqual(ids, [], 'no line holds a task id');
});

for (const name of ['bug_report.md', 'feature_request.md']) {
  test(`issue template ${name} has name and about, no labels, asks for the version and doctor output and says what to strip`, () => {
    const body = read(path.join('.github', 'ISSUE_TEMPLATE', name));
    const front = /^---\n([\s\S]*?)\n---\n/.exec(body);
    assert.ok(front, 'front matter opens the file');
    const keys = front[1].split('\n').map((line) => /^([A-Za-z_]+):/.exec(line)?.[1]).filter(Boolean);
    assert.ok(keys.includes('name'), 'name key');
    assert.ok(keys.includes('about'), 'about key');
    assert.ok(!keys.includes('labels'), 'a template label applies to anyone, and intake trusts labels');
    assert.match(body, /hb --version/);
    assert.match(body, /hb doctor/);
    assert.match(body, /remove[^.]*private[^.]*paths[^.]*names[^.]*tokens/i);
  });
}

test('the maintainers guide links the contributor guide, the change history and the security policy', () => {
  const body = read('docs/guide/maintainers.md');
  for (const file of ['CONTRIBUTING.md', 'CHANGELOG.md', 'SECURITY.md']) {
    assert.ok(body.includes(`](../../${file})`), `links ${file}`);
  }
});
