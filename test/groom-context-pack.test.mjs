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
const GROOM = path.join(repoRoot, 'components/workflows/hornbook-groom/hornbook-groom.yaml');

function nodeBlock(text, id) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^\\s*- id: ${id}\\b`).test(l));
  assert.ok(start >= 0, `${id} is in hornbook-groom.yaml`);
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

// A symbolic link needs a privilege on Windows; the pack never reads one either way.
const canLink = (() => {
  const probe = path.join(TEST_TMP, `link-probe-${process.pid}`);
  try { fs.symlinkSync('x', probe); fs.rmSync(probe); return true; } catch { return false; }
})();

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
    // A hidden env file is never read, even where git cannot tell it is ignored.
    fs.writeFileSync(path.join(repo, '.env'), 'QUANTUM_ZEPPELIN_SECRET=secretvalue\n');
    task(art, { meta: { id: 'DH-2', title: 'Quantum zeppelin', paths: [] }, sections: { description: 'Quantum zeppelin orbits.', scope: '' } });
    const res = run(repo, art);
    assert.equal(res.status, 0, res.stderr);
    const pack = fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
    assert.match(pack, /^No repository file matches the task's distinctive words\.$/m);
    assert.doesNotMatch(pack, /secretvalue/, 'a hidden env file never reaches the pack');
    assert.match(pack, /^The repository's test-file naming convention is unknown: no test file named in a common pattern was found\.$/m);
    assert.doesNotMatch(pack, /Test files are named `helpers\.mjs`/);
    assert.match(pack, /^The project's manifest names no check command\.$/m);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC 4: a gitignored env file and a key file never reach the pack', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'context-pack-secrets-'));
  try {
    const repo = path.join(root, 'repo'), art = path.join(root, 'art');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(art);
    fs.writeFileSync(path.join(repo, '.env'), 'STRIPE_SECRET_KEY=sk_live_secretvalue\nDATABASE_URL=postgres://user:pw@db/payments\n');
    fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(repo, 'id_rsa'), 'stripe payments private key\n');
    fs.writeFileSync(path.join(repo, 'src/payments.mjs'), '// The payments webhook verifies the stripe signature.\nexport const verify = () => true;\n');
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(git('init', '-q', '-b', 'main').status, 0, 'a checkout git can list');
    // The key file is added on purpose: the name filter, not only git's ignore rule, must keep it out.
    assert.equal(git('add', '.gitignore', 'id_rsa', 'src/payments.mjs').status, 0);
    task(art, { meta: { id: 'DH-3', title: 'Stripe payments webhook', paths: [] }, sections: { description: 'Verify the stripe payments signature.', scope: '' } });
    const res = run(repo, art);
    assert.equal(res.status, 0, res.stderr);
    const pack = fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
    assert.doesNotMatch(pack, /sk_live_secretvalue|user:pw/, 'a secret value never reaches the pack');
    assert.doesNotMatch(pack, /`\.env`|`id_rsa`/, 'an ignored env file or a key file is never listed');
    assert.match(pack, /^- `src\/payments\.mjs`$/m, 'a tracked file still matches');
    assert.doesNotMatch(res.stdout, /sk_live_secretvalue/, 'the summary line names no secret');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC 4: a tracked symbolic link is never read, so its target cannot reach the pack', { skip: !canLink && 'symlinks need a privilege here' }, () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'context-pack-link-'));
  try {
    const repo = path.join(root, 'repo'), art = path.join(root, 'art');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(art);
    fs.writeFileSync(path.join(repo, 'src/payments.mjs'), '// The payments webhook verifies the stripe signature.\n');
    fs.writeFileSync(path.join(root, 'outside.txt'), 'stripe payments secretvalue\n');
    fs.symlinkSync(path.join(root, 'outside.txt'), path.join(repo, 'notes.txt'));
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8', windowsHide: true });
    assert.equal(git('init', '-q', '-b', 'main').status, 0, 'a checkout git can list');
    assert.equal(git('add', 'src/payments.mjs', 'notes.txt').status, 0);
    task(art, { meta: { id: 'DH-4', title: 'Stripe payments webhook', paths: [] }, sections: { description: 'Verify the stripe payments signature.', scope: '' } });
    const res = run(repo, art);
    assert.equal(res.status, 0, res.stderr);
    const pack = fs.readFileSync(path.join(art, 'context-pack.md'), 'utf8');
    assert.match(pack, /^- `src\/payments\.mjs`$/m, 'a tracked regular file still matches');
    assert.doesNotMatch(pack, /notes\.txt|secretvalue/, 'a tracked link and its target never reach the pack');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('AC 4: the groom runs the pack before the cycle with no model call, and the draft reads it first', () => {
  const yaml = fs.readFileSync(GROOM, 'utf8');
  const pack = nodeBlock(yaml, 'context-pack');
  assert.match(pack, /depends_on: \[split-state\]/);
  assert.match(pack, /bash: \|/);
  assert.match(pack, /node \.archon\/workflows\/hornbook\/\.shared\/context-pack\.mjs "\$ARTIFACTS_DIR"/);
  assert.doesNotMatch(pack, /prompt:/, 'the pack runs without a model call');
  assert.match(nodeBlock(yaml, 'refine-cycle'), /depends_on: \[context-pack\]/);
  const draft = nodeBlock(yaml, 'draft');
  assert.match(draft, /\$ARTIFACTS_DIR\/context-pack\.md/);
  assert.match(draft, /when you explore outside it, say why in the draft's Implementation Notes/);
  assert.ok(draft.indexOf('context-pack.md') < draft.indexOf('task.json'), 'the pack is the draft\'s first read');
});
