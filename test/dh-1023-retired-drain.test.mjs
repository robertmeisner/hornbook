// DH-1023: the release after-step runs the drain helper with --unless-retired, so a recorded retirement notes and exits 0
// instead of failing every release, while a plain run keeps the DH-890 refusal. The helper seam is tested with a stand-in
// ledger that reports a retired head, so the skip happens before any comparison, push or lock.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(root, 'scripts/sync-legacy-integration.mjs');
const RETIRED = 'a'.repeat(40);

test('the release after-step runs the drain helper with --unless-retired', () => {
  const { release } = JSON.parse(fs.readFileSync(path.join(root, 'hornbook.json'), 'utf8'));
  const helper = release.after.filter((line) => line.includes('scripts/sync-legacy-integration.mjs'));
  assert.deepEqual(helper, ['node scripts/sync-legacy-integration.mjs --apply --as "$HB_RELEASE_ACTOR" --unless-retired']);
  assert.ok(release.after.some((line) => line.startsWith('if [ -d "$HOME/tools/hornbook/.git" ]; then')), 'the central-clone sync line is untouched');
  assert.ok(release.after[0].startsWith('if [ -d "$HOME/tools/hornbook/.git" ]; then'), 'the shared clone updates before legacy sync');
});

test('a retired ledger is a note and exit 0 with the flag, and the plain refusal stays', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'dh-1023-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore', windowsHide: true });
    const script = path.join(dir, '.hornbook/bin/task.mjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, `console.log(JSON.stringify({ settings: { integration: 'main', legacyIntegration: 'hb/task/DH-2', legacyRetiredHead: '${RETIRED}' } }));\n`);
    const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
    const skipped = run(['--unless-retired']);
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.match(skipped.stdout, new RegExp(`note: the legacy branch is retired .*${RETIRED}`));
    assert.doesNotMatch(`${skipped.stdout}${skipped.stderr}`, /comparison|plan:/, 'nothing is compared');
    const plain = run(['--apply', '--as', 'claude:coord']);
    assert.equal(plain.status, 1);
    assert.match(plain.stderr, /retired.*legacyRetiredHead|legacyRetiredHead.*retired/);
    assert.doesNotMatch(`${plain.stdout}${plain.stderr}`, /comparison|plan:/, 'the refusal comes before any comparison');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
