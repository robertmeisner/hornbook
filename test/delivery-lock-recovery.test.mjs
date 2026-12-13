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
import { recoverDeliveryLock } from '../src/delivery-lock-recovery.mjs';
import { acquireDeliveryLock } from '../src/task-launch.mjs';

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
    cwd, windowsHide: true, encoding: 'utf8', env: { ...process.env, HOME: home, HB_HOME: home, ARCHON_HOME: path.join(home, 'archon'), ...env },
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

test('unsafe recovery requests preserve the lock and explain the failed safeguard', () => {
  const { project, home, remote, lock, dir, cli } = fixture();
  fs.writeFileSync(lock, '');
  const p = cli(preview);
  assert.equal(p.status, 0, p.stderr);
  const { token } = JSON.parse(p.stdout);
  const refuse = (args, reason, env) => {
    const before = fs.readFileSync(lock);
    const r = cli(args, project, env);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, reason);
    assert.deepEqual(fs.readFileSync(lock), before);
  };
  refuse(preview.slice(0, 2), /explicit --as/, { HB_ACTOR: actor });
  refuse([...preview, '--expect-lock', token], /requires both/);
  refuse([...preview, '--confirm-inactive-everywhere'], /requires both/);
  refuse(apply(token), /workflow step/, { HB_READONLY: remote });
  refuse([...apply(token), '--force'], /usage/);
  refuse(apply('wrong'), /changed since preview/);
  for (const name of ['delivery.lock.42.takeover', 'delivery.lock.recovery', 'delivery-DH-1.lock', 'delivery-landing.lock',
    'start-DH-2.lock', 'build-DH-3.lock', 'admission.lock', 'launch-DH-1.json']) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '');
    refuse(apply(token), /conflicting|EEXIST/);
    fs.unlinkSync(file);
  }
  const other = fixture();
  const writer = clone(home, remote, 'writer');
  task(writer, ['role-default', 'coordinator=claude:new', '--channel', 'fixture change'], { as: 'human:robert' });
  const env = { HB_PROJECT: other.project, HB_FETCH_WINDOW: '3600' };
  refuse(apply(token), /current project coordinator/, env);
  refuse(preview, /current project coordinator/, env);
});

test('readable records, links and special files cannot qualify', () => {
  const { lock, cli } = fixture();
  const reject = reason => {
    const before = fs.lstatSync(lock);
    const r = cli(preview);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, reason);
    const result = JSON.parse(r.stdout);
    assert.equal(result.eligible, false);
    assert.equal(result.token, undefined);
    assert.equal(fs.lstatSync(lock).ino, before.ino);
  };
  for (const data of ['pid 123\n', 'null', '42', '{}', '{"identityVersion":2}']) {
    fs.writeFileSync(lock, data);
    reject(/legacy PID|parseable/);
    assert.equal(fs.readFileSync(lock, 'utf8'), data);
  }
  fs.writeFileSync(lock, '');
  fs.linkSync(lock, lock + '.other');
  reject(/single-link/);
  fs.unlinkSync(lock);
  fs.symlinkSync(lock + '.other', lock);
  reject(/single-link/);
  fs.unlinkSync(lock);
  fs.mkdirSync(lock);
  reject(/single-link/);
});

test('recovery rechecks identical replacements, byte changes and new activity after backup', t => {
  const { lock, project, home, dir } = fixture();
  const env = { HOME: home, HB_HOME: home, ARCHON_HOME: path.join(home, 'archon') };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const write = fs.writeFileSync;
  let change;
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (path.basename(file) !== 'delivery.lock' || file === lock) return write(file, ...args);
    const probe = acquireDeliveryLock(lock, 'DH-1', actor, 'probe', {});
    assert.match(probe.blocked.reason, /recovery in progress/);
    change(file);
    write(file, ...args);
  });
  const activity = path.join(dir, 'start-DH-1.lock');
  for (const action of ['replace', 'modify', 'backup collision', 'new launch']) {
    write(lock, 'broken');
    const { token } = recoverDeliveryLock(project, actor);
    let replacement;
    change = file => {
      if (action === 'replace') {
        fs.renameSync(lock, path.join(home, 'prior'));
        write(lock, 'broken');
        replacement = fs.statSync(lock).ino;
      } else if (action === 'modify') write(lock, 'changed');
      else if (action === 'backup collision') write(file, 'existing');
      else write(activity, '');
    };
    assert.throws(() => recoverDeliveryLock(project, actor, token, true), /changed|conflicting|EEXIST/);
    if (replacement) assert.equal(fs.statSync(lock).ino, replacement);
    assert.equal(fs.readFileSync(lock, 'utf8'), action === 'modify' ? 'changed' : 'broken');
    assert.equal(fs.existsSync(lock + '.recovery'), false);
  }
});
