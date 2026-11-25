import { spawnSync } from 'node:child_process';

const digest = /^sha256:[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9]{64}$/;
const uid = '1000:1000';
const sockets = 'unix:///var/run/docker.sock';
const scratch = ['/tmp', '/work', '/home/bench'];
const scratchOptions = 'rw,nosuid,nodev,uid=1000,gid=1000,size=512m';

export function sandboxPolicy(info, { cpus, memoryMb }) {
  const host = info?.HostConfig;
  return info?.Config?.User === uid && host?.ReadonlyRootfs === true && host.Privileged === false &&
    host.NetworkMode === 'none' && !host.PidMode && host.IpcMode === 'private' && host.CgroupnsMode === 'private' &&
    info.Mounts?.length === 0 && !host.Binds?.length && !host.Devices?.length &&
    !host.CapAdd?.length && host.CapDrop?.includes('ALL') &&
    host.SecurityOpt?.includes('no-new-privileges') &&
    host.NanoCpus === cpus * 1e9 && host.Memory === memoryMb * 1024 * 1024 &&
    host.MemorySwap === host.Memory && host.PidsLimit === 256 &&
    Object.keys(host.Tmpfs ?? {}).length === scratch.length &&
    scratch.every(dir => host.Tmpfs?.[dir] === scratchOptions);
}

function docker(args, { timeout = 15_000, input } = {}) {
  const result = spawnSync('docker', ['--host', sockets, ...args], {
    env: { PATH: process.env.PATH }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout, input,
  });
  if (result.error?.code === 'ETIMEDOUT') return { timeout: true, code: null };
  return { code: result.status, stdout: result.stdout };
}

// Inputs go through stdin and results through stdout. Container files and logs stay with the disposable container.
export function runSandbox({ image, argv, input, cpus, memoryMb, seconds }, call = docker) {
  if (!digest.test(image) || !Array.isArray(argv) || !argv.length || argv.some(arg => typeof arg !== 'string') ||
      [cpus, memoryMb, seconds].some(n => !Number.isSafeInteger(n) || n <= 0) ||
      !Number.isSafeInteger(cpus * 1e9) || !Number.isSafeInteger(memoryMb * 1024 * 1024) || seconds > 86_400) {
    throw new Error('Expected an immutable local image, argv and bounded container resources');
  }

  const launch = call(['create', '--pull=never', '--interactive', '--network=none', '--ipc=private',
    '--cgroupns=private', '--read-only', '--user', uid, '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--log-driver=none', '--entrypoint', '/usr/bin/env', '--workdir', '/work',
    '--cpus', String(cpus), '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`, '--pids-limit', '256',
    ...scratch.flatMap(dir => ['--tmpfs', `${dir}:${scratchOptions}`]),
    image, '-i', 'HOME=/home/bench', 'PATH=/usr/local/bin:/usr/bin:/bin', ...argv]);
  const id = launch.stdout?.trim();
  if (launch.code !== 0 || !idPattern.test(id)) throw new Error('Docker sandbox unavailable');
  try {
    const inspect = call(['inspect', id]);
    if (inspect.code !== 0 || !sandboxPolicy(JSON.parse(inspect.stdout)[0], { cpus, memoryMb })) {
      throw new Error('Docker isolation could not be verified');
    }
    const result = call(['start', '--attach', '--interactive', id], { timeout: seconds * 1000, input });
    if (result.timeout) return { status: 'timeout' };
    if (result.code === null) throw new Error('Docker sandbox execution unavailable');
    return result.code === 0 ? { status: 'exited', stdout: result.stdout } : { status: 'agent-failure' };
  } finally {
    if (call(['rm', '--force', '--volumes', id]).code !== 0) throw new Error('Docker sandbox cleanup failed');
  }
}
