// Which hb runs, where it comes from, and whether it is the kind the project chose. Shared by doctor and activation,
// which needs the same origin without importing doctor (DH-1140).
import fs from 'node:fs';
import path from 'node:path';
import { builderIdentity, builderRoot, compiled } from './identity.mjs';
import { manifestPath } from './names.mjs';
import { exists, run } from './util.mjs';

// The first PATH hit wins on POSIX; on Windows the `where` output is filtered by PATHEXT searches, in the resolver's
// order, because npm's hb.cmd shim works where its extensionless shell shim does not.
export function cliTarget(lines, platform = process.platform, pathext = process.env.PATHEXT) {
  const found = lines.map((line) => line.trim()).filter(Boolean);
  if (platform !== 'win32') return found[0] ?? null;
  const extensions = (pathext || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((extension) => extension.toLowerCase());
  return found.find((line) => extensions.includes(path.win32.extname(line).toLowerCase())) ?? found[0] ?? null;
}

// How to run the resolved hb's `version` command. On Windows through cmd.exe, so npm's hb.cmd shim works; the command
// goes in the environment because cmd.exe expands a %name% inside a quoted string, and the quoted path keeps the current
// directory from shadowing it.
export function cliInvocation(command, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return { file: command, args: ['version'] };
  return { file: env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', '""%HB_CLI%" version"'], windowsVerbatimArguments: true, env: { ...env, HB_CLI: command } };
}

export const CLI_TIMEOUT_MS = 5000;
// How src/release-job.ps1 ends when the probe's time ran out; a command that failed ends it with 1.
const JOB_TIMED_OUT = 124;

// The hb.cmd npm writes for hornbook (cmd-shim), with every run of white space as one space.
const NPM_CMD = String.raw`@ECHO off GOTO start :find_dp0 SET dp0=%~dp0 EXIT /b :start SETLOCAL CALL :find_dp0 IF EXIST "%dp0%\node.exe" ( SET "_prog=%dp0%\node.exe" ) ELSE ( SET "_prog=node" SET PATHEXT=%PATHEXT:;.JS;=;% ) endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" "%dp0%\node_modules\hornbook\bin\hb.mjs" %*`;

// Whether the command is this builder's own entry file, told from real paths alone: a busy computer cannot delay that
// answer (DH-2761). On Windows npm's hb.cmd is followed to the file it starts; one with any other text is asked instead.
function isOwnEntry(command, windows) {
  const real = fs.realpathSync.native;
  try {
    const own = real(compiled ? process.execPath : path.join(builderRoot, 'bin', 'hb.mjs'));
    if (real(command) === own) return true;
    return windows && /\.cmd$/i.test(command) && fs.readFileSync(command, 'utf8').trim().replace(/\s+/g, ' ') === NPM_CMD
      && real(path.join(path.dirname(command), 'node_modules', 'hornbook', 'bin', 'hb.mjs')) === own;
  } catch { return false; }
}

// The hb on PATH: this builder's own entry file is `same` without a start, any other is read from its `version` JSON.
// `timedOut` marks an `unverified` one that did not answer within the limit.
export function cliIdentity(env, timeout, { platform = process.platform, systemRoot = process.env.SystemRoot, runCommand = run, now = Date.now } = {}) {
  const windows = platform === 'win32';
  let command;
  let probeEnv = env;
  if (windows) {
    if (!path.win32.isAbsolute(systemRoot ?? '')) return { state: 'absent' };
    const system = path.win32.join(systemRoot, 'System32');
    // An unqualified lookup searches the working directory, including for where.exe itself.
    const found = runCommand(path.win32.join(system, 'where.exe'), ['$PATH:hb'], { allowFail: true, env });
    if (found.ok) command = cliTarget(found.stdout.split(/\r?\n/), platform, env.PATHEXT);
    // An npm shim can invoke bare node. Keep cmd.exe from implicitly searching the caller's directory.
    probeEnv = { ...env, ComSpec: path.win32.isAbsolute(env.ComSpec ?? '') ? env.ComSpec : path.win32.join(system, 'cmd.exe'), NoDefaultCurrentDirectoryInExePath: '1' };
  } else {
    // Concatenating rather than resolving keeps `..` for the filesystem, as the shell resolves it through a symlink.
    for (const dir of (env.PATH ?? '/usr/bin:/bin').split(path.delimiter)) {
      const file = dir ? `${dir}/hb` : 'hb';
      try {
        if (!fs.statSync(file).isFile()) continue;
        fs.accessSync(file, fs.constants.X_OK);
        command = file;
        break;
      } catch { /* not an executable in this PATH directory */ }
    }
  }
  if (!command) return { state: 'absent' };
  if (isOwnEntry(command, windows)) return { state: 'same', command };
  const invocation = cliInvocation(command, { platform, env: probeEnv });
  let result;
  // A probe whose temporary output cannot be written is unknown, never a reason to fail the command that asked.
  try {
    if (windows) {
      timeout ??= CLI_TIMEOUT_MS;
      if (!Number.isSafeInteger(timeout) || timeout <= 0) return { state: 'unverified', command };
      // The watchdog bounds PowerShell startup too. Closing its job ends cmd and the worker together.
      const shell = path.win32.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
      const script = fs.readFileSync(path.join(builderRoot, 'src/release-job.ps1'), 'utf8');
      const encoded = Buffer.from(script, 'utf16le').toString('base64');
      const input = JSON.stringify({ args: invocation.args, deadline: now() + timeout, ready: env.HB_TEST_READY_FILE });
      result = runCommand(shell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        { allowFail: true, timeout, input, env: { ...invocation.env, HB_VERSION_PROBE: '1' } });
    } else {
      result = runCommand(invocation.file, invocation.args, { allowFail: true, timeout, env: { ...probeEnv, HB_VERSION_PROBE: '1' } });
    }
  } catch { return { state: 'unverified', command }; }
  if (result.error?.code === 'ETIMEDOUT' || (windows && result.status === JOB_TIMED_OUT)) return { state: 'unverified', command, timedOut: true };
  let builder;
  try { builder = JSON.parse(result.stdout).builder; } catch { /* unreadable identity */ }
  if (!result.ok || typeof builder?.version !== 'string' || typeof builder?.fingerprint !== 'string') return { state: 'unverified', command };
  // The code fingerprint alone cannot tell two builders apart when their other sources differ (DH-1126).
  const mine = builderIdentity();
  const same = builder.fingerprint === mine.fingerprint
    && (typeof builder.sourceContent !== 'string' || builder.sourceContent === mine.sourceContent);
  return { state: same ? 'same' : 'different', command, version: builder.version, revision: typeof builder.revision === 'string' ? builder.revision : null, fingerprint: builder.fingerprint };
}

// Only what is known is said: hb run from inside its own repository is that checkout (no choice to report); a folder
// with neither a harness nor a hornbook entry in package.json has recorded no choice yet. hb started as this builder's
// own bin/hb.mjs while the hb first on the PATH is not this builder (`cli`, read only then) is a clone run by path, for
// which no central choice is known (DH-1126). A link or shim outside the builder stays shared, with no extra spawn.
export function hbOrigin(project, argv1 = compiled ? process.execPath : process.argv[1], { cli = () => cliIdentity(process.env, CLI_TIMEOUT_MS), platform = process.platform } = {}) {
  const self = path.resolve(argv1 ?? '');
  const here = path.resolve(project);
  const inside = (dir, root) => dir === root || dir.startsWith(root + path.sep);
  let kind = inside(here, builderRoot) ? 'self' : self.startsWith(path.join(here, 'node_modules') + path.sep) ? 'project' : 'shared';
  // The folder by its real path and the file by its own name, so a link named hb is not this builder's bin/hb.mjs; a
  // case-insensitive volume accepts the same file spelled in another case.
  const real = (file) => { try { return path.join(fs.realpathSync.native(path.dirname(file)), path.basename(file)); } catch { return null; } };
  const entry = kind === 'shared' && real(self);
  const own = entry && real(path.join(builderRoot, 'bin', 'hb.mjs'));
  const sameEntry = own && (own === entry || ((platform === 'win32' || platform === 'darwin') && own.toLowerCase() === entry.toLowerCase()));
  // shortcut: a clone with the same files as the PATH's hb reads as shared, since `hb version` cannot tell them apart.
  const found = sameEntry ? cli() : null;
  if (found && found.state !== 'same') kind = 'path';
  let pinned = null;
  try { const pkg = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8')); pinned = pkg.devDependencies?.hornbook ?? pkg.dependencies?.hornbook ?? null; } catch { /* no package.json: the central route */ }
  const chosen = kind === 'self' ? null : pinned ? 'project' : kind !== 'path' && exists(manifestPath(project)) ? 'central' : null;
  const ran = kind === 'path' ? `the hb at ${builderRoot} (run by path)` : `the shared hb at ${builderRoot}`;
  const warning = chosen === 'project' && (kind === 'shared' || kind === 'path')
    ? `this project keeps its own hb (package.json: hornbook ${pinned}), but ${ran} ran; run the project's own: npx hb <command> (or ./node_modules/.bin/hb)` : null;
  return { path: builderRoot, kind, chosen, pinned, warning, ...(found?.timedOut && { timedOut: true }) };
}
export const originLine = (o) => `hb from ${o.path} (${{ self: "this repository's own checkout", project: "this project's own", shared: 'shared: the hb on the PATH', path: o.timedOut ? 'run by path; the hb on the PATH did not answer in time' : "this project's own clone, run by path" }[o.kind]})${o.chosen === 'project' ? `; this project chose its own hb (package.json: hornbook ${o.pinned})` : o.chosen === 'central' ? '; this project chose the central hb' : ''}`;
