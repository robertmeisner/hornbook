import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { snapshotComplete, snapshotDir, snapshotGit } from '../src/resolve.mjs';
import { loadManifest } from '../src/manifest.mjs';

const url = path.join(TEST_TMP, 'source');
fs.mkdirSync(url);
const git = (...args) => cp.execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args],
  { cwd: url, encoding: 'utf8', windowsHide: true }).trim();
git('init', '-q', '-b', 'main');
fs.writeFileSync(path.join(url, 'hornbook.json'), JSON.stringify({ name: 'base', version: '1.0.0', components: {} }));
function revision(text) {
  fs.writeFileSync(path.join(url, 'selected'), text);
  git('add', '-A');
  git('commit', '-qm', text);
  return git('rev-parse', 'HEAD');
}
const first = revision('first');
const second = revision('second');

function check(dir, commit, text) {
  assert.equal(dir, snapshotDir(commit));
  assert.ok(snapshotComplete(commit));
  assert.equal(fs.readFileSync(path.join(dir, 'selected'), 'utf8'), text);
  assert.ok(!fs.existsSync(path.join(dir, '.git')));
}

// The parent stays at its barrier until the other process exits.
function competing(commit, text, interrupt = false) {
  const script = `
    import fs from 'node:fs';
    import path from 'node:path';
    import { snapshotGit, snapshotDir, snapshotComplete } from '${new URL('../src/resolve.mjs', import.meta.url)}';
    const [url, commit] = process.argv.slice(1);
    if (${interrupt}) {
      const stat = fs.lstatSync;
      fs.lstatSync = (file, ...args) => {
        if (path.basename(file) === 'selected') process.exit(23);
        return stat(file, ...args);
      };
    }
    const dir = snapshotGit({ url }, commit);
    (${check})(dir, commit, ${JSON.stringify(text)});
    import assert from 'node:assert/strict';
  `;
  const result = cp.spawnSync(process.execPath, ['--input-type=module', '-e', script, url, commit],
    { timeout: 15000, windowsHide: true, encoding: 'utf8' });
  assert.equal(result.status, interrupt ? 23 : 0,
    `competing checkout of ${commit}: ${result.error ?? result.status} ${result.stdout} ${result.stderr}`);
}

function duringCheckout(t, action) {
  let reached = false;
  let failure;
  const stat = fs.lstatSync;
  const hook = t.mock.method(fs, 'lstatSync', (file, ...args) => {
    if (path.basename(file) === 'selected') {
      hook.mock.restore();
      reached = true;
      // snapshotGaps catches stat errors, so surface barrier failures outside its try block.
      try { action(path.dirname(file)); } catch (error) { failure = error; }
    }
    return stat(file, ...args);
  });
  check(snapshotGit({ url }, first), first, 'first');
  if (failure) throw failure;
  assert.ok(reached, 'missing Git checkout barrier');
}

test('two cold callers get the selected commit while a distinct commit finishes independently', (t) => {
  process.env.HB_HOME = path.join(TEST_TMP, 'cold');
  duringCheckout(t, (live) => {
    competing(second, 'second');
    competing(first, 'first');
    assert.ok(fs.existsSync(path.join(live, '.git')), 'competitor removed live Git metadata');
  });
});

test('a delayed miss with an unavailable source preserves the winner offline', (t) => {
  process.env.HB_HOME = path.join(TEST_TMP, 'late');
  const dir = snapshotDir(first);
  const marker = path.join(dir, '.hb-complete');
  const exists = fs.existsSync;
  const hook = t.mock.method(fs, 'existsSync', (file) => {
    const found = exists(file);
    if (file === marker && !found) {
      hook.mock.restore();
      competing(first, 'first');
      fs.writeFileSync(marker, 'winner');
    }
    return found;
  });
  const missing = { url: path.join(TEST_TMP, 'unavailable') };
  check(snapshotGit(missing, first), first, 'first');
  check(snapshotGit(missing, first), first, 'first');
  assert.equal(fs.readFileSync(marker, 'utf8'), 'winner');
});

test('interruption leaves a live checkout intact and legacy partial copies require online recovery', (t) => {
  process.env.HB_HOME = path.join(TEST_TMP, 'interrupted');
  const dir = snapshotDir(first);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'partial'), 'unfinished');
  const ref = 'git:' + url + '@1';
  const project = process.env.HB_HOME;
  fs.writeFileSync(path.join(project, 'hornbook.json'), JSON.stringify({ name: 'project', version: '1.0.0', extends: ref }));
  fs.writeFileSync(path.join(project, 'hornbook.lock.json'), JSON.stringify({ bases: { [ref]: { commit: first, version: '1.0.0' } } }));
  assert.equal(snapshotComplete(first), false);
  assert.throws(() => loadManifest(project, { offline: true }), /not in the store/);
  duringCheckout(t, (live) => {
    fs.writeFileSync(path.join(live, 'live'), 'mine');
    competing(first, 'first', true);
    assert.ok(fs.existsSync(path.join(live, 'live')), 'competing checkout removed live files');
    assert.equal(snapshotComplete(first), false);
    competing(first, 'first');
    assert.ok(fs.existsSync(path.join(live, 'live')), 'retry removed live files');
  });
  check(snapshotGit({ url }, first), first, 'first');
  assert.ok(!fs.existsSync(path.join(dir, 'partial')));
  loadManifest(project, { offline: true });
});
