import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changedSelection, quickFiles } from './run-suite.mjs';
import { TEST_TMP } from './temp-root.mjs';

const quick = 'test/changed-guide-quick.test.mjs';
const features = 'docs/guide/features.md';
const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'guides-'));
const git = (...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8' }).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), text);
};
function commit() {
  git('add', '-A');
  git('-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'change');
}

test('quick checks surviving guide changes across commits and keeps both later readers', async () => {
  git('init', '-q');
  for (const name of ['old', 'deleted', 'unchanged']) write(`docs/guide/${name}.md`, name);
  for (const name of ['backlog-documents', 'dh-1293-doc-lines', 'other', 'another']) write(`test/${name}.test.mjs`, '');
  commit();
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  write(features, '- `hb ui` opens one read-only page\n  - safe');
  commit();
  const later = changedSelection('origin/main', cwd, git('rev-parse', 'HEAD^{tree}'));
  assert.ok(later.skippedQuick);
  for (const name of ['backlog-documents', 'dh-1293-doc-lines']) assert.ok(later.union.includes(`test/${name}.test.mjs`));
  assert.ok(quickFiles().includes(quick), 'quick misses changed guides');
  const { scanGuides } = await import('./changed-guides.mjs');
  assert.deepEqual(scanGuides(cwd), []);
  git('mv', 'docs/guide/old.md', 'docs/guide/new-2.md');
  git('rm', '-q', 'docs/guide/deleted.md');
  for (const file of ['docs/costs.md', 'docs/guide/A.md', 'docs/guide/sub/topic.md']) write(file, 'other');
  write('README.md', 'first\rfile://private-marker/share');
  write(features, 'title\r\n- `hb ui` opens one read-only page\r\n  - summary-marker' + 'x'.repeat(260));
  commit();
  write('README.md', 'dirty');
  const reads = [];
  const output = scanGuides(cwd, (file, oid) => {
    reads.push(file);
    return git('cat-file', 'blob', oid);
  }).join('\n');
  assert.deepEqual(reads.sort(), ['README.md', features, 'docs/guide/new-2.md']);
  assert.match(output, /README\.md:2.*refused/);
  assert.match(output, /docs\/guide\/features\.md:3.*hb ui.*278.*260/);
  assert.doesNotMatch(output, /private-marker|summary-marker/);
});
