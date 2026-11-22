// DH-1053: the groom's scripted context pack lists the files a task touches with their matching lines, the repository's
// test-file naming convention and its check command, with no model call, and the groom runs it before the draft reads it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(repoRoot, 'components/workflows/.shared/context-pack.mjs');
const GROOM = path.join(repoRoot, 'components/workflows/harness-groom/harness-groom.yaml');

function nodeBlock(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*- id: ${id}\\b`).test(l));
  assert.ok(start >= 0, `${id} is in harness-groom.yaml`);
  const indent = lines[start].match(/^\s*/)[0].length;
  let end = start + 1;
  for (; end < lines.length; end++) {
    const m = lines[end].match(/^(\s*)- id: /);
    if (m && m[1].length <= indent) break;
  }
  return lines.slice(start, end).join('\n');
}

const task = (dir, body) => fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(body));
const run = (repo, art) => spawnSync(process.execPath, [SCRIPT, art], { cwd: repo, encoding: 'utf8', windowsHide: true });

test('AC 4: the pack lists the matching files with their lines, the test naming convention and the check command', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'context-pack-'));
  try {
    const repo = path.join(root, 'repo'), art = path.join(root, 'art');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
    fs.mkdirSync(art);
    fs.writeFileSync(path.join(repo, 'src/payments.mjs'), '// The payments ledger records a refund when a webhook arrives.\nexport function refundWebhook(body) {\n  return { refund: body.id };\n}\n');
    fs.writeFileSync(path.join(repo, 'test/payments.test.mjs'), "import { refundWebhook } from '../src/payments.mjs';\n");
    fs.writeFileSync(path.join(repo, 'README.md'), 'A payments service.\n');
    fs.writeFileSync(path.join(repo, 'harness.json'), JSON.stringify({ checks: { test: 'npm test' } }));
    task(art, {
      meta: { id: 'DH-1', title: 'Add a refund webhook for payments', paths: ['src/payments.mjs'] },
      sections: { description: 'The payments ledger records a refund when the webhook arrives.', scope: 'Add the webhook in src/payments.mjs.' },
    });
    const res = run(repo, art);
    assert.equal(res.status, 0, res.stderr);
    const pack = fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
    assert.match(pack, /^# Context pack for DH-1$/m);
    assert.match(pack, /^- `src\/payments\.mjs`$/m);
    assert.match(pack, /^\s+- 2: export function refundWebhook\(body\) \{$/m, 'a matching line with its line number');
    assert.match(pack, /Test files are named `\*\.test\.mjs` under `test\/` \(1 found\)\./);
    assert.match(pack, /`npm test` \(checks\.test in harness\.json\)/);
    assert.match(res.stdout, /^context-pack: \d+ of \d+ file\(s\), tests \*\.test\.mjs, check npm test$/m);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC 4: the pack is always written, and each list it cannot fill says so', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'context-pack-empty-'));
  try {
    const repo = path.join(root, 'repo'), art = path.join(root, 'art');
    fs.mkdirSync(repo);
    fs.mkdirSync(art);
    fs.writeFileSync(path.join(repo, 'README.md'), 'Nothing is written here yet.\n');
    // A helper kept under test/ is not a test file, so it names no naming convention.
    fs.mkdirSync(path.join(repo, 'test'));
    fs.writeFileSync(path.join(repo, 'test/helpers.mjs'), 'export const helper = 1;\n');
    task(art, { meta: { id: 'DH-2', title: 'Quantum zeppelin', paths: [] }, sections: { description: 'Quantum zeppelin orbits.', scope: '' } });
    const res = run(repo, art);
    assert.equal(res.status, 0, res.stderr);
    const pack = fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
    assert.match(pack, /^No repository file matches the task's distinctive words\.$/m);
    assert.match(pack, /^No test file was found, so the repository's test-file naming convention is unknown\.$/m);
    assert.doesNotMatch(pack, /Test files are named `helpers\.mjs`/);
    assert.match(pack, /^The project's manifest names no check command\.$/m);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC 4: the groom runs the pack before the cycle with no model call, and the draft reads it first', () => {
  const yaml = fs.readFileSync(GROOM, 'utf8');
  const pack = nodeBlock(yaml, 'context-pack');
  assert.match(pack, /depends_on: \[split-state\]/);
  assert.match(pack, /bash: \|/);
  assert.match(pack, /node \.archon\/workflows\/harness\/\.shared\/context-pack\.mjs "\$ARTIFACTS_DIR"/);
  assert.doesNotMatch(pack, /prompt:/, 'the pack runs without a model call');
  assert.match(nodeBlock(yaml, 'refine-cycle'), /depends_on: \[context-pack\]/);
  const draft = nodeBlock(yaml, 'draft');
  assert.match(draft, /\$ARTIFACTS_DIR\/context-pack\.md/);
  assert.match(draft, /when you explore outside it, say why in the draft's Implementation Notes/);
  assert.ok(draft.indexOf('context-pack.md') < draft.indexOf('task.json'), 'the pack is the draft\'s first read');
});
