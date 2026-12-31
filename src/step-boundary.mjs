import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { engineHome } from './archon-home.mjs';
import { stateRel, sharedWorkflowFile } from './names.mjs';
import { toolPath } from './tools.mjs';
import { PROTECTED_PROFILE_REFUSAL } from './provider-profiles.mjs';
import { CLAUDE_MINIMUM, claudeExecutable, claudeKey, claudePin, claudeVersion, stopKeyHelper } from './step-boundary-claude.mjs';
import { readJson, storeDir, writeJsonAtomic } from './util.mjs';

export const BOUNDARY_WORKFLOW = 'hornbook-recheck';
export const boundaryDotenv = (name) => /^\.env(?:\.|$)/.test(name);
const codexPin = { id: 'coleam00/Archon/plugins/provider-codex', plugin: 'archon-provider-codex', descriptor: 'codex', hash: '6d0585f06f8271abda692dcb012390bea0eb18fdf716127d6ca6dee5842db2da' };
const ROUTES = { codex: { ...codexPin, name: 'Codex' }, claude: { ...claudePin, name: 'Claude' } };
const archonCommit = '05950b0a5c40e67683e5a5b04683ba4daac3a98b';
const archonHash = 'afb389b4b6544d1ee3e656a8b05d7327b44267012fa2164525c259b0121b2530';
const pin = '0.21.2';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const cleanEnv = {
  PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_TERMINAL_PROMPT: '0', DO_NOT_TRACK: '1',
};
const sharedEnv = {
  ...cleanEnv, PATH: '/tools:/usr/bin:/bin', HOME: '/home',
  ARCHON_HOME: '/archon', USER: 'hb-review', TMPDIR: '/tmp',
  HB_STEP_BOUNDARY_SELECTION: '/input/selection.json', HB_READONLY: '1',
  GIT_OPTIONAL_LOCKS: '0', GIT_OBJECT_DIRECTORY: '/tmp/objects', GIT_ALTERNATE_OBJECT_DIRECTORIES: '/work/.git/objects',
};
const runEnv = { ...sharedEnv, CODEX_HOME: '/home/codex', CODEX_BIN_PATH: '/tools/codex' };
// The Claude route sets no Codex variable; `client` is the helper's loopback address and run token (claudeClientEnv).
// IS_SANDBOX=1 is for the provider's own uid-0 check (Archon 0.21.2 claude provider): the namespace maps root and really is
// the sandbox, so only this route says so, and only inside the namespace's environment.
export const boundaryRunEnv = (route, client = {}) => route === 'claude' ? { ...sharedEnv, IS_SANDBOX: '1', ...client } : runEnv;

// Landlock ABI 6 scopes host abstract sockets without restricting IP traffic.
const scope = `
import ctypes as c
import os
import sys

libc = c.CDLL(None, use_errno=True)
def syscall(number, *args):
    result = libc.syscall(number, *args)
    if result < 0:
        raise OSError(c.get_errno(), "Landlock boundary could not be applied")
    return result

class Rules(c.Structure):
    _fields_ = [(field, c.c_uint64) for field in ("fs", "net", "scope")]

class Path(c.Structure):
    _pack_ = 1
    _fields_ = [("access", c.c_uint64), ("fd", c.c_int)]

class Filter(c.Structure):
    _fields_ = [("code", c.c_ushort), ("yes", c.c_ubyte), ("no", c.c_ubyte), ("value", c.c_uint)]

class Program(c.Structure):
    _fields_ = [("length", c.c_ushort), ("filters", c.POINTER(Filter))]

def protect_syscalls(review):
    deny = 0x00050001 # SECCOMP_RET_ERRNO | EPERM
    filters = [
        (0x20, 0, 0, 4), (0x15, 1, 0, 0xc000003e), (0x06, 0, 0, deny), # AUDIT_ARCH_X86_64
        (0x20, 0, 0, 0), (0x35, 0, 1, 0x40000000), (0x06, 0, 0, deny), # Reject x32
    ]
    # Block add_key, request_key and keyctl in both boundary layers.
    blocked = (248, 249, 250, 425) # io_uring must not bypass the syscall filter
    if review:
        # Landlock does not mediate permissions, ACLs or filesystem attribute ioctls.
        blocked += (90, 91, 92, 93, 94, 188, 189, 190, 197, 198, 199, 260, 268, 452, 463, 466)
    for number in blocked:
        filters.extend(((0x15, 0, 1, number), (0x06, 0, 0, deny)))
    if review:
        # ioctl: keep terminal operations, excluding filesystem attribute commands.
        filters.extend(((0x15, 0, 4, 16), (0x20, 0, 0, 24), (0x54, 0, 0, 0xff00),
                        (0x15, 1, 0, 0x5400), (0x06, 0, 0, deny)))
    filters.append((0x06, 0, 0, 0x7fff0000))
    instructions = (Filter * len(filters))(*(Filter(*row) for row in filters))
    program = Program(len(filters), instructions)
    syscall(317, 1, 0, c.byref(program)) # seccomp(SECCOMP_SET_MODE_FILTER)

mode, *argv = sys.argv[1:]
if syscall(444, 0, 0, 1) < 6:
    raise RuntimeError("Landlock ABI 6 is required")
write = (1 << 1) | sum(1 << n for n in range(4, 15))
read = (1 << 2) | (1 << 3)
rules = Rules(write | read if mode == "review" else 0, 0, 2 if mode == "review" else 1)
ruleset = syscall(444, c.byref(rules), c.sizeof(rules), 0)
if mode == "review":
    writable = ("/work", "/home", "/tmp", "/archon/workspaces/_folder/work/artifacts")
    for parent in ("/archon", "/dev", "/etc", "/input", "/tools", "/usr") + writable:
        fd = os.open(parent, os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW)
        syscall(445, ruleset, 1, c.byref(Path(read | (write if parent in writable else 0), fd)), 0)
        os.close(fd)
    fd = os.open("/dev/null", os.O_PATH)
    syscall(445, ruleset, 1, c.byref(Path(1 << 1, fd)), 0)
    os.close(fd)
syscall(446, ruleset, 0)
os.close(ruleset)
if mode == "launch" and libc.syscall(250, 1, 0) < 0: # keyctl(KEYCTL_JOIN_SESSION_KEYRING, NULL)
    raise OSError(c.get_errno(), "cannot join an anonymous session keyring")
protect_syscalls(mode == "review")
os.execv(argv[0], argv)
`;

// The shell and all its operands are host-selected. It runs before any run-owned command.
// The PID namespace is also the cleanup boundary, including descendants that changed process groups.
const mountScript = `
root=$1
state=$2
python=$3
shift 3
cd /
ro() {
  /usr/bin/mount --bind "$1" "$2"
  /usr/bin/mount -o remount,bind,ro,nosuid,nodev "$2"
}
/usr/bin/mount --bind "$root" "$root"
for system in bin lib/x86_64-linux-gnu lib/git-core lib64 share/git-core; do
  ro "/usr/$system" "$root/usr/$system"
done
ro "$python" "$root$python"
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
exec /usr/sbin/chroot "$root" /usr/bin/setpriv --no-new-privs --bounding-set=-all --inh-caps=-all --ambient-caps=-all /usr/bin/sh -ec 'cd /work; exec /usr/bin/python3 -I -S /tools/scope.py launch "$@"' hb "$@"
`;

const pythonLib = () => {
  const version = path.basename(fs.realpathSync('/usr/bin/python3'));
  if (!/^python3\.\d+$/.test(version)) throw new Error('a system Python 3 runtime is required');
  return '/usr/lib/' + version;
};

function rootLayout(root, route = 'codex') {
  for (const dir of ['usr/bin', 'usr/lib/x86_64-linux-gnu', 'usr/lib/git-core', 'usr/lib64', 'usr/share/git-core',
    pythonLib().slice(1), 'proc', 'dev', 'etc', 'tools', 'input', 'work/.git', ...(route === 'codex' ? ['home/codex'] : ['home']),
    'archon/plugins', 'archon/workspaces/_folder/work/artifacts', 'tmp']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  for (const dir of ['bin', 'lib', 'lib64']) fs.symlinkSync(`usr/${dir}`, path.join(root, dir));
  for (const name of ['null', 'urandom', 'zero']) fs.writeFileSync(path.join(root, 'dev', name), '');
  fs.writeFileSync(path.join(root, 'etc/passwd'), 'hb-review:x:0:0:Review runtime:/home:/bin/sh\n');
  fs.writeFileSync(path.join(root, 'etc/group'), 'hb-review:x:0:\n');
  fs.writeFileSync(path.join(root, 'archon/.env'), '');
  fs.writeFileSync(path.join(root, 'tools/scope.py'), scope);
  for (const name of ['resolv.conf', 'hosts', 'ssl/certs/ca-certificates.crt']) {
    if (fs.existsSync(`/etc/${name}`)) copy(`/etc/${name}`, path.join(root, 'etc', name));
  }
}

function copy(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_FICLONE);
}

export function boundaryCommand(root, args, state = '', env = runEnv) {
  // Mountpoint paths are fixed and cannot be renamed from the running namespace.
  for (const name of ['', 'work', 'work/.git', 'archon', 'archon/plugins', 'usr', 'proc', 'dev', 'home', 'tmp',
    ...(state ? [`work/${state}`, 'work/.archon'] : [])]) {
    if (!fs.lstatSync(path.join(root, name)).isDirectory()) throw new Error('protected runtime mountpoint changed');
  }
  requireFile(path.join(root, 'archon/.env'));
  return {
    bin: '/usr/bin/unshare',
    args: ['--user', '--map-root-user', '--mount', '--pid', '--ipc', '--fork', '--kill-child=SIGKILL', '--propagation', 'private',
      '/usr/bin/sh', '-ec', mountScript, 'hb', root, state, pythonLib(), ...args],
    env,
  };
}

export function boundaryExec(root, args, timeout = 30000, state) {
  const cmd = boundaryCommand(root, args, state);
  return spawnSync(cmd.bin, cmd.args, { env: cmd.env, timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, windowsHide: true });
}

function requireProcFd() {
  if (!fs.existsSync('/proc/self/fd')) throw new Error('the step boundary requires /proc/self/fd');
}

export function probeBoundary() {
  requireProcFd();
  const root = fs.mkdtempSync(path.join(process.env.HB_TEST_TMP || '/tmp', 'hb-step-boundary-probe-'));
  try {
    rootLayout(root);
    const marker = path.join(root, 'outside');
    fs.writeFileSync(marker, 'original');
    fs.symlinkSync('/outside', path.join(root, 'work/link'));
    const check = boundaryExec(root, ['/bin/sh', '-ec', `
      test "$$" = 1
      test ! -e "$1"
      if (echo changed > /work/link) || (echo changed > /work/.git/ref); then exit 1; fi
      touch /work/ok /home/ok /archon/ok /tmp/ok
      /usr/bin/python3 -I -S /tools/scope.py review /bin/sh -ec '
        if (: </proc/self/net/unix) || (echo changed > /archon/ok) || chmod 000 /archon/ok; then exit 1; fi
        touch /archon/workspaces/_folder/work/artifacts/ok
      '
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
function credentials(bytes) {
  const auth = JSON.parse(bytes);
  const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
  const tokens = [auth?.tokens?.access_token, auth?.tokens?.refresh_token, auth?.tokens?.id_token];
  if (tokens.every(nonempty)) return tokens;
  if (nonempty(auth?.OPENAI_API_KEY)) return [auth.OPENAI_API_KEY];
  return [];
}

function authFile(env) {
  const dir = env.HB_STEP_BOUNDARY_CODEX_HOME;
  if (!dir || !path.isAbsolute(dir)) throw new Error('set HB_STEP_BOUNDARY_CODEX_HOME to an absolute directory with a dedicated Codex sign-in');
  const auth = path.join(dir, 'auth.json');
  try {
    const dedicated = requireFile(auth);
    if (dedicated.size === 0 || dedicated.size > 1024 * 1024) throw new Error();
    const bytes = safeBoundaryFile(dir, ['auth.json']);
    const selected = credentials(bytes);
    for (const home of [env.CODEX_HOME, env.HOME && path.join(env.HOME, '.codex'), path.join(os.homedir(), '.codex')].filter(Boolean)) {
      const file = path.join(home, 'auth.json');
      const ordinary = fs.statSync(file, { throwIfNoEntry: false });
      if (ordinary?.dev === dedicated.dev && ordinary.ino === dedicated.ino) throw new Error();
      if (!ordinary) continue;
      if (!ordinary.isFile() || ordinary.size > 1024 * 1024) throw new Error();
      const other = fs.readFileSync(file);
      let previous = [];
      try { previous = credentials(other); } catch { /* The ordinary profile may itself be malformed. */ }
      if (bytes.equals(other) || selected.some((token) => previous.includes(token))) throw new Error();
    }
    if (!selected.length) throw new Error();
    return { file: auth, digest: sha256(bytes) };
  } catch { throw new Error('HB_STEP_BOUNDARY_CODEX_HOME needs a readable dedicated auth.json distinct from the ordinary Codex profile'); }
}

export const boundaryLine = ({ available, reason, provider, note }) =>
  `step boundary: ${available ? `available for a fresh ${ROUTES[provider]?.name ?? 'Codex'} code recheck${note ? `; ${note}` : ''}` : `unavailable (${reason})`}`;

// The pinned Archon executable and the route's installed provider plugin, checked against their recorded receipt and hashes.
// This is the seam boundaryAdmission lets a test replace; it returns the files the staging copies.
function pinnedInputs(route, { release, releaseDir, env }) {
  const pins = ROUTES[route];
  const gate = sharedWorkflowFile(releaseDir, 'gate.mjs');
  if (!fs.readFileSync(gate, 'utf8').includes('HB_STEP_BOUNDARY_SELECTION')) throw new Error('the installed release does not support protected rechecks');
  const tool = release.tools.archon;
  if (tool?.version !== pin || tool.commit !== archonCommit) throw new Error(`Archon ${pin} is required`);
  const bin = toolPath('archon', tool, env);
  // A non-legacy engine's providers live in its own home (DH-1152, DH-1144): the legacy base holds 0.14.0's.
  const archonHome = engineHome(tool.version, env);
  const receipt = path.join(archonHome, 'plugins/installed', pins.id, 'receipt.json');
  const pluginBin = path.join(archonHome, 'plugins', pins.plugin);
  let pinned;
  try { pinned = readJson(receipt); } catch { /* reported below */ }
  if (pinned?.tag !== `v${pin}` || pinned.commit !== archonCommit || pinned.id !== pins.id || pinned.manifest?.executable !== pins.plugin ||
      pinned.descriptor?.id !== pins.descriptor || pinned.descriptor.version !== pin || pinned.descriptor.protocol !== 8 ||
      !pinned.files?.some((f) => f.path === pins.plugin && f.sha256 === pins.hash) ||
      !fs.existsSync(pluginBin) || sha256(fs.readFileSync(pluginBin)) !== pins.hash) {
    throw new Error(`the matching installed Archon ${pin} ${pins.name} provider is required`);
  }
  if (tool.assets['linux-x64']?.sha256 !== archonHash || !fs.existsSync(bin) || sha256(fs.readFileSync(bin)) !== archonHash) {
    throw new Error(`the pinned Archon ${pin} executable is required`);
  }
  return { bin, pluginBin, receipt };
}

function codexInputs(args, pinned) {
  const { env } = args;
  const auth = authFile(env);
  const files = pinned('codex', args);
  const codex = env.HB_STEP_BOUNDARY_CODEX_BIN;
  if (!codex || !path.isAbsolute(codex)) throw new Error('set HB_STEP_BOUNDARY_CODEX_BIN to a trusted absolute Codex executable');
  try {
    if (!fs.statSync(codex).isFile()) throw new Error();
    fs.accessSync(codex, fs.constants.X_OK);
  } catch { throw new Error('HB_STEP_BOUNDARY_CODEX_BIN must name a readable executable file'); }
  return { route: 'codex', auth, codex, ...files };
}

// `pinned` is the injectable seam for the pinned Archon and provider plugin (a test supplies files it controls);
// `profile` is an explicit --profile, which a protected recheck refuses for either provider.
export function boundaryAdmission({ release, releaseDir, steps, env = process.env, platform = `${process.platform}-${process.arch}`, enforce = probeBoundary, pinned = pinnedInputs, profile }) {
  const route = steps?.[0]?.provider === 'claude' ? 'claude' : 'codex';
  const off = (reason) => ({ available: false, reason });
  // The route the installed step does not use says so; a step of neither provider leaves both with the one reason.
  const report = (decision) => {
    const bound = ['codex', 'claude'].includes(steps?.[0]?.provider);
    const other = bound ? off(`the installed review step is ${ROUTES[route].name}`) : decision;
    return { pi: off('only Codex and Claude are supported'), codex: route === 'codex' || !bound ? decision : other, claude: route === 'claude' || !bound ? decision : other };
  };
  let decision;
  try {
    if (platform !== 'linux-x64') throw new Error('only Linux x64 is supported');
    if (profile !== undefined) throw new Error(PROTECTED_PROFILE_REFUSAL);
    if (steps?.length !== 1 || steps[0].node !== 'review' || !['codex', 'claude'].includes(steps[0].provider) || steps[0].key) {
      throw new Error('the installed code recheck must bind its sole review step to Codex or Claude without an environment key');
    }
    const args = { release, releaseDir, env };
    let approved, note;
    if (route === 'claude') {
      const key = claudeKey(env, release);
      const claude = claudeExecutable(env);
      if (!claudeVersion(claude, env)) note = `the version of the Claude program is unknown (${CLAUDE_MINIMUM} or newer is needed)`;
      approved = { route, key, claude, ...pinned('claude', args) };
    } else approved = codexInputs(args, pinned);
    if (!enforce()) throw new Error('the Linux namespace and read-only mount checks failed');
    decision = { available: true, ...(note && { note }) };
    return { ...decision, provider: route, providers: report(decision), approved };
  } catch (error) {
    decision = off(error.code ? 'required boundary files or Linux tools are unreadable' : error.message);
    return { ...decision, provider: route, providers: report(decision) };
  }
}

// `pins` holds the expected hashes of the files copied in (a test supplies its own stand-ins); a real launch uses the pinned ones.
export function stageBoundary(project, launch, approved, selection, baseline, pins = { archon: archonHash, codex: codexPin.hash, claude: claudePin.hash }) {
  const route = approved.route ?? 'codex';
  const { plugin, id: provider } = ROUTES[route];
  if (![baseline, selection.batchBaseline, selection.head, selection.ledger].every((ref) => /^[a-f0-9]{40,64}$/.test(ref))) throw new Error('protected recheck has no exact Git selection');
  const dir = path.join(storeDir(), 'step-boundary', launch);
  fs.mkdirSync(path.dirname(dir), { recursive: true, mode: 0o700 });
  fs.mkdirSync(dir, { mode: 0o700 });
  const root = path.join(dir, 'root');
  rootLayout(root, route);
  const work = path.join(root, 'work');
  const git = (...args) => {
    const res = spawnSync('/usr/bin/git', ['-C', work, ...args], { env: cleanEnv, encoding: 'utf8', timeout: 120000, windowsHide: true });
    if (res.status !== 0) throw new Error(`cannot stage private Git view: git ${args[0]} failed (${res.stderr?.trim() || res.error?.code || res.status})`);
    return res.stdout.trim();
  };
  git('init', '--quiet', '--template=', '--initial-branch=hb-protected');
  git('fetch', '--quiet', '--no-tags', '--no-write-fetch-head', project, `+${baseline}:refs/hb-boundary/launch`,
    `+${selection.batchBaseline}:refs/hb-boundary/base`, `+${selection.head}:refs/hb-boundary/selected`, `+${selection.ledger}:refs/remotes/origin/hb/backlog`);
  for (const commit of [selection.batchBaseline, selection.head]) git('cat-file', '-e', commit + '^{commit}');
  git('reset', '--quiet', '--hard', baseline);
  if (git('status', '--porcelain')) throw new Error('the staged review checkout is dirty');
  if (['', '.archon'].some((folder) => fs.readdirSync(path.join(work, folder)).some(boundaryDotenv))) {
    throw new Error('the launch checkout contains dotenv input; use a trusted checkout without dotenv files');
  }
  for (const [src, name] of [[process.execPath, 'node'], [approved.bin, 'archon'], [approved[route], `${route}-real`]]) {
    copy(src, path.join(root, 'tools', name));
    fs.chmodSync(path.join(root, 'tools', name), 0o500);
  }
  fs.writeFileSync(path.join(root, 'tools', route), `#!/bin/sh\nexec /usr/bin/python3 -I -S /tools/scope.py review /tools/${route}-real "$@"\n`, { mode: 0o500 });
  const plugins = path.join(root, 'archon/plugins');
  copy(approved.pluginBin, path.join(plugins, plugin));
  fs.chmodSync(path.join(plugins, plugin), 0o500);
  copy(approved.receipt, path.join(plugins, 'installed', provider, 'receipt.json'));
  if (sha256(fs.readFileSync(path.join(root, 'tools/archon'))) !== pins.archon ||
      sha256(fs.readFileSync(path.join(plugins, plugin))) !== pins[route]) throw new Error('the Archon pin changed during staging');
  writeJsonAtomic(path.join(root, 'input/selection.json'), selection);
  copy(approved.workflowFile, path.join(root, 'input/.archon/workflows/hornbook/hornbook-recheck/hornbook-recheck.yaml'));
  fs.mkdirSync(path.join(root, 'tmp/objects'));
  const state = stateRel(project, '');
  const verified = boundaryExec(root, ['/tools/node', '--version'], 30000, state);
  if (verified.status !== 0) throw new Error('the private Node runtime could not start inside the boundary');
  // The Claude route stages no sign-in: its key stays in the supervisor's helper, outside this root.
  if (route === 'claude') return { dir, root, baseline, state, selection };
  const auth = path.join(root, 'home/codex/auth.json');
  const signIn = safeBoundaryFile(path.dirname(approved.auth.file), ['auth.json']);
  if (sha256(signIn) !== approved.auth.digest) throw new Error('the dedicated sign-in changed during staging');
  fs.writeFileSync(auth, signIn, { mode: 0o600 });
  return { dir, root, baseline, state, selection };
}

// Register only the private folder and follow the run inside the same PID namespace.
export function boundaryStartArgs(message) {
  return ['/bin/sh', '-ec', `
    /tools/archon project add --folder --path /work --name work --json >/dev/null
    exec /tools/archon workflow try --workflow hornbook-recheck --project work --source /input --message "$1" --no-queue
  `, 'hb', message];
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
  // The Claude key's helper ends first, so nothing is served while the run's home is erased.
  stopKeyHelper(boundary.dir);
  // The provider copy is disposable, including any refreshed credentials it wrote.
  let authErased = false;
  try {
    const erased = boundaryExec(boundary.root, ['/usr/bin/find', '/home', '-mindepth', '1', '-maxdepth', '1',
      '-exec', '/usr/bin/rm', '-rf', '--', '{}', '+'], 30000, boundary.state);
    authErased = erased.status === 0 && fs.readdirSync(path.join(boundary.root, 'home')).length === 0;
  } catch { /* The terminal record must retain a cleanup failure. */ }
  writeJsonAtomic(path.join(boundary.dir, 'outcome.json'), { ...outcome, authErased });
  return authErased;
}

export function safeBoundaryFile(root, parts, limit = 1024 * 1024, identities) {
  if (parts.some((p) => !p || p === '.' || p === '..' || p.includes('/'))) throw new Error('invalid protected artifact path');
  requireProcFd();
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
