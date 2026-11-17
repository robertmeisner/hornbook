// What the steps of a run get on top of the run's environment, and the check of the agent CLI they start.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toolInstalled, toolPath } from './tools.mjs';
import { sha256, storeDir } from './util.mjs';

const CLI = fileURLToPath(new URL('../bin/hb.mjs', import.meta.url));
const pathKey = (env) => Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';

// A folder that holds hb: this installation's CLI, run with the Node that started the run. It goes first on a step's PATH,
// so `hb task show` works in a step's shell whatever that shell's own PATH holds, and it is always the installation that
// started the run. With the release's pinned RTK installed (`rtk`, the release's tool record) it also holds hb-rtk, which
// runs that exact file: a name no user folder holds, so a login shell whose profile puts the user's own rtk in front of PATH
// still finds the pinned one. The folder is named by what its files hold, so two installations never share one, and its
// name covers the pinned file's path only when hb-rtk is written, so a missing pin uses the plain folder, which holds none.
// It lies under the home of the environment it is given (HB_HOME there, else the user's home), never another one.
export function hbShimDir(env = process.env, { cli = CLI, node = process.execPath, rtk } = {}) {
  const rtkFile = rtk && toolInstalled('rtk', rtk, env) ? toolPath('rtk', rtk, env) : null;
  const dir = path.join(storeDir(env), 'run-bin', sha256(`${node}\0${cli}${rtkFile ? `\0${rtkFile}` : ''}`).slice(0, 16));
  const sh = (p) => `'${p.replaceAll('\\', '/').replaceAll("'", "'\\''")}'`;
  const win = process.platform === 'win32';
  const files = {
    hb: `#!/bin/sh\nexec ${sh(node)} ${sh(cli)} "$@"\n`, ...(win && { 'hb.cmd': `@"${node}" "${cli}" %*\r\n` }),
    ...(rtkFile && { 'hb-rtk': `#!/bin/sh\nexec ${sh(rtkFile)} "$@"\n`, ...(win && { 'hb-rtk.cmd': `@"${rtkFile}" %*\r\n` }) }),
  };
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) continue;
    // Written beside the target and renamed over it, so a step that starts now never reads half a file.
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, text, { mode: 0o755 });
    fs.renameSync(tmp, file);
  }
  return dir;
}

// The environment of a run's steps: hb (and the pinned RTK as hb-rtk) first on PATH, and the agent CLI's self-update off.
// DISABLE_AUTOUPDATER reaches only the processes of this run, so a step never starts an update of the CLI it runs from and
// cannot leave it half updated when the step's process tree ends; the person's own update setting is not touched. A folder
// that cannot be written never stops a run: the step still has HB_CLI. A pinned RTK that is not installed adds no hb-rtk
// and one warning line.
export function stepEnv(env, opts) {
  const out = { ...env, DISABLE_AUTOUPDATER: '1' };
  const rtk = opts?.rtk;
  if (rtk && !toolInstalled('rtk', rtk, env)) {
    console.error(`hb: warning: the pinned rtk ${rtk.version} is not installed, so hb-rtk is not on the PATH of this run's steps and they run their commands as written; install it with: hb tools`);
  }
  try {
    const key = pathKey(out);
    out[key] = [hbShimDir(env, opts), out[key]].filter(Boolean).join(path.delimiter);
  } catch (e) {
    console.error(`hb: warning: hb was not put on the PATH of this run's steps (${e.message}); a step can still run: node "$HB_CLI" <command>`);
  }
  return out;
}

// Why the Claude Code CLI cannot start a step, or null. Asked before a run starts when one of its steps runs on Claude
// Code. A run is refused only on a plain failure of the CLI found on PATH: its file cannot be started (a half-finished
// update leaves a stub that is not executable, or a link to a file that is gone), or it exits non-zero at once. Anything
// less clear (a timeout, an exit by signal, output with no version) is one warning line and the run starts. A CLI that is
// not on PATH is not judged: Archon may find it elsewhere, and hb doctor names the install step. Only a probe that passed
// is remembered for the process, so a repaired CLI is seen by the next launch.
let probedOk = false;
export function agentCliProblem(steps, { spawn, env = process.env, warn = (line) => console.error(line) } = {}) {
  if (!steps.some((s) => s.provider === 'claude')) return null;
  if (!spawn && probedOk) return null;
  const ask = spawn ?? ((command, args, options) => spawnSync(command, args, { ...options, windowsHide: true }));
  const found = ask(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8', windowsHide: true, env });
  const lines = found.status === 0 ? String(found.stdout ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  // shortcut: on Windows only a claude.exe is started directly; a .cmd shim is not judged, upgrade if Windows runs return.
  const target = process.platform === 'win32' ? lines.find((l) => /\.exe$/i.test(l)) : lines[0];
  const repair = 'An unfinished update can leave it like this. Repair it: npm install -g @anthropic-ai/claude-code (or restore the previous version\'s folder next to it), then check that claude --version prints a version';
  const refused = (at, why) => `the Claude Code CLI at ${at} ${why}, so every model step of this run would fail; nothing launched. ${repair}`;
  if (!target) {
    // The lookup skips a claude on PATH whose link points at nothing, which a cut-off update leaves; that is a plain failure.
    for (const dir of String(env[pathKey(env)] ?? '').split(path.delimiter).filter(Boolean)) {
      const file = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude');
      let link;
      try { if (fs.lstatSync(file).isSymbolicLink()) link = fs.readlinkSync(file); } catch { continue; }
      if (link !== undefined && !fs.existsSync(file)) return refused(file, `cannot be started (it is a link to ${link}, which does not exist)`);
    }
    return null;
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
  if (!spawn) probedOk = true;
  return null;
}
