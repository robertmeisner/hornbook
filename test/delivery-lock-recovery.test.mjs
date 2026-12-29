import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setup, git, task, clone } from './backlog-helpers.mjs';
import { surfaceFiles } from '../src/project.mjs';
import { hashFile, run, treeHash, writeJson } from '../src/util.mjs';
import { builderIdentity } from '../src/identity.mjs';
import { importHost } from '../src/host.mjs';
import { recoverDeliveryLock, sameDirectory } from '../src/delivery-lock-recovery.mjs';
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
      for (const line of [result.reason + result.nextAction, r.stderr.trim().split('\n').slice(-2).join(' ')]) {
        assert.ok(line.includes(lock) && line.includes(id), line);
        assert.match(line, /unknown holder|holder is unknown/);
        assert.match(line, /checkouts.*hosts.*containers.*hb recover delivery-lock --as/);
        assert.doesNotMatch(line, /private-damage|hb task status|end it yourself|remove .*by hand|\brm\s|\bkill\s/i);
      }
      assert.equal(fs.readFileSync(lock, 'utf8'), data);
    }
  }
});

test('Windows Git separators resolve to the same directory but another drive or project does not', () => {
  const native = String.raw`C:\project\.git`;
  assert.ok(sameDirectory('C:/project/.git', native, path.win32));
  for (const other of ['D:/project/.git', 'C:/other/.git', 'C:project/.git'])
    assert.equal(sameDirectory(other, native, path.win32), false);
});

test('linked checkout previews the shared file and confirmed recovery preserves binary bytes', () => {
  const { cli, project, home, lock } = fixture();
  const ledgerPath = path.join(project, '.harness/ledger.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const reader = '.harness/bin/task.mjs';
  ledger.preexisting[reader] = ledger.files[reader];
  delete ledger.files[reader];
  writeJson(ledgerPath, ledger);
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
  assert.match(result.checks, /all writers.*older tools.*manual writes/i);
  assert.match(result.checks, /replacement.*private.*shared path.*empty/i);
  assert.match(result.checks, /keep delivery stopped until reconciliation/i);
  assert.equal(fs.statSync(lock).ino, before.ino);
  assert.deepEqual(fs.readFileSync(lock), bytes);
  const a = cli(apply(result.token));
  assert.equal(a.status, 0, a.stderr);
  const { backup } = JSON.parse(a.stdout);
  assert.deepEqual(fs.readFileSync(backup), bytes);
  if (process.platform === 'win32') {
    const acl = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `
      $ErrorActionPreference = 'Stop'
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
      $rules = (Get-Acl -LiteralPath $env:BACKUP).GetAccessRules($true, $true, $sid.GetType())
      if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value) { exit 1 }
    `], { windowsHide: true, encoding: 'utf8', env: { ...process.env, BACKUP: backup } });
    assert.equal(acl.status, 0, acl.stderr);
  } else assert.equal(fs.statSync(backup).mode & 0o077, 0);
  assert.deepEqual(acquireDeliveryLock(lock, 'DH-1', actor, 'new holder', {}), { tookOver: null });
  assert.equal(fs.readFileSync(lock, 'utf8'), 'new holder');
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
  fs.renameSync(lock, lock + '-prior');
  fs.writeFileSync(lock, '');
  const replacement = fs.statSync(lock).ino;
  refuse(apply(token), /changed since preview/);
  assert.equal(fs.statSync(lock).ino, replacement);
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
  if (process.platform === 'win32') fs.symlinkSync(path.dirname(lock), lock, 'junction');
  else fs.symlinkSync(lock + '.other', lock);
  reject(/single-link/);
  fs.unlinkSync(lock);
  fs.mkdirSync(lock);
  reject(/single-link/);
});

function isolated(t) {
  const { lock, project, home, dir } = fixture();
  const env = { HOME: home, HB_HOME: home, ARCHON_HOME: path.join(home, 'archon') };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  return { lock, project, home, dir };
}

test('recovery rechecks identical replacements, byte changes and new activity after backup', t => {
  const { lock, project, home, dir } = isolated(t);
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

test('late replacement stays at the shared path even when restoration and private cleanup are denied', t => {
  const { project, home, lock } = isolated(t);
  const { renameSync, linkSync, unlinkSync } = fs;
  let replacement, retired, deny = false;
  const replace = (from, to) => {
    if (from !== lock) return;
    renameSync(lock, path.join(home, 'prior-' + replacement));
    fs.writeFileSync(lock, 'broken');
    replacement = fs.statSync(lock).ino;
    retired = path.resolve(to);
  };
  const denied = () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  t.mock.method(fs, 'renameSync', (from, to) => {
    replace(from, to);
    renameSync(from, to);
  });
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (deny && to === lock) denied();
    replace(from, to);
    linkSync(from, to);
  });
  t.mock.method(fs, 'unlinkSync', file => {
    if (deny && path.resolve(file) === retired) denied();
    unlinkSync(file);
  });
  fs.writeFileSync(lock, 'broken');
  const recover = () => recoverDeliveryLock(project, actor, recoverDeliveryLock(project, actor).token, true);
  assert.throws(recover, /replaced/);
  assert.equal(fs.statSync(lock).ino, replacement);
  assert.equal(fs.statSync(lock).nlink, 1);
  deny = true;
  assert.throws(recover, /EPERM/);
  assert.equal(fs.statSync(lock).ino, replacement);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'broken');
  assert.equal(fs.statSync(retired).ino, replacement);
  assert.match(acquireDeliveryLock(lock, 'DH-1', actor, 'probe', {}).blocked.reason, /recovery in progress/);
});

test('a replaced recovery folder cannot redirect backup or overwrite another original', t => {
  const { project, lock, home } = isolated(t);
  fs.writeFileSync(lock, 'broken');
  const { token } = recoverDeliveryLock(project, actor);
  const outside = path.join(home, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'original'), 'untouched');
  const make = fs.mkdtempSync;
  let folder;
  t.mock.method(fs, 'mkdtempSync', prefix => folder = make(prefix));
  const write = fs.writeFileSync;
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (folder && path.basename(file) === 'delivery.lock') {
      fs.renameSync(folder, folder + '-saved');
      fs.symlinkSync(outside, folder, 'junction');
    }
    write(file, ...args);
  });
  assert.throws(() => recoverDeliveryLock(project, actor, token, true), /changed|EPERM|EBUSY/);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'broken');
  assert.deepEqual(fs.readdirSync(outside), ['original']);
  assert.equal(fs.readFileSync(path.join(outside, 'original'), 'utf8'), 'untouched');
});

test('the final retirement operation preserves identical and readable replacements', t => {
  const { project, home, lock } = isolated(t);
  const { renameSync, unlinkSync, linkSync } = fs;
  let replacement, contents, denyLink;
  const swap = file => {
    if (file !== lock) return;
    renameSync(lock, path.join(home, 'prior-' + replacement));
    fs.writeFileSync(lock, contents, { flag: 'wx' });
    replacement = fs.statSync(lock).ino;
  };
  t.mock.method(fs, 'unlinkSync', file => { swap(file); unlinkSync(file); });
  t.mock.method(fs, 'renameSync', (from, to) => { swap(from); renameSync(from, to); });
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (denyLink && to === lock) throw Object.assign(new Error(denyLink), { code: denyLink });
    linkSync(from, to);
  });
  for ([contents, denyLink] of [['broken', 'EPERM'], ['broken', 'ENOSPC'], ['{"host":"other","pid":123}', null]]) {
    fs.writeFileSync(lock, 'broken');
    const { token } = recoverDeliveryLock(project, actor);
    assert.throws(() => recoverDeliveryLock(project, actor, token, true), /replaced/);
    assert.equal(fs.statSync(lock).ino, replacement);
    assert.equal(fs.statSync(lock).nlink, 1);
    assert.equal(fs.readFileSync(lock, 'utf8'), contents);
  }
});

function checkStranded(message, lock, captured) {
  assert.ok(fs.existsSync(lock + '.recovery'));
  assert.match(acquireDeliveryLock(lock, 'DH-1', actor, 'probe', {}).blocked.reason, /recovery in progress/);
  assert.ok(message.includes(lock + '.recovery') && message.includes(captured), message);
  assert.match(message, /keep delivery stopped until reconciliation/i);
}

test('rollback preserves both a captured replacement and a newer arrival', t => {
  const { project, home, lock } = isolated(t);
  fs.writeFileSync(lock, 'broken');
  const { token } = recoverDeliveryLock(project, actor);
  const rename = fs.renameSync;
  let saved, replacement, message;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from !== lock) return rename(from, to);
    rename(lock, path.join(home, 'prior'));
    fs.writeFileSync(lock, 'first');
    replacement = fs.statSync(lock).ino;
    saved = path.resolve(to);
    rename(from, to);
    fs.writeFileSync(lock, 'second');
  });
  assert.throws(() => recoverDeliveryLock(project, actor, token, true), error => {
    message = error.message;
    return message.includes('could not restore');
  });
  assert.equal(fs.statSync(saved).ino, replacement);
  assert.equal(fs.readFileSync(saved, 'utf8'), 'first');
  assert.equal(fs.readFileSync(lock, 'utf8'), 'second');
  checkStranded(message, lock, saved);
});

for (const late of [false, true]) test('unavailable restore operations ' + (late ? 'after capture retain evidence and exclusion' : 'before capture leave the lock in place'), t => {
  const { project, lock } = isolated(t);
  fs.writeFileSync(lock, 'broken');
  const { token } = recoverDeliveryLock(project, actor);
  const original = fs.statSync(lock);
  const rename = fs.renameSync;
  let captured, replacement;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (from === lock) {
      rename(lock, lock + '-prior');
      fs.writeFileSync(lock, 'broken', { flag: 'wx' });
      replacement = fs.statSync(lock).ino;
      captured = path.resolve(to);
    }
    rename(from, to);
  });
  const runMove = (command, args, options) => {
    if (late && !captured) return run(command, args, options);
    const destination = options?.env.HB_LOCK_PATH ?? args.at(-1);
    if (late) assert.equal(destination, lock);
    else assert.match(path.basename(destination), /^original-/);
    throw new Error('move unavailable');
  };
  const link = fs.linkSync;
  t.mock.method(fs, 'linkSync', (from, to) => {
    if (to === lock) throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
    link(from, to);
  });
  const recover = () => recoverDeliveryLock(project, actor, token, true, runMove);
  if (late) {
    let message;
    assert.throws(recover, error => {
      message = error.message;
      return message.includes('could not restore') && error.cause.message === 'move unavailable';
    });
    assert.equal(fs.statSync(captured).ino, replacement);
    assert.equal(fs.statSync(captured).nlink, 1);
    assert.equal(fs.readFileSync(captured, 'utf8'), 'broken');
    assert.equal(fs.readFileSync(path.join(path.dirname(captured), 'delivery.lock'), 'utf8'), 'broken');
    assert.equal(fs.existsSync(lock), false);
    checkStranded(message, lock, captured);
    assert.equal(fs.existsSync(lock), false);
    return;
  }
  assert.throws(recover, /move unavailable|cannot verify/);
  assert.equal(captured, undefined);
  assert.equal(fs.statSync(lock).ino, original.ino);
  assert.equal(fs.statSync(lock).nlink, 1);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'broken');
});
