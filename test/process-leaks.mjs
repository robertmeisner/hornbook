// Cooperative Node-process leak detection; children clearing NODE_OPTIONS are outside this guard.
// Every Node process a test starts loads this file, so it loads only what that process needs: the rest is imported where it is used.
import fs from 'node:fs';
import path from 'node:path';
import { isMainThread, parentPort, workerData, Worker } from 'node:worker_threads';
// Imported here and not where it is patched: test/windows-hidden.test.mjs follows only a static import of child_process.
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { psStat } from './ps-stat.mjs';
const registry = process.env.HB_TEST_PROCESS_REGISTRY;
const MAC = process.platform === 'darwin';
const LINUX = process.platform === 'linux';
const WINDOWS = process.platform === 'win32';
// A /proc/<pid>/stat line: the start time in clock ticks (field 22) and whether it is a zombie; null when it does not read.
// The comm field may hold spaces and parentheses, so the fields after it start at the last ')'.
export function parseStat(stat) {
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  return /^\d+$/.test(fields[19] ?? '') ? { startTime: fields[19], zombie: fields[0] === 'Z' || fields[0] === 'X' } : null;
}
// What /proc shows for a pid; null when no such process is listed or /proc cannot be read.
function procStat(pid) {
  try { return parseStat(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')); } catch { return null; }
}
// The clock a record's time and a start time are compared on, in ms. On Linux it is the one since boot, because setting the
// time there would move a start time worked out from /proc; Windows keeps the time of day a process started at.
const clock = () => (LINUX ? Number(process.hrtime.bigint()) / 1e6 : Date.now());
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
// Node may still be waiting to deliver the child's exit event. A failed ps alone does not prove exit.
function macEnded(pid, start) {
  const stat = psStat(pid);
  if (stat) return stat.zombie || (start !== undefined && stat.startTime !== start);
  return gone(pid);
}
if (!isMainThread && workerData?.leakGuard) {
  // The control endpoint stays responsive even when the owned process's main event loop is blocked.
  const net = await import('node:net');
  const server = net.createServer((socket) => {
    socket.setEncoding('utf8');
    socket.once('data', (data) => {
      if (data.trim() !== workerData.nonce) return socket.destroy();
      socket.end('owned\n', () => process.kill(process.pid, 'SIGKILL'));
    });
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  parentPort.postMessage(server.address().port);
} else if (registry && isMainThread) {
  if (process.argv[1]?.endsWith('.test.mjs')) {
    const raw = process.env.NODE_V8_COVERAGE;
    if (raw && path.basename(raw).startsWith('node-coverage-')) stageChildCoverage(raw);
    process.env.HB_TEST_PROCESS_OWNER = path.resolve(process.argv[1]);
    const children = new Set();
    const track = (child) => {
      if (child && typeof child.once === 'function') {
        children.add(child);
        child.once('exit', () => children.delete(child));
        child.once('error', () => children.delete(child));
      }
      return child;
    };
    const originalSpawn = cp.spawn;
    cp.spawn = function spawn(command, args, options) {
      return track(originalSpawn.call(this, command, args, options));
    };
    const originalExec = cp.exec;
    cp.exec = function exec(command, options, callback) {
      return track(originalExec.call(this, command, options, callback));
    };
    const originalExecFile = cp.execFile;
    cp.execFile = function execFile(file, args, options, callback) {
      return track(originalExecFile.call(this, file, args, options, callback));
    };
    const originalFork = cp.fork;
    cp.fork = function fork(modulePath, args, options) {
      return track(originalFork.call(this, modulePath, args, options));
    };
    syncBuiltinESMExports();
    const { after } = await import('node:test');
    after(async () => {
      await new Promise((resolve) => setImmediate(resolve));
      const leaked = [...children].filter((child) => child.pid && child.exitCode === null && child.signalCode === null
        && !(MAC && macEnded(child.pid)) && !(WINDOWS && gone(child.pid)));
      if (!leaked.length) return;
      const { endTree } = await import('../components/backlog/lib/process-tree.mjs');
      await Promise.all(leaked.map(async (child) => {
        const exited = new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once('exit', resolve);
        });
        await endTree(child, { graceMs: 0 });
        let timer;
        await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(resolve, 30000); })]);
        clearTimeout(timer);
      }));
      throw new Error('leaked child process from ' + process.env.HB_TEST_PROCESS_OWNER + ' (pid ' + leaked.map((c) => c.pid).join(', ') + ')');
    });
  }
  const owner = process.env.HB_TEST_PROCESS_OWNER;
  // On Linux a process registers with the start time /proc shows for it: one small file and no thread, because the
  // endpoint below cost every started Node process about 130 ms. The collector ends it only while /proc still shows that
  // start time for its pid, from outside, so a blocked event loop does not matter. Without a readable /proc (a chroot, a
  // sandbox) it registers an endpoint as on other systems.
  const own = owner && LINUX ? procStat(process.pid) : null;
  if (own) {
    const { startTime } = own;
    const file = path.join(registry, process.pid + '-' + startTime + '.json');
    fs.writeFileSync(file, JSON.stringify({ owner, pid: process.pid, startTime }));
    process.once('exit', () => { try { fs.unlinkSync(file); } catch {} });
  } else if (owner) {
    const { randomBytes } = await import('node:crypto');
    const nonce = randomBytes(24).toString('hex');
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { leakGuard: true, nonce }, execArgv: [], env: { NODE_OPTIONS: '' },
    });
    const port = await new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error('leak guard stopped before registration: ' + code)));
    });
    worker.unref();
    const file = path.join(registry, process.pid + '-' + nonce + '.json');
    const psStart = MAC ? psStat(process.pid)?.startTime : undefined;
    fs.writeFileSync(file, JSON.stringify({ owner, pid: process.pid, nonce, port, psStart, madeAt: clock() }));
    process.once('exit', () => { try { fs.unlinkSync(file); } catch {} });
  }
}

// A process registered with its start time: a leak while /proc still shows that time for its pid, and then ended here.
// A pid that is gone, a zombie or another program's by now is not a leak and is not signalled, except a pid reused in
// the instant between the start-time read and the signal.
async function recordedLeak(entry) {
  const now = procStat(entry.pid);
  if (now?.startTime !== entry.startTime || now.zombie) return null;
  // The start time was read just above; only a pid reused in the instant between that read and this signal is still hit.
  try { process.kill(entry.pid, 'SIGKILL'); } catch { /* it ended between the read and the signal */ }
  // Stopped means the system no longer lists it: a zombie still holds its pid, so the wait goes on until it is reaped.
  const listed = () => procStat(entry.pid)?.startTime === entry.startTime;
  for (const end = performance.now() + 30000; listed() && performance.now() < end;) await new Promise((resolve) => setTimeout(resolve, 10));
  return { ...entry, stopped: !listed() };
}

// When the process that holds a pid now started, on the clock above; null when that cannot be read, and on macOS, where
// endpointLeak compares the start time ps shows.
async function startedAt(pid) {
  if (LINUX) {
    const now = procStat(pid);
    if (!now) return null;
    // /proc counts from boot in hundredths of a second and includes time asleep, which the clock above leaves out.
    const { uptime } = await import('node:os');
    return Number(now.startTime) * 10 - (uptime() * 1000 - clock());
  }
  if (process.platform !== 'win32') return null;
  // The process table shows the start of every process; Get-Process is refused for those of the system.
  const command = `(Get-CimInstance Win32_Process -Filter 'ProcessId=${Number(pid)}' -ErrorAction Stop).CreationDate.ToFileTimeUtc()`;
  const child = cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 30000 });
  const shown = await new Promise((resolve) => {
    let out = '';
    child.stdout.setEncoding('utf8').on('data', (data) => { out += data; });
    child.once('error', () => resolve(''));
    child.once('close', (code) => resolve(code === 0 ? out.trim() : ''));
  });
  // A file time counts 100 ns from 1601.
  return /^\d+$/.test(shown) ? Number(shown) / 1e4 - 11644473600000 : null;
}

// A process registered with an endpoint: an authenticated process ends itself, so a reused PID is never signalled by the supervisor.
// When nobody answers, the pid may be another program's by now. macOS tells by the start time ps shows, which the record
// holds. Windows, and Linux for a record made without /proc, tell by the time of the record: a process that started after
// it did not make it. That start time is read only here, for a pid that would be reported, because reading it is slow on
// Windows. Without that proof the process is reported while its pid is still in use.
async function endpointLeak(entry, file) {
  const ended = () => !!entry.psStart && macEnded(entry.pid, entry.psStart);
  if (ended()) return null;
  const net = await import('node:net');
  const owned = await new Promise((resolve) => {
    let reply = '';
    const socket = net.connect({ host: '127.0.0.1', port: entry.port });
    const timer = setTimeout(() => { socket.destroy(); resolve(false); }, 10000);
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(entry.nonce + '\n'));
    socket.on('data', (data) => { reply += data; });
    socket.once('close', () => { clearTimeout(timer); resolve(reply.trim() === 'owned'); });
    socket.once('error', () => {});
  });
  if (owned) {
    const deadline = performance.now() + 30000;
    while (performance.now() < deadline) {
      try { process.kill(entry.pid, 0); } catch (error) {
        if (error.code === 'ESRCH') return { ...entry, stopped: true };
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return { ...entry, stopped: ended() };
  }
  if (ended()) return null;
  const held = () => {
    try { process.kill(entry.pid, 0); return { ...entry, stopped: false }; } catch (error) {
      return error.code === 'EPERM' ? { owner: file, pid: '?', stopped: false } : null;
    }
  };
  const leak = held();
  if (!leak) return null;
  const started = await startedAt(entry.pid);
  // The process may have ended during that read, which then finds no start time.
  if (started === null) return held();
  return started > entry.madeAt ? null : leak;
}

// The registered processes that still run once the suite has ended, each ended where that is safe.
export async function collectLeaks(dir) {
  const found = await Promise.all(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map(async (file) => {
    let entry;
    try { entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { return null; }
    return typeof entry.startTime === 'string' ? recordedLeak(entry) : endpointLeak(entry, file);
  }));
  return found.filter(Boolean);
}

// V8 already knows the test file's destination. Stage its descendants separately so a killed
// child cannot leave a partial file in the directory Node merges after the test files exit.
function stageChildCoverage(raw) {
  // Node copies every entry in raw as a file when a parent collects coverage. The run removes this sibling after leak collection.
  const dir = fs.mkdtempSync(path.join(path.dirname(raw), 'children-'));
  process.env.NODE_V8_COVERAGE = dir;
  process.once('exit', () => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^coverage-\d+-\d{13}-\d+\.json$/.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      try {
        if (!(fs.statSync(file).mode & 0o400)) fs.chmodSync(file, 0o600);
        JSON.parse(fs.readFileSync(file, 'utf8'));
        fs.renameSync(file, path.join(raw, entry.name));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        console.error('Skipping incomplete child coverage:', entry.name);
      }
    }
  });
}
