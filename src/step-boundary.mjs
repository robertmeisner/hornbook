import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { stateRel, sharedWorkflowFile } from './names.mjs';
import { toolPath } from './tools.mjs';
import { readJson, storeDir, writeJsonAtomic } from './util.mjs';

export const BOUNDARY_WORKFLOW = 'hornbook-recheck';
const provider = 'coleam00/Archon/plugins/provider-codex';
const plugin = 'archon-provider-codex';
const archonCommit = '8def159a6b2c23e832a5283b4131cfffd9af9344';
const archonHash = '996d9989933bd7214645840723c48a803e781256435a0f0d22eb4fe645985bab';
const providerHash = '40813c6ba7d8960f9dd9e8a5d0b38467aff789497f4090071817a94f4b661adb';
const pin = '0.14.0';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cleanEnv = {
  PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0', DO_NOT_TRACK: '1',
};
const runEnv = {
  ...cleanEnv, PATH: '/tools:/usr/bin:/bin', HOME: '/home', CODEX_HOME: '/home/codex',
  ARCHON_HOME: '/archon', TMPDIR: '/tmp',
  CODEX_BIN_PATH: '/tools/codex', HB_STEP_BOUNDARY_SELECTION: '/input/selection.json', HB_READONLY: '1',
  GIT_OPTIONAL_LOCKS: '0', GIT_OBJECT_DIRECTORY: '/tmp/objects', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/work/.git/objects',
};

// The shell and all its operands are host-selected. It runs before any run-owned command.
// The PID namespace is also the cleanup boundary, including descendants that changed process groups.
const mountScript = `
root=$1
state=$2
shift 2
cd /
ro() {
  /usr/bin/mount --bind "$1" "$2"
  /usr/bin/mount -o remount,bind,ro,nosuid,nodev "$2"
}
/usr/bin/mount --bind "$root" "$root"
for system in bin lib/x86_64-linux-gnu lib/git-core lib64 share/git-core; do
  ro "/usr/$system" "$root/usr/$system"
done
/usr/bin/mount -t proc -o ro,nosuid,nodev,noexec proc "$root/proc"
for device in null urandom zero; do
  /usr/bin/mount --bind "/dev/$device" "$root/dev/$device"
done
for writable in work home archon tmp; do
  /usr/bin/mount --bind "$root/$writable" "$root/$writable"
  /usr/bin/mount -o remount,bind,nosuid,nodev "$root/$writable"
done
ro "$root/work/.git" "$root/work/.git"
ro "$root/archon/plugins" "$root/archon/plugins"
ro "$root/archon/.env" "$root/archon/.env"
if [ -n "$state" ]; then
  ro "$root/work/$state" "$root/work/$state"
  ro "$root/work/.archon" "$root/work/.archon"
fi
/usr/bin/mount -o remount,bind,ro,nosuid,nodev "$root"
exec /usr/sbin/chroot "$root" /usr/bin/setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all /usr/bin/sh -ec 'cd /work; exec "$@"' hb "$@"
`;

function rootLayout(root) {
  for (const dir of ['usr/bin', 'usr/lib/x86_64-linux-gnu', 'usr/lib/git-core', 'usr/lib64', 'usr/share/git-core',
    'proc', 'dev', 'etc', 'tools', 'input', 'work/.git', 'home/codex', 'archon/plugins', 'tmp']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const dir of ['bin', 'lib', 'lib64']) fs.symlinkSync(`usr/${dir}`, path.join(root, dir));
  for (const name of ['null', 'urandom', 'zero']) fs.writeFileSync(path.join(root, 'dev', name), '');
  fs.writeFileSync(path.join(root, 'etc/passwd'), 'hb-review:x:0:0:Review runtime:/home:/bin/sh\n');
  fs.writeFileSync(path.join(root, 'etc/group'), 'hb-review:x:0:\n');
  fs.writeFileSync(path.join(root, 'archon/.env'), '');
  for (const name of ['resolv.conf', 'hosts', 'ssl/certs/ca-certificates.crt']) {
    if (fs.existsSync(`/etc/${name}`)) copy(`/etc/${name}`, path.join(root, 'etc', name));
  }
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
}

export function boundaryCommand(root, args, state = '') {
  // Mountpoint paths are fixed and cannot be renamed from the running namespace.
  for (const name of ['', 'work', 'work/.git', 'archon', 'archon/plugins', 'usr', 'proc', 'dev', 'home', 'tmp',
    ...(state ? [`work/${state}`, 'work/.archon'] : [])]) {
    if (!fs.lstatSync(path.join(root, name)).isDirectory()) throw new Error('protected runtime mountpoint changed');
  }
  requireFile(path.join(root, 'archon/.env'));
  return {
    bin: '/usr/bin/unshare',
    args: ['--user', '--map-root-user', '--mount', '--pid', '--ipc', '--fork', '--kill-child=SIGKILL', '--propagation', 'private',
      '/usr/bin/sh', '-ec', mountScript, 'hb', root, state, ...args],
    env: runEnv,
  };
}

export function boundaryExec(root, args, timeout = 30000, state) {
  const cmd = boundaryCommand(root, args, state);
  return spawnSync(cmd.bin, cmd.args, { env: cmd.env, timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true });
}

export function probeBoundary() {
  const root = fs.mkdtempSync(path.join(process.env.HB_TEST_TMP || '/tmp', 'hb-step-boundary-probe-'));
  try {
    rootLayout(root);
    const marker = path.join(root, 'outside');
    fs.writeFileSync(marker, 'original');
    fs.symlinkSync('/outside', path.join(root, 'work/link'));
    const check = boundaryExec(root, ['/bin/sh', '-ec', `
      test "$$" = 1
      /usr/bin/grep -Eq '^CapEff:[[:space:]]*0+$' /proc/self/status
      /usr/bin/grep -Eq '^NoNewPrivs:[[:space:]]*1$' /proc/self/status
      test ! -e "$1"
      ! (echo changed > /work/link)
      ! (echo changed > /work/.git/ref)
      touch /work/ok /home/ok /archon/ok /tmp/ok
    `, 'hb', marker], 10000);
    if (check.status !== 0) throw new Error(`Linux boundary probe failed: ${check.error?.code || check.stderr.trim() || 'namespace verification failed'}`);
    return fs.readFileSync(marker, 'utf8') === 'original';
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function requireFile(file) {
  const stats = fs.lstatSync(file);
  if (!stats.isFile() || stats.nlink !== 1) throw new Error('expected a regular, non-linked file');
  return stats;
}

// A separate sign-in is supplied by the launch operator. Only auth.json enters the run.
function authFile(env) {
  const dir = env.HB_STEP_BOUNDARY_CODEX_HOME;
  if (!dir || !path.isAbsolute(dir)) throw new Error('set HB_STEP_BOUNDARY_CODEX_HOME to an absolute directory with a dedicated Codex sign-in');
  const auth = path.join(dir, 'auth.json');
  try {
    const dedicated = requireFile(auth);
    if (dedicated.size === 0 || dedicated.size > 1024 * 1024) throw new Error();
    fs.accessSync(auth, fs.constants.R_OK);
    for (const home of [env.CODEX_HOME, env.HOME && path.join(env.HOME, '.codex'), path.join(os.homedir(), '.codex')].filter(Boolean)) {
      const ordinary = fs.statSync(path.join(home, 'auth.json'), { throwIfNoEntry: false });
      if (ordinary?.dev === dedicated.dev && ordinary.ino === dedicated.ino) throw new Error();
    }
  } catch { throw new Error('HB_STEP_BOUNDARY_CODEX_HOME needs a readable dedicated auth.json distinct from the ordinary Codex profile'); }
  return auth;
}

export const boundaryLine = ({ available, reason }) => `step boundary: ${available ? 'available for a fresh Codex code recheck' : `unavailable (${reason})`}`;

function inputs({ release, releaseDir, env }) {
  const auth = authFile(env);
  const gate = sharedWorkflowFile(releaseDir, 'gate.mjs');
  if (!fs.readFileSync(gate, 'utf8').includes('HB_STEP_BOUNDARY_SELECTION')) throw new Error('the installed release does not support protected rechecks');
  const tool = release.tools.archon;
  if (tool?.version !== pin || tool.commit !== archonCommit) throw new Error(`Archon ${pin} is required`);
  const bin = toolPath('archon', tool, env);
  const archonHome = env.ARCHON_HOME || path.join(os.homedir(), '.archon');
  const receipt = path.join(archonHome, 'plugins/installed', provider, 'receipt.json');
  const pluginBin = path.join(archonHome, 'plugins', plugin);
  let pinned;
  try { pinned = readJson(receipt); } catch { /* reported below */ }
  if (pinned?.tag !== `v${pin}` || pinned.commit !== archonCommit || pinned.id !== provider || pinned.manifest?.executable !== plugin ||
      pinned.descriptor?.id !== 'codex' || pinned.descriptor.version !== pin ||
      !pinned.files?.some((f) => f.path === plugin && f.sha256 === providerHash) ||
      !fs.existsSync(pluginBin) || sha256(fs.readFileSync(pluginBin)) !== providerHash) {
    throw new Error(`the matching installed Archon ${pin} Codex provider is required`);
  }
  if (tool.assets['linux-x64']?.sha256 !== archonHash || !fs.existsSync(bin) || sha256(fs.readFileSync(bin)) !== archonHash) {
    throw new Error(`the pinned Archon ${pin} executable is required`);
  }
  const codex = env.HB_STEP_BOUNDARY_CODEX_BIN;
  if (!codex || !path.isAbsolute(codex)) throw new Error('set HB_STEP_BOUNDARY_CODEX_BIN to a trusted absolute Codex executable');
  try {
    if (!fs.statSync(codex).isFile()) throw new Error();
    fs.accessSync(codex, fs.constants.X_OK);
  } catch { throw new Error('HB_STEP_BOUNDARY_CODEX_BIN must name a readable executable file'); }
  return { auth, bin, codex, pluginBin, receipt };
}

export function boundaryAdmission({ release, releaseDir, steps, env = process.env, platform = `${process.platform}-${process.arch}`, enforce = probeBoundary }) {
  const providers = Object.fromEntries(['claude', 'pi'].map((name) => [name, { available: false, reason: 'only Codex is supported' }]));
  let decision;
  try {
    if (platform !== 'linux-x64') throw new Error('only Linux x64 is supported');
    if (steps?.length !== 1 || steps[0].node !== 'review' || steps[0].provider !== 'codex' || steps[0].key) {
      throw new Error('the installed code recheck must bind its sole review step to Codex without an environment key');
    }
    const approved = inputs({ release, releaseDir, env });
    if (!enforce()) throw new Error('the Linux namespace and read-only mount checks failed');
    decision = { available: true };
    return { ...decision, providers: { ...providers, codex: decision }, approved };
  } catch (error) {
    decision = { available: false, reason: error.code ? 'required boundary files or Linux tools are unreadable' : error.message };
    return { ...decision, providers: { ...providers, codex: decision } };
  }
}

export function stageBoundary(project, launch, approved, selection, baseline) {
  if (![baseline, selection.head, selection.ledger].every((ref) => /^[a-f0-9]{40,64}$/.test(ref))) throw new Error('protected recheck has no exact Git selection');
  const dir = path.join(storeDir(), 'step-boundary', launch);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const root = path.join(dir, 'root');
  rootLayout(root);
  const work = path.join(root, 'work');
  const git = (...args) => {
    const res = spawnSync('/usr/bin/git', ['-C', work, ...args], { env: cleanEnv, encoding: 'utf8', timeout: 120000, windowsHide: true });
    if (res.status !== 0) throw new Error(`cannot stage private Git view: git ${args[0]} failed (${res.stderr?.trim() || res.error?.code || res.status})`);
    return res.stdout.trim();
  };
  git('init', '--quiet', '--template=', '--initial-branch=hb-protected');
  git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', project, `+${baseline}:refs/hb-boundary/launch`,
    `+${selection.head}:refs/hb-boundary/selected`, `+${selection.ledger}:refs/remotes/origin/hb/backlog`);
  git('reset', '--quiet', '--hard', baseline);
  if (git('status', '--porcelain')) throw new Error('the staged review checkout is dirty');
  if (['', '.archon'].some((folder) => fs.readdirSync(path.join(work, folder)).some((name) => /^\.env(?:\.|$)/.test(name)))) {
    throw new Error('the launch checkout contains dotenv input; use a trusted checkout without dotenv files');
  }
  for (const [src, name] of [[process.execPath, 'node'], [approved.bin, 'archon'], [approved.codex, 'codex']]) {
    copy(src, path.join(root, 'tools', name));
    fs.chmodSync(path.join(root, 'tools', name), 0o500);
  }
  const plugins = path.join(root, 'archon/plugins');
  copy(approved.pluginBin, path.join(plugins, plugin));
  fs.chmodSync(path.join(plugins, plugin), 0o500);
  copy(approved.receipt, path.join(plugins, 'installed', provider, 'receipt.json'));
  if (sha256(fs.readFileSync(path.join(root, 'tools/archon'))) !== archonHash ||
      sha256(fs.readFileSync(path.join(plugins, plugin))) !== providerHash) throw new Error('the Archon pin changed during staging');
  writeJsonAtomic(path.join(root, 'input/selection.json'), selection);
  fs.mkdirSync(path.join(root, 'tmp/objects'));
  const state = stateRel(project, '');
  const verified = boundaryExec(root, ['/tools/node', '--version'], 30000, state);
  if (verified.status !== 0) throw new Error('the private Node runtime could not start inside the boundary');
  const auth = path.join(root, 'home/codex/auth.json');
  fs.writeFileSync(auth, safeBoundaryFile(path.dirname(approved.auth), ['auth.json']), { mode: 0o600 });
  return { dir, root, baseline, state, selection };
}

export function boundaryStatus(boundary, run, ...args) {
  if (!uuid.test(run)) throw new Error('invalid protected run ID');
  const result = boundaryExec(boundary.root, ['/tools/archon', 'workflow', 'get', run, ...args, '--json'], 30000, boundary.state);
  if (result.status !== 0) return null;
  try {
    const detail = JSON.parse(result.stdout);
    return detail.id === run && detail.workflow_name === BOUNDARY_WORKFLOW ? detail : null;
  } catch { return null; }
}

export function boundaryArtifactParts(detail, run) {
  const parts = ['archon', 'workspaces', '_folder', 'work'];
  if (!uuid.test(run) || detail.transcript_path !== `/${parts.join('/')}/logs/${run}.jsonl`) return null;
  return [...parts, 'artifacts', 'runs', run];
}

export function startBoundary(boundary, run, artifacts) {
  writeJsonAtomic(path.join(boundary.dir, 'run.json'), { run, artifacts, supervisorPid: process.pid });
}

export function finishBoundary(boundary, outcome) {
  // The provider copy is disposable, including any refreshed credentials it wrote.
  const erased = boundaryExec(boundary.root, ['/usr/bin/find', '/home', '-mindepth', '1', '-maxdepth', '1',
    '-exec', '/usr/bin/rm', '-rf', '--', '{}', '+'], 30000, boundary.state);
  writeJsonAtomic(path.join(boundary.dir, 'outcome.json'), { ...outcome, authErased: erased.status === 0 });
}

export function safeBoundaryFile(root, parts, limit = 1024 * 1024, identities) {
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('/'))) throw new Error('invalid protected artifact path');
  const { O_RDONLY, O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = fs.constants;
  const dirs = [];
  try {
    dirs.push(fs.openSync(root, O_RDONLY | O_NOFOLLOW | O_DIRECTORY));
    for (const dir of parts.slice(0, -1)) dirs.push(fs.openSync(`/proc/self/fd/${dirs.at(-1)}/${dir}`, O_RDONLY | O_NOFOLLOW | O_DIRECTORY));
    const file = `/proc/self/fd/${dirs.at(-1)}/${parts.at(-1)}`;
    const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    try {
      const before = fs.fstatSync(fd, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limit)) throw new Error('protected artifact must be a bounded regular file');
      const bytes = Buffer.alloc(Number(before.size) + 1);
      const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
      const after = fs.lstatSync(file, { bigint: true });
      if (count !== Number(before.size) || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs', 'nlink'].some((k) => before[k] !== after[k])) {
        throw new Error('protected artifact was substituted or changed while reading');
      }
      identities?.push([before.dev, before.ino, before.ctimeNs].map(String));
      return bytes.subarray(0, count);
    } finally { fs.closeSync(fd); }
  } finally { for (const fd of dirs.reverse()) fs.closeSync(fd); }
}
