// One root for every temporary folder the tests make: HB_TEST_TMP when it is set and not empty, otherwise on Linux a folder in
// memory, /dev/shm/hb-test-tmp-<uid>, when that is safe (DH-1726: the suite's scratch writes slowed every build's disk), and
// otherwise ~/.dev-harness/test-tmp. The disk root is test scratch space, not harness store content, although it sits in
// ~/.dev-harness; a person can exclude that one folder from antivirus scanning. A runner that may not write to the home folder
// (for example a sandboxed agent) sets HB_TEST_TMP to a folder it may write to. A relative HB_TEST_TMP is resolved against the
// runner's working folder, and the resolved root is written back to HB_TEST_TMP so a child process started in another folder
// uses the same root. testRoot only chooses, from facts a test can inject; prepareTestRoot makes the root, and
// test/temp-root.mjs and test/run-suite.mjs call it. Node built-ins only: tests copy this file alone beside the runner.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const SHM = '/dev/shm';
const TMPFS = 0x01021994;
export const RAM_MIN_FREE = 2 * 1024 ** 3;
export const ramRoot = (uid) => path.posix.join(SHM, `hb-test-tmp-${uid}`);
export const diskRoot = (home) => path.join(home, '.dev-harness', 'test-tmp');
// The backlog fixture cache (test/backlog-helpers.mjs) is reused across runs, so it stays on disk: under HB_TEST_TMP when the
// caller sets it, else under ~/.dev-harness/test-tmp. The outermost process names it in HB_TEST_FIXTURES for every test process.
export const fixturesFolder = (env, home) => path.join(env.HB_TEST_TMP ? path.resolve(env.HB_TEST_TMP) : diskRoot(home), 'backlog-fixtures');

// The facts the choice reads. folder is the RAM root's lstat: null when absent, else its kind, owner and mode bits.
export function machineFacts() {
  const facts = { platform: process.platform, uid: process.getuid?.() ?? null, shmType: null, shmFree: 0, shmNoexec: true, shmWritable: false, folder: null };
  if (facts.platform !== 'linux' || facts.uid === null) return facts;
  try {
    const s = fs.statfsSync(SHM);
    facts.shmType = s.type;
    facts.shmFree = s.bavail * s.bsize;
  } catch { return facts; }
  try {
    // The last mount on the folder is the one in effect.
    const opts = fs.readFileSync('/proc/self/mounts', 'utf8').split('\n').map((l) => l.split(' ')).filter((f) => f[1] === SHM).pop()?.[3];
    if (opts !== undefined) facts.shmNoexec = opts.split(',').includes('noexec');
  } catch {}
  try { fs.accessSync(SHM, fs.constants.W_OK); facts.shmWritable = true; } catch {}
  facts.folder = folderFacts(ramRoot(facts.uid));
  return facts;
}

function folderFacts(dir) {
  try {
    const st = fs.lstatSync(dir);
    return { kind: st.isSymbolicLink() ? 'symlink' : st.isDirectory() ? 'directory' : 'other', uid: st.uid, mode: st.mode & 0o7777 };
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    return { kind: 'unreadable' };
  }
}

// A folder someone else made in the shared /dev/shm, or a link out of it, never becomes the root.
const ownFolder = (folder, uid) => folder.kind === 'directory' && folder.uid === uid && folder.mode === 0o700;
const ramSafe = (f) => f.platform === 'linux' && f.uid !== null && f.shmType === TMPFS && !f.shmNoexec && f.shmWritable
  && f.shmFree >= RAM_MIN_FREE && (f.folder === null || ownFolder(f.folder, f.uid));

export function testRoot(env, home, facts) {
  if (env.HB_TEST_TMP) return path.resolve(env.HB_TEST_TMP);
  const f = facts ?? machineFacts();
  return ramSafe(f) ? ramRoot(f.uid) : diskRoot(home);
}

// Makes the root testRoot chooses and returns it: the RAM root with mode 0700, checked again with lstat after it is made, and
// the disk root when that check fails. Call it before anything is made under the root.
export function prepareTestRoot(env, home, facts) {
  const f = env.HB_TEST_TMP ? null : facts ?? machineFacts();
  const root = testRoot(env, home, f ?? undefined);
  if (f && root === ramRoot(f.uid)) {
    try {
      fs.mkdirSync(root, { mode: 0o700 });
      fs.chmodSync(root, 0o700); // the umask may have narrowed the mode
    } catch (e) { if (e.code !== 'EEXIST') return makeDisk(home); }
    const folder = folderFacts(root);
    return folder && ownFolder(folder, f.uid) ? root : makeDisk(home);
  }
  fs.mkdirSync(root, { recursive: true });
  return root;
}

function makeDisk(home) {
  const root = diskRoot(home);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

// The table this process has its number in: '' where the system has one, on Linux the number of the PID namespace (a sandbox
// or a container has one of its own), and null when that cannot be read.
function processTable() {
  if (process.platform !== 'linux') return '';
  try { return /\d+/.exec(fs.readlinkSync('/proc/self/ns/pid'))?.[0] ?? null; } catch { return null; }
}

// The prefix for fs.mkdtempSync of a folder directly under the root (DH-3156): `<start>p<process id>[-<process table>].`, so the
// next run can tell whether its maker has ended. No mkdtemp name without it has a dot before its six last characters.
export function madeHere(start) {
  const table = processTable();
  return table === null ? start : `${start}p${process.pid}${table && `-${table}`}.`;
}

// Whether the process that made the folder of this name has ended; null when the name does not tell, or tells a process of
// another table. A number another program has taken since counts as its maker, so that folder stays until that program ends.
// shortcut: two computers that share one home on a network can have equal table numbers; add the computer's name if that occurs.
export function makerEnded(name) {
  const [, pid, table = ''] = /[ -]p(\d+)(?:-(\d+))?\.\w{6}$/.exec(name) ?? [];
  if (!pid || table !== processTable()) return null;
  try { process.kill(Number(pid), 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

// The folder under the root that holds one copy of each stand-in binary (test/stand-in-binary.mjs), and the name of a source's
// copy there: its real path, size and modification time, so a changed or other binary gets a copy of its own.
export const STAND_INS = 'stand-ins';
export function standInKey(source) {
  const real = fs.realpathSync(source);
  const st = fs.statSync(real);
  return createHash('sha256').update(`${real}\0${st.size}\0${st.mtimeMs}`).digest('hex').slice(0, 20);
}
