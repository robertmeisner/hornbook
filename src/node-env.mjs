// What the steps of a run get on top of the run's environment, and the check of the agent CLI they start.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { parseEnv } from 'node:util';
import path from 'node:path';
import { toolInstalled, toolPath } from './tools.mjs';
import { sha256, storeDir } from './util.mjs';
import { builderRoot, compareVersions, compiled, startEnv } from './identity.mjs';
import { agentPoolProblem, FIRST_OUTPUT, MAX_TIMER_MS, POOL_ENV } from './agent-pool.mjs';
import { manifestPath } from './names.mjs';
import { commonDir } from '../components/backlog/lib/cache.mjs';

const CLI = path.join(builderRoot, 'bin/hb.mjs');
export const pathKey = (env) => Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';

// How a file starts this hb: the words of its command, and whether it sets or unsets BUN_BE_BUN first (null outside Bun).
// Under Bun the start helper decides the switch: a compiled hb is started as a command (the binary with hb's arguments)
// without BUN_BE_BUN, whatever the step's shell holds; an hb run from source under Bun is a script started with it.
function hbCommand({ cli = CLI, node = process.execPath, bun, compiled: binary = compiled } = {}) {
  const runtime = startEnv({}, { script: !binary, bun }).env;
  const mode = !runtime ? null : runtime.BUN_BE_BUN ? 'set' : 'unset';
  return { mode, words: binary && mode ? [node] : [node, cli] };
}

// A folder that holds hb: this installation's CLI, run with the Node that started the run. It goes first on a step's PATH,
// so `hb task show` works in a step's shell whatever that shell's own PATH holds, and it is always the installation that
// started the run. With the release's pinned RTK installed (`rtk`, the release's tool record) it also holds hb-rtk, which
// runs that exact file: a name no user folder holds, so a login shell whose profile puts the user's own rtk in front of PATH
// still finds the pinned one. The folder is named by what its files hold, so two installations never share one, and its
// name covers the pinned file's path only when hb-rtk is written, so a missing pin uses the plain folder, which holds none.
// It lies under the home of the environment it is given (HB_HOME there, else the user's home), never another one.
// With `agents` ({ claude, codex }: the real executables) it also holds the agent pool's wrapper shims (DH-2142), each
// named by the executable it starts and naming it itself, so a process that inherits the shim but not the pool's
// settings still reaches the real executable. `apart` is for the Codex launcher of a run without the pool (DH-3063): a
// folder beside that one with only the `agents` in it, because the first folder is on a step's PATH.
export const agentShimName = (provider, real) => `hb-agent-${provider}-${sha256(real).slice(0, 12)}`;
export function hbShimDir(env = process.env, { cli = CLI, node = process.execPath, rtk, preview, bun, compiled: binary, agents = {}, apart = false } = {}) {
  const rtkFile = rtk && toolInstalled('rtk', rtk, env) ? toolPath('rtk', rtk, env) : null;
  const { mode, words } = hbCommand({ cli, node, bun, compiled: binary });
  const dir = path.join(storeDir(env), 'run-bin', sha256(`${node}\0${cli}${rtkFile ? `\0${rtkFile}` : ''}${mode ? `\0${mode}` : ''}`).slice(0, 16) + (apart ? '-codex' : ''));
  const sh = (p) => `'${p.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
  const win = process.platform === 'win32';
  const [shPre, cmdPre] = mode === 'set' ? ['export BUN_BE_BUN=1\n', '@setlocal\r\n@set "BUN_BE_BUN=1"\r\n'] : mode === 'unset' ? ['unset BUN_BE_BUN\n', '@setlocal\r\n@set "BUN_BE_BUN="\r\n'] : ['', ''];
  const [shHb, cmdHb] = [words.map(sh).join(' '), words.map((w) => `"${w}"`).join(' ')];
  const files = {
    ...(!apart && { hb: `#!/bin/sh\n${shPre}exec ${shHb} "$@"\n`, ...(win && { 'hb.cmd': `${cmdPre}@${cmdHb} %*\r\n` }) }),
    ...(rtkFile && { 'hb-rtk': `#!/bin/sh\nexec ${sh(rtkFile)} "$@"\n`, ...(win && { 'hb-rtk.cmd': `@"${rtkFile}" %*\r\n` }) }),
    ...Object.fromEntries(Object.entries(agents).map(([provider, real]) => [agentShimName(provider, real), `#!/bin/sh\n${shPre}exec ${shHb} __agent-pool ${provider} ${sh(real)} "$@"\n`])),
  };
  if (!preview) fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) continue;
    if (preview) {
      // A read-only preview can detect definite setup failures. Launch still checks the actual writes.
      let parent = dir;
      while (!fs.statSync(parent, { throwIfNoEntry: false })) {
        if (fs.lstatSync(parent, { throwIfNoEntry: false })) throw new Error(`ENOENT: shim directory path ${parent} is a dangling symlink`);
        parent = path.dirname(parent);
      }
      if (!fs.statSync(parent).isDirectory()) throw new Error(`ENOTDIR: ${parent}`);
      fs.accessSync(parent, fs.constants.W_OK | fs.constants.X_OK);
      continue;
    }
    // Written beside the target and renamed over it, so a step that starts now never reads half a file.
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o755 });
    fs.renameSync(tmp, file);
  }
  return dir;
}

// A preview checks the step PATH without creating shims. A launch that cannot write shims keeps its PATH and HB_CLI.
export function stepPath(env, opts) {
  const { rtk, preview } = opts ?? {};
  if (!preview && rtk && !toolInstalled('rtk', rtk, env)) {
    console.error(`hb: warning: the pinned rtk ${rtk.version} is not installed, so hb-rtk is not on the PATH of this run's steps and they run their commands as written; install it with: hb tools`);
  }
  try {
    const key = pathKey(env);
    return { [key]: [hbShimDir(env, opts), env[key]].filter(Boolean).join(path.delimiter) };
  } catch (e) {
    if (preview) throw e;
    console.error(`hb: warning: hb was not put on the PATH of this run's steps (${e.message}); a step can still run: node "$HB_CLI" <command>`);
    return {};
  }
}

export function stepEnv(env, opts, preparedPath = stepPath(env, opts)) {
  // A step cannot leave its agent CLI half updated if the step's process tree ends.
  // A Claude step compacts its context at 20 percent of the ~1,000,000-token window Claude Code assumes for Opus 5.5
  // and an unrecognized model ID such as deepseek-flash, about 200,000 tokens, instead of re-reading 300,000-480,000.
  // The percentage, not CLAUDE_CODE_AUTO_COMPACT_WINDOW, because the pinned Archon 0.21.2 deletes every CLAUDE_CODE_*
  // variable except CLAUDE_CODE_OAUTH_TOKEN, CLAUDE_CODE_USE_BEDROCK and CLAUDE_CODE_USE_VERTEX at startup.
  const pct = env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE;
  return {
    ...env, ...preparedPath, DISABLE_AUTOUPDATER: '1',
    ...(!String(pct ?? '').trim() ? { CLAUDE_AUTOCOMPACT_PCT_OVERRIDE: '20' } : {}),
  };
}

export const claudeConfigFiles = (project, archonHomeDir) => [path.join(archonHomeDir, 'config.yaml'), path.join(archonHomeDir, '.env'), path.join(project, '.archon', 'config.yaml'), path.join(project, '.archon', 'config.yml')];

// Doctor may probe the user's engine settings, never a command supplied by a checkout.
export function configuredClaudeBinary([yaml, dotenv, ...projectFiles]) {
  const read = (file) => {
    try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
  };
  const override = parseEnv(read(dotenv)).CLAUDE_BIN_PATH;
  if (override) return path.isAbsolute(override) ? override : null;
  if (projectFiles.some((file) => read(file).includes('claudeBinaryPath'))) return null;
  // shortcut: read block mappings and literal paths only, use a YAML parser if Archon emits flow mappings.
  const parents = [];
  for (const line of read(yaml).split(/\r?\n/)) {
    if (/^\s*(#|$)/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    while (parents.at(-1)?.indent >= indent) parents.pop();
    const mapping = line.trim().match(/^(\w+):\s*(?:#.*)?$/);
    if (mapping) parents.push({ indent, key: mapping[1] });
    if (parents.map((p) => p.key).join('.') !== 'assistants.claude') continue;
    const value = line.trim().match(/^claudeBinaryPath:\s+(?:"([^"]+)"|'([^']+)'|([^#'"]+?))(?:\s+#.*)?$/);
    const file = value?.[1] ?? value?.[2] ?? value?.[3];
    if (file && path.isAbsolute(file)) return file;
  }
  return null;
}

// The Claude Code executable Archon's provider starts before its PATH step: a non-empty CLAUDE_BIN_PATH, then
// `assistants.claude.claudeBinaryPath` in its config, then <home>/.local/bin/claude. That is the whole 0.17.2 order;
// from 0.18.0 Archon then tries the first `claude` on PATH, which agentCliProblem adds for such an engine. A config file
// or Archon .env line that names one gives 'configured': only its presence is noticed, as hb has no YAML parser. With
// nothing found the result is the home file, which the check finds missing.
export function claudeBinary(env, configFiles = []) {
  if (env.CLAUDE_BIN_PATH) return env.CLAUDE_BIN_PATH;
  const names = (file) => {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return false; }
    return path.basename(file) === '.env' ? /^\s*(export\s+)?CLAUDE_BIN_PATH\s*=/m.test(text) : /^\s*claudeBinaryPath\s*:/m.test(text);
  };
  if (configFiles.some(names)) return 'configured';
  const win = process.platform === 'win32';
  return path.join((win ? env.USERPROFILE : env.HOME) || os.homedir(), '.local', 'bin', win ? 'claude.exe' : 'claude');
}

// The Claude Code program to ask in place of a step, for its version or its sign-in: the one the engine starts, `claude`
// on PATH where nothing is named, or null when a config names one that hb cannot read.
export function claudeProgram(env, configFiles) {
  const binary = claudeBinary(env, configFiles);
  if (binary === 'configured') return configuredClaudeBinary(configFiles);
  return env.CLAUDE_BIN_PATH || fs.statSync(binary, { throwIfNoEntry: false })?.isFile() ? binary : 'claude';
}

// Why the Claude Code CLI cannot start a step, or null. Asked before a run starts when one of its steps runs on Claude
// Code, for the executable the run's Archon `engine` will start: claudeBinary, and for 0.18.0 and later, when nothing is
// pinned and the home file is not a regular file, the first `claude` on the given env's PATH (with no engine, or one
// before 0.18.0, PATH only suggests the value to set). A run is refused when there is none, or on a plain failure
// of it: its file cannot be started (a half-finished update leaves a stub that is not executable, or a link to a file
// that is gone), or it exits non-zero at once. Anything less clear (a timeout, an exit by signal, output with no
// version) is one warning line and the run starts. One named only in Archon's config is not judged. Only a probe that
// passed is remembered, per executable, so a repaired CLI is seen by the next launch.
const probedOk = new Set();
export function agentCliProblem(steps, { spawn, env = process.env, configFiles = [], engine, warn = (line) => console.error(line) } = {}) {
  if (!steps.some((s) => s.provider === 'claude')) return null;
  const home = claudeBinary(env, configFiles);
  if (home === 'configured') return null;
  const ask = spawn ?? ((command, args, options) => spawnSync(command, args, { ...options, windowsHide: true }));
  const claudeOnPath = () => {
    const found = ask(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true, env });
    const lines = found.status === 0 ? String(found.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
    // shortcut: on Windows only a claude.exe is taken, as Archon does; a .cmd shim is not, upgrade if Windows runs return.
    return process.platform === 'win32' ? lines.find((l) => /\.exe$/i.test(l)) : lines[0];
  };
  const pathLast = engine != null && compareVersions(engine, '0.18.0') >= 0;
  const missing = !env.CLAUDE_BIN_PATH && !fs.statSync(home, { throwIfNoEntry: false })?.isFile();
  const target = (pathLast && missing && claudeOnPath()) || home;
  if (!spawn && probedOk.has(target)) return null;
  const repair = 'An unfinished update can leave it like this. Repair it: npm install -g @anthropic-ai/claude-code (or restore the previous version\'s folder next to it), then check that claude --version prints a version';
  const refused = (at, why) => `the Claude Code CLI at ${at} ${why}, so every model step of this run would fail; nothing launched. ${repair}`;
  let link;
  try { if (fs.lstatSync(target).isSymbolicLink()) link = fs.readlinkSync(target); } catch { /* missing: judged below */ }
  if (link !== undefined && !fs.existsSync(target)) return refused(target, `cannot be started (it is a link to ${link}, which does not exist)`);
  if (missing && target === home) {
    const unset = 'Archon cannot find the Claude Code executable: CLAUDE_BIN_PATH is not set, no assistants.claude.claudeBinaryPath is in Archon\'s config and';
    const lost = 'so every model step of this run would fail; nothing launched.';
    if (pathLast) return `${unset} Archon looked at ${home} and on PATH and found no claude, ${lost} Install Claude Code, then set CLAUDE_BIN_PATH to its executable or put it on PATH in the environment that starts hb`;
    // The PATH lookup only suggests the value to set: an engine before 0.18.0 would not start it.
    const onPath = claudeOnPath();
    return `${unset} ${home} does not exist (Archon does not look on PATH), ${lost} `
      + (onPath ? `Set CLAUDE_BIN_PATH=${onPath} (the claude found on PATH) in the environment that starts hb` : 'Install Claude Code, then set CLAUDE_BIN_PATH to its executable in the environment that starts hb');
  }
  const r = ask(target, ['--version'], { encoding: 'utf8', windowsHide: true, env: { ...env, DISABLE_AUTOUPDATER: '1' }, timeout: 30000, killSignal: 'SIGKILL' });
  if (r.error && r.error.code !== 'ETIMEDOUT') return refused(target, `cannot be started (${r.error.code ?? r.error.message})`);
  if (!r.error && Number.isInteger(r.status) && r.status !== 0) {
    return refused(target, `does not run (exit status ${r.status}${String(r.stderr ?? '').trim() ? `: ${String(r.stderr).trim().split(/\r?\n/)[0]}` : ''})`);
  }
  if (r.error || r.status !== 0 || !/\d+\.\d+/.test(String(r.stdout ?? ''))) {
    const why = r.error ? 'no answer within 30 seconds' : r.status !== 0 ? `ended by ${r.signal ?? 'a signal'}` : 'its output names no version';
    warn(`hb: warning: could not confirm that the Claude Code CLI at ${target} runs (${why}); the run starts anyway, and if that CLI does not run, every model step of this run fails. ${repair}`);
    return null;
  }
  if (!spawn) probedOk.add(target);
  return null;
}

// DH-3063: the program Archon starts as Codex on Windows. Archon starts CODEX_BIN_PATH without a shell, which rules out a
// .cmd file, and drops NODE_OPTIONS, which rules out node.exe with a preload. So a small program is compiled once with the
// C# compiler of the .NET Framework, a part of Windows. It starts the given command with its own arguments appended as
// they were written and its own standard streams, and exits with that command's status. It lives in this module because
// every hb command loads this one, and a module of its own would slow each of them (test/hb-help-light.test.mjs).
const LAUNCHER_CHECK = '--hb-launcher-check';
// A JSON string without letters outside ASCII is a C# string too.
const csText = (s) => JSON.stringify(s).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

// The job ends the started process when this program is killed, as Node's own does for its children: only that process
// is in it (0x3000, kill on close and silent breakaway), so what a step leaves running on purpose stays.
const launcherSource = (words, bun) => `using System;
using System.Runtime.InteropServices;
static class Launcher {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Startup { public int size; public string reserved, desktop, title; public int x, y, w, h, cols, rows, fill, flags; public short show, reserved2; public IntPtr reserved3, stdin, stdout, stderr; }
  [StructLayout(LayoutKind.Sequential)]
  struct Started { public IntPtr process, thread; public int pid, tid; }
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, System.Text.StringBuilder line, IntPtr a, IntPtr b, bool inherit, int flags, IntPtr env, string dir, ref Startup s, out Started p);
  [DllImport("kernel32")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32")] static extern bool SetHandleInformation(IntPtr h, int mask, int flags);
  [DllImport("kernel32")] static extern IntPtr CreateJobObjectW(IntPtr a, IntPtr name);
  [DllImport("kernel32")] static extern bool SetInformationJobObject(IntPtr job, int kind, IntPtr info, int size);
  [DllImport("kernel32")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32")] static extern int ResumeThread(IntPtr thread);
  [DllImport("kernel32")] static extern int WaitForSingleObject(IntPtr h, int ms);
  [DllImport("kernel32")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
  static IntPtr Std(int n) { IntPtr h = GetStdHandle(n); SetHandleInformation(h, 1, 1); return h; }
  static int Main(string[] args) {
    if (args.Length == 1 && args[0] == ${csText(LAUNCHER_CHECK)}) return 0;
    string own = Environment.CommandLine;
    int end = own.StartsWith("\\"") ? own.IndexOf('"', 1) + 1 : own.IndexOfAny(new[] { ' ', '\\t' });
    string rest = end > 0 ? own.Substring(end) : "";
    ${bun ? `Environment.SetEnvironmentVariable("BUN_BE_BUN", ${bun === 'set' ? '"1"' : 'null'});` : ''}
    Startup s = new Startup();
    s.size = Marshal.SizeOf(s); s.flags = 0x100; s.stdin = Std(-10); s.stdout = Std(-11); s.stderr = Std(-12);
    Started p;
    if (!CreateProcessW(${csText(words[0])}, new System.Text.StringBuilder(${csText(words.map((w) => `"${w}"`).join(' '))} + rest), IntPtr.Zero, IntPtr.Zero, true, 0x08000004, IntPtr.Zero, null, ref s, out p)) {
      Console.Error.WriteLine("hb: the Codex launcher cannot start hb (Windows error " + Marshal.GetLastWin32Error() + ")");
      return 127;
    }
    int size = IntPtr.Size == 8 ? 144 : 112;
    IntPtr limits = Marshal.AllocHGlobal(size), job = CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
    Marshal.Copy(new byte[size], 0, limits, size);
    Marshal.WriteInt32(limits, 16, 0x3000);
    SetInformationJobObject(job, 9, limits, size);
    AssignProcessToJobObject(job, p.process);
    ResumeThread(p.thread);
    WaitForSingleObject(p.process, -1);
    int code;
    GetExitCodeProcess(p.process, out code);
    return code;
  }
}
`;

function compileLauncher(code, exe) {
  const from = `${exe}.cs`;
  const framework = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET');
  const csc = ['Framework64', 'Framework'].map((f) => path.join(framework, f, 'v4.0.30319', 'csc.exe')).find((f) => fs.existsSync(f));
  if (!csc) throw new Error('the C# compiler of the .NET Framework is missing');
  const run = (file, args) => {
    const r = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    if (r.error || r.status !== 0) throw new Error(`${path.basename(file)}: ${r.error?.code ?? `exit status ${r.status}`}`);
  };
  fs.writeFileSync(from, code);
  try {
    run(csc, ['/nologo', '/target:exe', '/optimize+', `/out:${exe}`, from]);
    run(exe, [LAUNCHER_CHECK]); // a rule that blocks unknown programs shows here, before a step needs it
  } finally { fs.rmSync(from, { force: true }); }
}

// The launcher in `dir` for the command `words`, made when it is not there yet. `bun` is hb's own BUN_BE_BUN switch.
function windowsLauncher(dir, words, { bun, build = compileLauncher } = {}) {
  const code = launcherSource(words, bun);
  const exe = path.join(dir, `hb-agent-codex-${sha256(code).slice(0, 12)}.exe`);
  if (fs.existsSync(exe)) return exe;
  const tmp = path.join(dir, `launcher-${process.pid}.exe`);
  try {
    build(code, tmp);
    // Another launch may have put the same program there meanwhile, and a running one cannot be replaced.
    try { fs.renameSync(tmp, exe); } catch (e) { if (!fs.existsSync(exe)) throw e; }
  } finally { fs.rmSync(tmp, { force: true }); }
  return exe;
}

// `env` with CODEX_BIN_PATH at hb's launcher, which keeps the sessions of workflow steps out of Codex's chat list
// (DH-3063): the wrapper shim, or on Windows a program. A launcher that cannot be made never stops a run.
function codexLauncherEnv(env, { platform, warn, shimOptions }) {
  const real = env.CODEX_BIN_PATH;
  if (!real) return env;
  try {
    const win = platform === 'win32';
    const dir = hbShimDir(env, { ...(!win && { agents: { codex: real } }), ...shimOptions, apart: true });
    if (!win) return { ...env, CODEX_BIN_PATH: path.join(dir, agentShimName('codex', real)) };
    const { mode, words } = hbCommand(shimOptions);
    return { ...env, CODEX_BIN_PATH: windowsLauncher(dir, [...words, '__agent-pool', 'codex', real], { bun: mode, build: shimOptions.build }) };
  } catch (e) {
    warn(`hb: warning: the launcher for Codex could not be prepared (${e.message}), so the Codex sessions of this run will show in the Codex chat list; the run starts as usual`);
    return env;
  }
}

// The Archon environment of a launch with the agent pool on (DH-2142). When the project's own hornbook.json sets no
// agentPool, and on Windows, only CODEX_BIN_PATH changes (codexLauncherEnv). With the pool CLAUDE_BIN_PATH and
// CODEX_BIN_PATH point at its wrapper shims, which name the real executables; the pool's settings, folder, the workflow,
// the fast-lane flag and the folder of the project's run artifacts go to the wrapper in POOL_ENV. A bad setting refuses the launch; on Windows the pool stays off with one
// line. A Claude Code executable named only in Archon's own files cannot be wrapped, so that launch is refused.
// `fastLane` may be a function, asked only when the pool is on. A CODEX_BIN_PATH hb did not find is left to Archon.
// Archon's first-output limit would count a wait for a place (DH-2209), so Archon gets the largest delay a timer takes and
// the wrapper gets the limit (the person's value, else 180000 ms), which it counts from the agent's start.
export function agentPoolEnv(project, env, { workflow, fastLane, artifacts, rtk, configFiles = [], platform = process.platform, warn = (line) => console.error(line), shimOptions = {} } = {}) {
  const file = manifestPath(project);
  const withoutPool = () => codexLauncherEnv(env, { platform, warn, shimOptions });
  let setting;
  try { setting = JSON.parse(fs.readFileSync(file, 'utf8')).agentPool; } catch { return withoutPool(); }
  if (setting === undefined) return withoutPool();
  const problem = agentPoolProblem(setting);
  if (problem) throw new Error(`${file}: ${problem}; nothing launched`);
  if (platform === 'win32') {
    warn('hb: warning: agentPool is not offered on Windows (win32), so the agent pool stays off for this run');
    return withoutPool();
  }
  let claude = claudeBinary(env, configFiles);
  if (claude === 'configured') {
    throw new Error('agentPool is on, but the Claude Code executable is named only in Archon\'s own files (assistants.claude.claudeBinaryPath in its config, or CLAUDE_BIN_PATH in its .env), so the agent pool cannot wrap it; nothing launched. Set CLAUDE_BIN_PATH to that executable in the environment that starts hb');
  }
  if (!env.CLAUDE_BIN_PATH && !fs.statSync(claude, { throwIfNoEntry: false })?.isFile()) {
    const found = spawnSync('which', ['claude'], { encoding: 'utf8', env, windowsHide: true });
    claude = (found.status === 0 && String(found.stdout).split(/\r?\n/)[0].trim()) || claude;
  }
  const real = { claude, ...(env.CODEX_BIN_PATH && { codex: env.CODEX_BIN_PATH }) };
  const dir = hbShimDir(env, { rtk, agents: real, ...shimOptions });
  const shim = (provider) => path.join(dir, agentShimName(provider, real[provider]));
  const lane = typeof fastLane === 'function' ? fastLane() : fastLane;
  return {
    ...env, CLAUDE_BIN_PATH: shim('claude'), ...(real.codex && { CODEX_BIN_PATH: shim('codex') }),
    [POOL_ENV.setting]: JSON.stringify(setting), [POOL_ENV.dir]: path.join(commonDir(project) ?? path.join(project, '.git'), 'hb', 'agent-pool'),
    [POOL_ENV.workflow]: workflow ?? '', [POOL_ENV.fastLane]: lane ? '1' : lane == null && env[POOL_ENV.economy] === '1' ? 'unknown' : '',
    [POOL_ENV.artifacts]: artifacts ?? '', [POOL_ENV.firstOutput]: env[FIRST_OUTPUT] || '180000', [FIRST_OUTPUT]: String(MAX_TIMER_MS),
  };
}
