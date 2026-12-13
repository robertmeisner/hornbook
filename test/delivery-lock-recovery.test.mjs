import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setup, git, task, clone } from './backlog-helpers.mjs';
import { surfaceFiles } from '../src/project.mjs';
import { hashFile, treeHash, writeJson } from '../src/util.mjs';
import { builderIdentity } from '../src/identity.mjs';
import { importHost } from '../src/host.mjs';

const root = path.resolve(import.meta.dirname, '..');
const actor = 'claude:coord';
const preview = ['recover', 'delivery-lock', '--as', actor];
const apply = token => [...preview, '--expect-lock', token, '--confirm-inactive-everywhere'];

function fixture() {
  const { project, root: home, remote } = setup(1);
  task(project, ['role-default', 'coordinator=' + actor, '--channel', 'fixture'], { as: 'human:robert' });
  const builder = builderIdentity();
  importHost(root, builder, { HB_HOME: home });
  const files = Object.fromEntries(surfaceFiles(project).map(f => [f, hashFile(path.join(project, f))]));
  writeJson(path.join(project, '.harness/ledger.json'), { release: 'test', files, preexisting: {}, reused: {} });
  const rel = path.join(project, '.harness/releases/test');
  fs.cpSync(path.join(project, '.harness/bin'), path.join(rel, 'bin'), { recursive: true });
  const content = treeHash(rel);
  writeJson(path.join(rel, 'release.json'), { id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: {} });
  writeJson(path.join(project, '.harness/active.json'), { release: 'test', content, lockFingerprint: 'lock', builder });
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin');
  git(project, 'commit', '-qm', 'install');
  const dir = path.join(project, '.git/hb');
  fs.mkdirSync(dir, { recursive: true });
  const cli = (args, cwd = project, env = {}) => spawnSync(process.execPath, [path.join(root, 'bin/hb.mjs'), ...args], {
    cwd, encoding: 'utf8', env: { ...process.env, HOME: home, HB_HOME: home, ARCHON_HOME: path.join(home, 'archon'), ...env },
  });
  return { cli, project, home, remote, dir, lock: path.join(dir, 'delivery.lock') };
}

test('two blocked requests distinguish the requested task from the unknown holder', () => {
  const { cli, lock } = fixture();
  for (const data of ['', 'private-damage']) {
    fs.writeFileSync(lock, data);
    for (const id of ['DH-1', 'DH-2']) {
      const r = cli(['deliver', id, '--as', actor]);
      assert.equal(r.status, 1, r.stderr);
      assert.ok(r.stdout, r.stderr);
      const result = JSON.parse(r.stdout);
      assert.equal(result.outcome, 'blocked');
      assert.equal(result.task, id);
      for (const line of [result.reason + result.nextAction, r.stderr.trim().split('\n').at(-1)]) {
        assert.ok(line.includes(lock) && line.includes(id), line);
        assert.match(line, /unknown holder|holder is unknown/);
        assert.match(line, /checkouts.*hosts.*containers.*hb recover delivery-lock --as/);
        assert.doesNotMatch(line, /private-damage|hb task status/);
      }
      assert.equal(fs.readFileSync(lock, 'utf8'), data);
    }
  }
});

test('linked checkout previews the shared file and confirmed recovery preserves binary bytes', () => {
  const { cli, project, home, lock } = fixture();
  const linked = path.join(home, 'linked');
  git(project, 'worktree', 'add', '-q', '--detach', linked);
  const bytes = Buffer.from([255, 0, 123]);
  fs.writeFileSync(lock, bytes);
  const before = fs.statSync(lock);
  const p = cli(preview, linked);
  assert.equal(p.status, 0, p.stderr);
  const result = JSON.parse(p.stdout);
  assert.equal(result.lock, lock);
  assert.equal(result.eligible, true);
  assert.match(result.checks, /checkouts.*hosts.*containers/);
  assert.equal(fs.statSync(lock).ino, before.ino);
  assert.deepEqual(fs.readFileSync(lock), bytes);
  const a = cli(apply(result.token));
  assert.equal(a.status, 0, a.stderr);
  const { backup } = JSON.parse(a.stdout);
  assert.deepEqual(fs.readFileSync(backup), bytes);
  assert.equal(fs.statSync(backup).mode & 0o077, 0);
  fs.writeFileSync(lock, 'new holder', { flag: 'wx' });
  assert.deepEqual(fs.readFileSync(backup), bytes);
});
