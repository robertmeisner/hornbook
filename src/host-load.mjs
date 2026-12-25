// DH-1980: how busy the computer is, for hb ui's top bar: `{ cpu, gpu, disk, freeBytes, at }`, the activities in percent,
// with any number left out that cannot be read. On Windows, and in WSL, they are Windows' own numbers (one PowerShell
// call through CIM, the classes Task Manager's numbers come from); on Linux /proc and nvidia-smi; elsewhere Node's CPU.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { duration, figures } from './ui-numbers.mjs';

// One short program run as a promise of its output on exit 0, as src/ui-update-check.mjs does (options last, windowsHide).
const run = (bin, args, signal, env) => new Promise((resolve, reject) => {
  const child = execFile(bin, args, { signal, env, maxBuffer: 1 << 16, windowsHide: true });
  let stdout = '';
  child.stdout?.on('data', (d) => { stdout += d; });
  child.on('error', reject);
  child.on('close', (code) => (code === 0 ? resolve({ stdout }) : reject(new Error(`${bin} exited ${code}`))));
});
const WSL_POWERSHELL = '/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe';
// DH-2367: the interop socket of WSL's own first process, which answers as long as WSL runs.
const WSL_OWN_INTEROP = '/run/WSL/1_interop';
const SAMPLE_MS = 500;
const GB = 2 ** 30;

// CIM class names are the same in every Windows language, unlike typeperf's counters. The graphics number is the busiest
// engine type of one adapter, its processes summed, as Task Manager shows it.
const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'SilentlyContinue'",
  "$c = (Get-CimInstance Win32_PerfFormattedData_Counters_ProcessorInformation -Filter \"Name='_Total'\").PercentProcessorUtility",
  "$d = (Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter \"Name='_Total'\").PercentIdleTime",
  "$g = Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -match 'luid_(0x[0-9A-Fa-f]+_0x[0-9A-Fa-f]+).*engtype_(.+)$' } | ForEach-Object { [pscustomobject]@{ k = $matches[1] + '/' + $matches[2]; u = [double]$_.UtilizationPercentage } } | Group-Object k | ForEach-Object { ($_.Group | Measure-Object u -Sum).Sum } | Measure-Object -Maximum",
  "$f = (Get-CimInstance Win32_LogicalDisk -Filter \"DeviceID='$env:SystemDrive'\").FreeSpace",
  '@{ cpu = $c; idle = $d; gpu = $g.Maximum; free = $f } | ConvertTo-Json -Compress',
].join('\n');

const percent = (n) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? undefined : Math.min(100, Math.max(0, Math.round(Number(n)))));
const defined = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// The PowerShell answer as numbers; processor utility passes 100 under turbo, so each is capped at 100.
export function fromWindows(text) {
  let j;
  try { j = JSON.parse(text); } catch { return {}; }
  const free = Number(j?.free);
  return defined({ cpu: percent(j?.cpu), gpu: percent(j?.gpu), disk: j?.idle === null || j?.idle === undefined ? undefined : percent(100 - Number(j.idle)), freeBytes: j?.free !== null && Number.isFinite(free) && free >= 0 ? free : undefined });
}

// Busy share between two /proc/stat `cpu` lines: everything but idle and iowait.
export function cpuBusy(before, after) {
  const fields = (line) => line.trim().split(/\s+/).slice(1).map(Number);
  const [a, b] = [fields(before), fields(after)];
  const total = b.reduce((s, v, i) => s + v - (a[i] ?? 0), 0);
  const idle = b[3] - a[3] + (b[4] ?? 0) - (a[4] ?? 0);
  return total > 0 ? percent(((total - idle) / total) * 100) : undefined;
}

// The busiest disk between two /proc/diskstats reads `ms` apart, by its milliseconds spent doing I/O (field 13); a
// partition never passes its disk, so it needs no filter, and loop, ram and zram devices are not disks.
export function diskBusy(before, after, ms) {
  const ticks = (text) => new Map(text.split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 13 && !/^(loop|ram|zram)/.test(f[2])).map((f) => [f[2], Number(f[12])]));
  const [a, b] = [ticks(before), ticks(after)];
  const busiest = Math.max(-Infinity, ...[...b].filter(([name]) => a.has(name)).map(([name, t]) => t - a.get(name)));
  return Number.isFinite(busiest) ? percent((busiest / ms) * 100) : undefined;
}

const freeOf = (dir) => { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return undefined; } };
const cpuTimes = () => os.cpus().reduce((s, c) => { const t = Object.values(c.times).reduce((x, y) => x + y, 0); return { total: s.total + t, idle: s.idle + c.times.idle }; }, { total: 0, idle: 0 });
const wait = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});

async function fromPowerShell(bin, signal, env) {
  const encoded = Buffer.from(WINDOWS_SCRIPT, 'utf16le').toString('base64');
  const { stdout } = await run(bin, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], signal, env);
  return fromWindows(stdout);
}

// DH-2367: WSL's PowerShell reading. A long-running hb ui keeps the WSL_INTEROP socket of the terminal that started it,
// which stops answering once that terminal closes; then one more try goes through WSL's own socket, and the socket that
// answered is used for later readings, so a dead one costs its wait once. `call(env, signal)` is the PowerShell call.
export function wslPowerShell({ call = (env, signal) => fromPowerShell(WSL_POWERSHELL, signal, env), env = process.env, exists = fs.existsSync } = {}) {
  let socket = env.WSL_INTEROP;
  const tryWith = (s, signal) => call(s === undefined ? env : { ...env, WSL_INTEROP: s }, signal).catch(() => ({}));
  return async (signal) => {
    const numbers = await tryWith(socket, signal);
    if (Object.keys(numbers).length || socket === WSL_OWN_INTEROP || signal?.aborted || !exists(WSL_OWN_INTEROP)) return numbers;
    const own = await tryWith(WSL_OWN_INTEROP, signal);
    if (Object.keys(own).length) socket = WSL_OWN_INTEROP;
    return own;
  };
}
let wslReading;

async function fromLinux(signal) {
  const [stat, disks] = [() => fs.readFileSync('/proc/stat', 'utf8').split('\n')[0], () => fs.readFileSync('/proc/diskstats', 'utf8')];
  const before = [stat(), disks()];
  const gpu = run('nvidia-smi', ['--query-gpu=utilization.gpu', '--format=csv,noheader,nounits'], signal)
    .then(({ stdout }) => percent(Math.max(...stdout.trim().split('\n').map(Number))), () => undefined);
  await wait(SAMPLE_MS, signal);
  return { cpu: cpuBusy(before[0], stat()), disk: diskBusy(before[1], disks(), SAMPLE_MS), gpu: await gpu };
}

async function fromNode(signal) {
  const before = cpuTimes();
  await wait(SAMPLE_MS, signal);
  const after = cpuTimes();
  const total = after.total - before.total;
  return { cpu: total > 0 ? percent((1 - (after.idle - before.idle) / total) * 100) : undefined };
}

// One reading. `dir` is the project folder, whose disk's free space counts. In WSL the Linux disk grows inside the
// Windows system drive, so the smaller free space counts; a PowerShell that cannot start leaves only the free space.
// `wsl`, `windows` (WSL's PowerShell reading, wslPowerShell's) and `linux` (fromLinux's) let tests stand in for WSL.
// DH-2441: when Windows gives no CPU, GPU or disk number, WSL's own Linux readings stand in and the reading is marked `inWsl`.
export async function readHostLoad({ dir = process.cwd(), signal, wsl = process.platform === 'linux' && /microsoft/i.test(os.release()), windows, linux = fromLinux } = {}) {
  const local = freeOf(dir);
  let numbers;
  if (wsl) {
    numbers = { ...await (windows ?? (wslReading ??= wslPowerShell()))(signal) };
    numbers.freeBytes = Math.min(local ?? Infinity, numbers.freeBytes ?? Infinity);
    if (!['cpu', 'gpu', 'disk'].some((k) => numbers[k] !== undefined)) {
      const own = defined(await linux(signal).catch(() => ({})));
      if (Object.keys(own).length) numbers = { ...numbers, ...own, inWsl: true };
    }
  } else if (process.platform === 'win32') {
    numbers = await fromPowerShell('powershell.exe', signal).catch(() => ({}));
    numbers.freeBytes = local ?? numbers.freeBytes;
  } else {
    numbers = { ...(process.platform === 'linux' ? await fromLinux(signal).catch(() => ({})) : await fromNode(signal).catch(() => ({}))), freeBytes: local };
  }
  if (!Number.isFinite(numbers.freeBytes)) delete numbers.freeBytes;
  return { ...defined(numbers), at: Date.now() };
}

// The page's reader: `latest()` returns the last reading (null before the first) at once and, when the last reading
// started a minute or more ago and none runs, starts one in the background. So it reads only while a page asks, at most
// once in `everyMs`, and a reading that does not answer within `timeoutMs` is ended (`signal`) and dropped.
export function hostLoadReader({ read, now = Date.now, everyMs = 60000, timeoutMs = 30000, signal } = {}) {
  let last = null;
  let started = -Infinity;
  let busy = false;
  return {
    latest() {
      const t = now();
      if (!busy && t - started >= everyMs) {
        busy = true;
        started = t;
        const limit = AbortSignal.timeout(timeoutMs);
        const ended = signal ? AbortSignal.any([signal, limit]) : limit;
        const gaveUp = new Promise((resolve) => ended.addEventListener('abort', () => resolve(null), { once: true }));
        let reading;
        try { reading = Promise.resolve(read({ signal: ended })); } catch (e) { reading = Promise.reject(e); }
        Promise.race([reading, gaveUp])
          .then((reading) => { if (reading) last = reading; }, () => {})
          .finally(() => { busy = false; });
      }
      return last;
    },
  };
}

const freeText = (bytes) => { const gb = bytes / GB; return `${gb >= 10 ? Math.round(gb) : gb.toFixed(1)} GB free`; };
const clock = (at) => new Date(at).toTimeString().slice(0, 5);

export function hostLoadHtml(reading, now = Date.now()) {
  if (!reading) return '';
  const parts = [
    ['cpu', (n) => `CPU ${n}%`, 'CPU', 'share of the processor in use across all cores'],
    ['gpu', (n) => `GPU ${n}%`, 'GPU', 'activity of the busiest graphics engine on Windows and WSL. Linux shows the highest reported GPU use across devices.'],
    ['disk', (n) => `Disk ${n}%`, 'Disk', 'share of time the disks were busy'],
    ['freeBytes', freeText, 'Free', 'space left on the first project’s drive in all views. In WSL this is limited by free space on the Windows system drive.'],
  ];
  const values = [], notes = [];
  const unavailable = !['cpu', 'gpu', 'disk'].some((k) => Number.isFinite(reading[k]));
  for (const [key, show, label, meaning] of parts) {
    const present = Number.isFinite(reading[key]);
    if (present) values.push(show(reading[key]));
    notes.push(`<div>${label}: ${present ? '' : 'missing · '}${meaning}</div>`);
  }
  if (!values.length) return '';
  if (unavailable) values.unshift('load unavailable');
  if (reading.inWsl) notes.unshift('<div>Read inside WSL: Windows did not answer, so these are Linux’s own readings of the WSL machine, not of all of Windows.</div>');
  if (unavailable) notes.unshift('<div>Load unavailable: no processor, graphics or disk use could be read. Under WSL this usually means Windows interop has stopped answering. Close this terminal, run <code>wsl --shutdown</code> in Windows PowerShell, open WSL again and restart <code>hb ui</code>.</div>');
  const at = reading.at;
  const known = Number.isFinite(at) && Number.isFinite(new Date(at).getTime());
  const oldAt = at + 180000;
  const age = known ? `read at ${clock(at)}, <time class="ticking" datetime="${new Date(at).toISOString()}">${duration(Math.max(0, now - at))}</time> ago` : 'reading time unknown';
  const flag = known ? `<strong data-old-at="${oldAt}">${now > oldAt ? 'Old · ' : ''}</strong>` : '';
  return `<details class="host-load"><summary><span class="sr-only">Computer load </span>${flag}<span class="load-values">${figures(values.join(' · '))}</span></summary>
<div class="load-info"><div>The whole computer, including this project · ${age}</div>
${notes.join('')}
<div>On Windows a processor can exceed its rated speed. We show at most 100%.</div></div></details>`;
}

// From 1200 px the top bar's copy shows; narrower, the left menu's copy above Help (DH-1989), in at most two even lines,
// so the top bar keeps the project's name on one row. Below 760 px that menu opens behind its button (src/ui-shell.mjs).
export const HOST_LOAD_STYLE = `.host-load{margin:0;color:var(--muted);font-size:var(--text-xs);font-variant-numeric:tabular-nums;white-space:nowrap}.host-load summary{cursor:pointer}.load-info{display:grid;gap:var(--space-1);margin-top:var(--space-2);white-space:normal;text-wrap:wrap;color:var(--text);font-size:var(--text-sm)}
.bar-leading{display:contents}
@media (min-width:1200px){.bar-leading{display:flex;align-items:center;justify-content:flex-end;gap:inherit;flex:1;container-type:inline-size}}
.topbar .host-load{position:relative}
/* Leave the 420px Tasks list, up to 8px extra main padding and a 12px gap inside the space before counters. */
.topbar .load-info{position:absolute;top:100%;right:0;width:min(22rem,30vw);max-width:calc(100cqw - 440px);overflow-wrap:anywhere;padding:var(--space-3);background:var(--panel);border:1px solid var(--line);border-radius:var(--radius);box-shadow:var(--shadow);max-height:45vh;overflow:auto}
.side-body .host-load summary{min-height:32px;align-content:center}
.side-body .host-load{display:none;padding:0 10px;white-space:normal;text-wrap:balance}@media (max-width:1199px){.topbar .host-load{display:none}.side-body .host-load{display:block}}`;
