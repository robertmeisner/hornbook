// The run invocation of hornbook-integrate against the real Archon binary, in a throwaway repository with a local bare
// origin. Uses the pinned cached Archon, or HB_TEST_REAL_ARCHON when set. It shows only how the pinned Archon
// (0.17.1; 0.13.2 was the earlier observation) cuts a worktree for the flags hb passes, not provider execution or
// authority over a real target.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { storeDir } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const pin = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../hornbook.lock.json'), 'utf8')).components.archon;
const archon = process.env.HB_TEST_REAL_ARCHON ?? path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();

// A one-node bash workflow that prints HEAD, a bare origin with main, and a local-only branch one commit behind it.
function project() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'real-archon-'));
  const origin = path.join(root, 'origin.git');
  const proj = path.join(root, 'proj');
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'init', '-q', '-b', 'main', proj);
  git(proj, 'config', 'user.name', 'tester');
  git(proj, 'config', 'user.email', 'tester@example.com');
  fs.mkdirSync(path.join(proj, '.archon/workflows'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.archon/workflows/probe.yaml'), 'name: probe\ndescription: print HEAD\nnodes:\n  - id: show\n    bash: "git rev-parse HEAD"\n');
  fs.writeFileSync(path.join(proj, 'a.txt'), 'a\n');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'one');
  const one = git(proj, 'rev-parse', 'HEAD');
  git(proj, 'remote', 'add', 'origin', origin);
  git(proj, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(proj, 'b.txt'), 'b\n');
  git(proj, 'add', '-A');
  git(proj, 'commit', '-qm', 'two');
  git(proj, 'push', '-q', 'origin', 'main');
  git(proj, 'branch', 'local-base', one);
  return { proj, one, two: git(proj, 'rev-parse', 'HEAD') };
}

const worktreeOf = (proj, branch) => {
  const blocks = git(proj, 'worktree', 'list', '--porcelain').split('\n\n');
  return blocks.find((b) => b.includes(`branch refs/heads/${branch}`))?.match(/^worktree (.+)$/m)?.[1]?.trim() ?? null;
};

test('real Archon cuts the run worktree at --from, and refuses a --base that origin does not have', () => {
  const { proj, one, two } = project();
  // The invocation hb uses: --base names the integration branch (on origin), --from the per-launch base (local only).
  const ok = spawnSync(archon, ['workflow', 'run', 'probe', '--branch', 'probe-from', '--base', 'main', '--from', 'local-base', 'probe'], { cwd: proj, encoding: 'utf8', timeout: 240000, windowsHide: true });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const wt = worktreeOf(proj, 'probe-from');
  assert.ok(wt, 'Archon created a worktree for the branch');
  assert.equal(git(wt, 'rev-parse', 'HEAD'), one);
  assert.notEqual(one, two);
  git(proj, 'worktree', 'remove', '--force', wt);
  // A --base naming a branch origin lacks does not start: that is why the per-launch base is passed as --from.
  const refused = spawnSync(archon, ['workflow', 'run', 'probe', '--branch', 'probe-base', '--base', 'local-base', 'probe'], { cwd: proj, encoding: 'utf8', timeout: 240000, windowsHide: true });
  assert.notEqual(refused.status, 0);
  // 0.14.0 said "not found on remote 'origin'"; 0.17.1 names the branch it could not read.
  assert.match(refused.stdout + refused.stderr, /not found on remote 'origin'|Cannot read origin\/local-base, the base branch/);
  assert.equal(worktreeOf(proj, 'probe-base'), null);
});
