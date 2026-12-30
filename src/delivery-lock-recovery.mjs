import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { workflowStep } from './agent-session.mjs';
import { taskScript } from './task-branch.mjs';
import { stateRel } from './names.mjs';
import { readActive, readLedger, verify } from './project.mjs';
import { git, run, sha256 } from './util.mjs';

const checks = 'Independently check for deliveries and launches in all sharing checkouts, hosts and containers. '
  + 'Stop all writers everywhere through recovery, including older tools and manual writes. '
  + 'If another writer replaces the lock and restoration fails, the replacement may remain private and the shared path may be empty. '
  + 'Keep delivery stopped until reconciliation.';
const stat = file => fs.lstatSync(file, { bigint: true });
const identity = s => `${s.dev}:${s.ino}:${s.birthtimeNs}`;
const version = s => `${identity(s)}:${s.ctimeNs}:${s.size}:${s.nlink}`;

export function authorize(project, actor, subject = 'a delivery lock') {
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('recovery requires explicit --as host:name');
  const script = stateRel(project, 'bin/task.mjs');
  const ledger = readLedger(project);
  if (!ledger.release || ledger.release !== readActive(project)?.release || !(ledger.files?.[script] || ledger.preexisting?.[script]) || verify(project).length)
    throw new Error('cannot verify the installed task reader');
  let start;
  try {
    start = taskScript(project, ['start', '--json'], { script: path.join(project, script), env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  } catch { throw new Error('cannot establish fresh project coordinator authority'); }
  if (!start?.ledger || start.coordinatorDefault !== actor) throw new Error('only the current project coordinator can recover ' + subject);
}

export function sameDirectory(a, b, paths = path) {
  return paths.isAbsolute(a) && paths.isAbsolute(b) && paths.normalize(a) === paths.normalize(b);
}

export function directory(project) {
  const common = commonDir(project);
  const reported = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!common || !reported.ok || !sameDirectory(reported.stdout.trimEnd(), common) || !sameDirectory(fs.realpathSync(common), common))
    throw new Error('unsafe or uncertain Git common directory');
  const dir = path.join(common, 'hb');
  if (!stat(dir).isDirectory()) throw new Error('unsafe delivery lock directory');
  return dir;
}

export function readRegular(file, links = 1n) {
  const before = stat(file);
  if (!before.isFile() || before.nlink !== links || (process.platform === 'win32'
    ? !before.ino || !sameDirectory(fs.realpathSync(file), path.resolve(file))
    : !fs.constants.O_NOFOLLOW))
    throw new Error('recovery requires a regular single-link file without symlinks and no-follow support');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const current = () => version(fs.fstatSync(fd, { bigint: true }));
    if (current() !== version(before)) throw new Error('lock changed while opening');
    const bytes = fs.readFileSync(fd);
    if (current() !== version(before) || version(stat(file)) !== version(before) || BigInt(bytes.length) !== before.size)
      throw new Error('lock changed while reading');
    return { bytes, info: before };
  } finally { fs.closeSync(fd); }
}

// Use the pinned working directory. Windows mode bits cannot restrict access to the backup.
export function windowsPrivacy(create, cwd) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    ${create ? `
      $acl = New-Object Security.AccessControl.DirectorySecurity
      $acl.SetAccessRuleProtection($true, $false)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
      [IO.Directory]::SetAccessControl('.', $acl)
    ` : ''}
    $acl = Get-Acl -LiteralPath '${create ? '.' : 'delivery.lock'}'
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if ($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }
  `;
  const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  if (!run(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { allowFail: true, cwd }).ok)
    throw new Error('cannot verify private recovery permissions on Windows');
}

function moveExclusive(candidate, lock, runMove) {
  const saved = identity(stat(candidate));
  if (process.platform === 'win32') {
    const shell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    runMove(shell, ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; [IO.File]::Move($env:HB_SAVED_LOCK, $env:HB_LOCK_PATH)"],
      { env: { ...process.env, HB_SAVED_LOCK: path.resolve(candidate), HB_LOCK_PATH: path.resolve(lock) } });
  } else {
    runMove('/bin/mv', [process.platform === 'linux' ? '-nT' : '-n', candidate, lock]);
  }
  if (identity(stat(lock)) !== saved || fs.lstatSync(candidate, { throwIfNoEntry: false }))
    throw new Error('cannot verify exclusive lock move');
}

function restoreReplacement(candidate, lock, runMove) {
  const saved = identity(stat(candidate));
  try { fs.linkSync(candidate, lock); }
  catch (error) {
    if (fs.lstatSync(lock, { throwIfNoEntry: false })) throw error;
    return moveExclusive(candidate, lock, runMove);
  }
  if (identity(stat(lock)) !== saved) throw new Error('restored lock changed');
  fs.unlinkSync(candidate);
}

export function recoverDeliveryLock(project, actor, expected, confirm = false, runMove = run) {
  if ((expected !== undefined) !== confirm) throw new Error('apply requires both --expect-lock and --confirm-inactive-everywhere');
  if (confirm && workflowStep(project)) throw new Error('a workflow step cannot recover its protected project');
  const dir = directory(project);
  authorize(project, actor);
  const lock = path.join(dir, 'delivery.lock');
  const marker = lock + '.recovery';
  let owner;
  function checkActivity() {
    for (const name of fs.readdirSync(dir)) {
      if (name === 'delivery.lock' || (owner && name === 'delivery.lock.recovery')) continue;
      if (/\.takeover$|^(?:delivery|start-|build-|admission).*\.lock(?:\.|$)|^launch-.*\.json/.test(name))
        throw new Error('conflicting delivery, takeover, recovery or launch evidence: ' + name);
    }
    if (owner && identity(stat(marker)) !== owner) throw new Error('recovery marker changed');
  }
  function inspect() {
    if (directory(project) !== dir) throw new Error('delivery lock directory changed');
    const parent = identity(stat(dir));
    const { bytes, info } = readRegular(lock);
    const raw = bytes.toString();
    if (/^\s*pid\s+\d+\s*$/.test(raw)) throw new Error('legacy PID lock is ineligible');
    let parsed = true;
    try { JSON.parse(raw); } catch { parsed = false; }
    if (parsed) throw new Error('parseable delivery lock is ineligible');
    const token = sha256(JSON.stringify([dir, parent, version(info), sha256(bytes)]));
    if (confirm && token !== expected) throw new Error('delivery lock or directory changed since preview');
    checkActivity();
    if (identity(stat(dir)) !== parent || version(stat(lock)) !== version(info)) throw new Error('delivery lock changed');
    return { token, bytes, info, parent };
  }
  if (!confirm) {
    try { return { lock, eligible: true, checks, token: inspect().token }; }
    catch (error) { return { lock, eligible: false, checks, reason: error.message }; }
  }
  try { fs.mkdirSync(marker, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('conflicting recovery marker at ' + marker);
    throw error;
  }
  owner = identity(stat(marker));
  const previous = process.cwd();
  let release = true;
  try {
    const { bytes, info, parent } = inspect();
    const folder = fs.mkdtempSync(path.join(dir, 'recovered-'));
    const pinned = identity(stat(folder));
    // Relative operations stay in the same directory even if its public name is exchanged.
    process.chdir(folder);
    const checkFolder = () => {
      const current = stat(folder);
      if (!current.isDirectory() || identity(current) !== pinned || identity(stat('.')) !== pinned)
        throw new Error('backup directory changed');
    };
    checkFolder();
    if (process.platform === 'win32') windowsPrivacy(true);
    else if (stat('.').mode & 0o077n) throw new Error('backup directory is not private');
    const backup = 'delivery.lock';
    fs.writeFileSync(backup, bytes, { flag: 'wx', mode: 0o600, flush: true });
    checkFolder();
    const copy = readRegular(backup);
    if (process.platform === 'win32') windowsPrivacy(false);
    else if (copy.info.mode & 0o077n) throw new Error('backup is not private');
    if (!copy.bytes.equals(bytes)) throw new Error('private lock backup verification failed');
    const verifyBackup = () => {
      checkFolder();
      if (version(stat(backup)) !== version(copy.info)) throw new Error('backup changed before retirement');
    };
    inspect();
    verifyBackup();
    let retired = 'pin-' + randomUUID();
    if (fs.readdirSync('.').some(name => name !== backup)) throw new Error('unexpected file in backup directory');
    // Pin without moving the shared name. A failed check only needs to undo our private link.
    const candidate = 'candidate-' + randomUUID();
    let captured = false;
    fs.linkSync(lock, retired);
    try {
      const pinnedLock = readRegular(retired, 2n);
      if (identity(pinnedLock.info) !== identity(info) || !bytes.equals(pinnedLock.bytes))
        throw new Error('lock replaced during retirement');
      // Exercise the no-clobber fallback on our private pin before risking the shared entry.
      const original = 'original-' + randomUUID();
      moveExclusive(retired, original, runMove);
      retired = original;
      const verified = readRegular(retired, 2n);
      if (identity(verified.info) !== identity(info) || !bytes.equals(verified.bytes))
        throw new Error('lock replaced during retirement');
      verifyBackup();
      checkActivity();
      if (identity(stat(dir)) !== parent || version(stat(lock)) !== version(verified.info))
        throw new Error('delivery lock replaced before retirement');
      // Capture the actual directory entry atomically. Never unlink the shared name.
      fs.renameSync(lock, candidate);
      captured = true;
      if (identity(stat(candidate)) !== identity(info)) throw new Error('delivery lock replaced at retirement');
      if (!readRegular(candidate, 2n).bytes.equals(bytes)) throw new Error('delivery lock changed at retirement');
      verifyBackup();
      checkActivity();
      if (fs.lstatSync(lock, { throwIfNoEntry: false })) throw new Error('another delivery lock appeared');
      fs.unlinkSync(retired);
    } catch (error) {
      release = false;
      if (captured) {
        try { restoreReplacement(candidate, lock, runMove); }
        catch (failure) {
          throw new Error(`could not restore delivery lock. Preserve ${marker} and ${path.join(folder, candidate)}. Keep delivery stopped until reconciliation.`, { cause: failure });
        }
      }
      try { fs.unlinkSync(retired); }
      catch (failure) {
        throw new Error(`could not release private link (${failure.code}). Preserve ${marker} and ${path.join(folder, retired)}. Keep delivery stopped until reconciliation.`);
      }
      release = true;
      throw error;
    }
    return { lock, backup: path.join(folder, backup), nextAction: 'Retry the requested delivery after resolution.' };
  } finally {
    process.chdir(previous);
    if (release && identity(stat(marker)) === owner) fs.rmdirSync(marker);
  }
}
