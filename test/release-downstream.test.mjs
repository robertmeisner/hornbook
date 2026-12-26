// DH-1710: hb release in a downstream project (a folder that is not a Hornbook source checkout). A temporary git project
// with a bare origin; the upgrade and the rollback are injected, so no build, Archon, network or real release is involved.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { release } from '../src/release.mjs';

const ACTOR = 'claude:test-coordinator';
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'hb-release-downstream-'));
after(() => removeFolder(tmp));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
const put = (p, f, data) => { const file = path.join(p, f); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); };
const writeJson = (p, f, data) => put(p, f, `${JSON.stringify(data, null, 2)}\n`);
const bytes = (p, f) => fs.readFileSync(path.join(p, f));
const states = (steps) => steps.map((s) => [s.step, s.status]);
let count = 0;

// A downstream project at app-1.0.0 with its own package files and guide, committed and pushed to a bare origin.
function downstream(checks) {
  const p = path.join(tmp, `project-${++count}`), bare = `${p}-origin.git`;
  writeJson(p, 'hornbook.json', { name: 'app', version: '1.0.0', integration: { allow: [{ target: 'main', actors: [ACTOR] }] }, release: { checks } });
  writeJson(p, 'hornbook.lock.json', { pins: 'old' });
  writeJson(p, '.hornbook/active.json', { release: 'app-1.0.0', history: [] });
  put(p, '.hornbook/.gitignore', 'releases/\n');
  writeJson(p, 'package.json', { name: 'app', version: '7.0.0' });
  writeJson(p, 'package-lock.json', { version: '7.0.0' });
  put(p, 'docs/guide.md', '# The app\n');
  git(p, 'init', '-q', '-b', 'main');
  git(p, 'config', 'user.email', 't@t'); git(p, 'config', 'user.name', 't');
  git(p, 'add', '.'); git(p, 'commit', '-qm', 'initial');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', bare);
  git(p, 'remote', 'add', 'origin', bare);
  git(p, 'push', '-q', 'origin', 'main');
  return { p, bare };
}

// The locked upgrade as it acts on a downstream project: the manifest's version, the lock and active.json move.
const upgrade = (p) => {
  writeJson(p, 'hornbook.json', { ...JSON.parse(bytes(p, 'hornbook.json')), version: '1.0.1' });
  writeJson(p, 'hornbook.lock.json', { pins: 'new' });
  writeJson(p, '.hornbook/active.json', { release: 'app-1.0.1', previous: 'app-1.0.0', history: [] });
  return { activated: true, release: 'app-1.0.1', setup: { commands: ['git add -- .hornbook/active.json'], gitArgs: [['add', '--', '.hornbook/active.json']] } };
};
const rollback = (p, { to }) => writeJson(p, '.hornbook/active.json', { release: to, history: [] });
const io = { integration: () => 'main', claims: () => [], upgrade, rollback };

test('a downstream project releases: five steps ok and origin\'s main is the Activate commit', async () => {
  // A check that rewrites the project's own lock, as an npm install can: the release commits only its own records.
  const { p, bare } = downstream({ install: 'node -e "require(\'fs\').writeFileSync(\'package-lock.json\', \'{}\\n\')"' });
  const steps = await release(p, { actor: ACTOR, io });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'ok'], ['commit', 'ok'], ['push', 'ok']], JSON.stringify(steps, null, 2));
  assert.equal(git(p, 'log', '-1', '--format=%s'), 'Activate app-1.0.1');
  assert.equal(git(bare, 'rev-parse', 'main'), git(p, 'rev-parse', 'HEAD'));
  assert.deepEqual(git(p, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['.hornbook/active.json', 'hornbook.json', 'hornbook.lock.json']);
  assert.match(steps[3].detail, /changed but not staged: package-lock\.json$/);
});

test('a failing release.checks command in a downstream project puts the previous release back', async () => {
  const { p, bare } = downstream({ fails: 'node -e "process.exit(3)"' });
  const before = { manifest: bytes(p, 'hornbook.json'), lock: bytes(p, 'hornbook.lock.json'), head: git(p, 'rev-parse', 'HEAD') };
  const steps = await release(p, { actor: ACTOR, io });
  assert.deepEqual(states(steps), [['preflight', 'ok'], ['upgrade', 'ok'], ['checks', 'failed'], ['rollback', 'ok']], JSON.stringify(steps, null, 2));
  assert.equal(JSON.parse(bytes(p, '.hornbook/active.json')).release, 'app-1.0.0');
  assert.deepEqual(bytes(p, 'hornbook.json'), before.manifest);
  assert.deepEqual(bytes(p, 'hornbook.lock.json'), before.lock);
  assert.equal(git(p, 'rev-parse', 'HEAD'), before.head);
  assert.equal(git(bare, 'rev-parse', 'main'), before.head);
});
