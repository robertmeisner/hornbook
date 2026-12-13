import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { workflowStep } from './agent-session.mjs';
import { taskScript } from './archon.mjs';
import { stateRel } from './names.mjs';
import { readActive, readLedger, verify } from './project.mjs';
import { git, sha256 } from './util.mjs';

const checks = 'Independently check for deliveries and launches in all sharing checkouts, hosts and containers. Keep delivery stopped everywhere through recovery.';
const stat = file => fs.lstatSync(file, { bigint: true });
const identity = s => `${s.dev}:${s.ino}:${s.birthtimeNs}`;
const version = s => `${identity(s)}:${s.ctimeNs}:${s.size}:${s.nlink}`;

function authorize(project, actor) {
  if (!/^[a-z]+:\S+$/.test(actor ?? '')) throw new Error('recovery requires explicit --as host:name');
  const script = stateRel(project, 'bin/task.mjs');
  const ledger = readLedger(project);
  if (!ledger.release || ledger.release !== readActive(project)?.release || !ledger.files?.[script] || verify(project).length)
    throw new Error('cannot verify the installed task reader');
  let start;
  try {
    start = taskScript(project, ['start', '--json'], { script: path.join(project, script), env: { ...process.env, HB_FETCH_WINDOW: '0' } });
  } catch { throw new Error('cannot establish fresh project coordinator authority'); }
  if (!start?.ledger || start.coordinatorDefault !== actor) throw new Error('only the current project coordinator can recover a delivery lock');
}

function directory(project) {
  const common = commonDir(project);
  const reported = git(project, 'rev-parse', '--path-format=absolute', '--git-common-dir');
  if (!common || !reported.ok || reported.stdout.trimEnd() !== common || fs.realpathSync(common) !== common)
    throw new Error('unsafe or uncertain Git common directory');
  const dir = path.join(common, 'hb');
  if (!stat(dir).isDirectory()) throw new Error('unsafe delivery lock directory');
  return dir;
}

function readRegular(file) {
  const before = stat(file);
  if (!before.isFile() || before.nlink !== 1n || !fs.constants.O_NOFOLLOW)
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

export function recoverDeliveryLock(project, actor, expected, confirm = false) {
  if ((expected !== undefined) !== confirm) throw new Error('apply requires both --expect-lock and --confirm-inactive-everywhere');
  if (confirm && workflowStep(project)) throw new Error('a workflow step cannot recover its protected project');
  const dir = directory(project);
  authorize(project, actor);
  const lock = path.join(dir, 'delivery.lock');
  const marker = lock + '.recovery';
  let owner;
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
    for (const name of fs.readdirSync(dir)) {
      if (name === 'delivery.lock' || (owner && name === 'delivery.lock.recovery')) continue;
      if (/\.takeover$|^(?:delivery|start-|build-|admission).*\.lock(?:\.|$)|^launch-.*\.json/.test(name))
        throw new Error('conflicting delivery, takeover, recovery or launch evidence: ' + name);
    }
    if (owner && identity(stat(marker)) !== owner) throw new Error('recovery marker changed');
    if (identity(stat(dir)) !== parent || version(stat(lock)) !== version(info)) throw new Error('delivery lock changed');
    return { token, bytes, info };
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
  try {
    const { bytes, info } = inspect();
    const folder = fs.mkdtempSync(path.join(dir, 'recovered-'));
    const backup = path.join(folder, 'delivery.lock');
    fs.writeFileSync(backup, bytes, { flag: 'wx', mode: 0o600, flush: true });
    const copy = readRegular(backup);
    if (!copy.bytes.equals(bytes) || (copy.info.mode & 0o077n)) throw new Error('private lock backup verification failed');
    inspect();
    // Keep the retired inode so even an out-of-protocol replacement at rename cannot be destroyed.
    if (version(stat(backup)) !== version(copy.info)) throw new Error('backup changed before retirement');
    const retired = path.join(folder, 'original');
    fs.renameSync(lock, retired);
    try {
      const moved = readRegular(retired);
      if (identity(moved.info) !== identity(info) || !bytes.equals(moved.bytes)) throw new Error('lock replaced during retirement');
    } catch (error) {
      fs.linkSync(retired, lock);
      throw error;
    }
    return { lock, backup, nextAction: 'Retry the requested delivery after resolution.' };
  } finally {
    if (identity(stat(marker)) === owner) fs.rmdirSync(marker);
  }
}
