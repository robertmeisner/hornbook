import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const digest = /^sha256:[a-f0-9]{64}$/;
const idPattern = /^[a-f0-9]{64}$/;
const uid = '1000:1000';
const sockets = 'unix:///var/run/docker.sock';
const scratch = ['/tmp', '/work', '/home/bench'];
const scratchOptions = 'rw,nosuid,nodev,uid=1000,gid=1000,size=512m';
const scratchMount = (dir, solver) => scratchOptions + (solver && dir === '/home/bench' ? ',exec' : '');

export function sandboxPolicy(info, { cpus, memoryMb, network = 'none', writable = false, solver = false }) {
  const host = info?.HostConfig;
  return info?.Config?.User === uid && host?.ReadonlyRootfs === !writable && host.Privileged === false &&
    host.NetworkMode === network && !host.PidMode && !host.UTSMode && !host.PublishAllPorts && !Object.keys(host.PortBindings ?? {}).length &&
    host.IpcMode === 'private' && host.CgroupnsMode === 'private' &&
    info.Mounts?.length === 0 && !host.Binds?.length && !host.Devices?.length &&
    !host.DeviceRequests?.length && !host.VolumesFrom?.length && !host.Links?.length &&
    !host.CapAdd?.length && host.CapDrop?.includes('ALL') &&
    host.SecurityOpt?.includes('no-new-privileges') &&
    host.NanoCpus === cpus * 1e9 && host.Memory === memoryMb * 1024 * 1024 &&
    host.MemorySwap === host.Memory && host.PidsLimit === 256 &&
    Object.keys(host.Tmpfs ?? {}).length === scratch.length &&
    scratch.every(dir => host.Tmpfs?.[dir] === scratchMount(dir, solver));
}

function docker(args, { timeout = 15_000, input, killSignal = 'SIGKILL', binary = false } = {}) {
  const result = spawnSync('docker', ['--host', sockets, ...args], {
    env: { PATH: process.env.PATH }, encoding: binary ? 'buffer' : 'utf8', maxBuffer: 16 * 1024 * 1024,
    timeout, killSignal, input, windowsHide: true,
  });
  if (result.error?.code === 'ETIMEDOUT') return { timeout: true, code: null };
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const cleanEnv = ['/usr/bin/env', '-i', 'HOME=/home/bench', 'PATH=/usr/local/bin:/usr/bin:/bin'];
const inspect = (call, args) => {
  const result = call(args);
  return result.code === 0 ? JSON.parse(result.stdout)[0] : null;
};

function remove(call, kind, name, id = name) {
  const args = kind === 'container' ? ['rm', '--force', '--volumes'] : ['network', 'rm'];
  if (call([...args, id]).code === 0) return;
  const result = call([kind, 'inspect', name]);
  const absent = kind === 'container' ? ['No such container', 'No such object'] : ['No such network'];
  const message = result.stderr?.trim().replace(/^Error response from daemon: /, '');
  if (result.code === 1 && (absent.some(prefix => message === `${prefix}: ${name}`) ||
      (kind === 'network' && message === `network ${name} not found`))) return;
  throw Object.assign(new Error(`Docker ${kind} ${name} cleanup could not be verified`), { cleanup: true });
}

function cleanupAfterError(error, cleanup) {
  try { cleanup(); }
  catch (failure) {
    if (!error.cleanup) throw failure;
    throw Object.assign(new AggregateError([error, failure], `${error.message}\n${failure.message}`), { cleanup: true });
  }
  throw error;
}

function withContainer({ image, argv, cpus, memoryMb, seconds, network = 'none', alias, writable = false, solver = false }, call, use) {
  if (!digest.test(image) || !Array.isArray(argv) || !argv.length || argv.some(arg => typeof arg !== 'string') ||
      [cpus, memoryMb, seconds].some(n => !Number.isSafeInteger(n) || n <= 0) ||
      !Number.isSafeInteger(cpus * 1e9) || !Number.isSafeInteger(memoryMb * 1024 * 1024) || seconds > 86_400) {
    throw new Error('Expected an immutable local image, argv and bounded container resources');
  }

  if (writable && network !== 'none') throw new Error('A routed sandbox requires a read-only image');
  const name = `hb-heavy-${randomUUID()}`;
  const launch = call(['create', '--name', name, '--pull=never', '--interactive', `--network=${network}`, '--ipc=private',
    ...(network === 'none' ? [] : ['--dns', '192.0.2.1', ...(alias ? ['--network-alias', alias] : [])]),
    '--cgroupns=private', ...(writable ? [] : ['--read-only']), '--user', uid, '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--log-driver=none', '--entrypoint', '/usr/bin/env', '--workdir', '/work',
    '--cpus', String(cpus), '--memory', `${memoryMb}m`, '--memory-swap', `${memoryMb}m`, '--pids-limit', '256',
    ...scratch.flatMap(dir => ['--tmpfs', `${dir}:${scratchMount(dir, solver)}`]),
    image, ...cleanEnv.slice(1), ...argv]);
  const id = launch.stdout?.trim();
  if (launch.code !== 0 || !idPattern.test(id)) {
    remove(call, 'container', name);
    throw new Error('Docker sandbox unavailable');
  }
  const cleanup = () => remove(call, 'container', name, id);
  let result;
  try {
    const info = inspect(call, ['inspect', id]);
    if (!sandboxPolicy(info, { cpus, memoryMb, network, writable, solver }) ||
        (network !== 'none' && (info.HostConfig.Dns?.join() !== '192.0.2.1' || info.Image !== image ||
          Object.keys(info.NetworkSettings?.Networks ?? {}).join() !== network))) {
      throw new Error('Docker isolation could not be verified');
    }
    result = use(id);
  } catch (error) {
    cleanupAfterError(error, cleanup);
  }
  if (result instanceof Promise) return result.then(value => {
    cleanup();
    return value;
  }, error => cleanupAfterError(error, cleanup));
  cleanup();
  return result;
}

// Inputs go through stdin and results through stdout. Container files and logs stay with the disposable container.
export function runSandbox({ input, ...options }, call = docker) {
  if (options.network && options.network !== 'none') throw new Error('Scoring requires an offline sandbox');
  return withContainer(options, call, id => {
    // Docker forwards SIGTERM to PID 1. Kill the attached client so forced removal can always run.
    const result = call(['start', '--attach', '--interactive', id], {
      timeout: options.seconds * 1000, killSignal: 'SIGKILL', input,
    });
    if (result.timeout) return { status: 'timeout' };
    if (result.code === null) throw new Error('Docker sandbox execution unavailable');
    return result.code === 0 ? { status: 'exited', stdout: result.stdout } : { status: 'agent-failure' };
  });
}

async function routedContainer(options, call, use) {
  // Container custody spans the interactive authorization wait.
  return withContainer(options, call, id => {
    if (call(['start', id]).code !== 0) throw new Error('Docker sandbox unavailable');
    const exec = (argv, { timeout, input, cwd = '/work', detach = false, binary = false } = {}) =>
      call(['exec', detach ? '--detach' : '--interactive', '--workdir', cwd, id, ...cleanEnv, ...argv], { timeout, input, binary });
    return use({ id, exec });
  });
}

const isolated = (info, ids) => info?.Driver === 'bridge' && info.Scope === 'local' && info.Internal === true &&
  info.EnableIPv6 === false && info.Options?.['com.docker.network.bridge.gateway_mode_ipv4'] === 'isolated' &&
  Object.keys(info.Containers ?? {}).sort().join() === [...ids].sort().join();

export async function withLocalRoute(services, use, call = docker) {
  const network = `hb-heavy-${randomUUID()}`;
  const read = () => inspect(call, ['network', 'inspect', network]);
  const cleanup = () => remove(call, 'network', network);
  let result;
  try {
    const created = call(['network', 'create', '--driver', 'bridge', '--internal', '--ipv6=false',
      '--opt', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', network]).code === 0;
    if (!created || !isolated(read(), [])) throw new Error('Docker internal isolated bridge could not be verified');
    result = await routedContainer({ ...services.gateway, network, solver: false, alias: 'benchmark-gateway' }, call, async gateway => {
      if (!isolated(read(), [gateway.id])) throw new Error('Gateway network containment could not be verified');
      return use(gateway, solver => routedContainer({
        ...services.solver, network, solver: true, argv: ['/bin/sleep', 'infinity'],
      }, call, async container => {
        if (!isolated(read(), [gateway.id, container.id])) throw new Error('Solver network containment could not be verified');
        return solver(container);
      }));
    });
  } catch (error) {
    cleanupAfterError(error, cleanup);
  }
  cleanup();
  return result;
}
