// DH-2430: a pump started from a systemd user unit gets systemd's PATH, not the person's, and its landing checks then
// fail on a missing tool (for example git-lfs) with the integration branch blamed. The pump records the commands it
// needs that its own PATH lacks, and hb doctor names them. Only commands are recorded, as the checks name them, never PATH values.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadManifest } from './manifest.mjs';
import { git } from './util.mjs';

const GUIDE = 'hb guide pump-detach#a-pump-restarted-from-systemd-keeps-the-persons-path-and-keys';

// The words a shell runs itself, in sh or in bash: none of them has to be a program on the PATH.
const SHELL_WORDS = new Set(('. : alias bg bind break builtin caller case cd command compgen complete compopt continue coproc declare dirs disown do '
  + 'done echo elif else enable esac eval exec exit export false fc fg fi for function getopts hash help history if in jobs kill let local logout '
  + 'mapfile popd printf pushd pwd read readarray readonly return select set shift shopt source suspend test then time times trap true type typeset '
  + 'ulimit umask unalias unset until wait while').split(' '));
// Variables set in front of a command; a value may name other variables. A command that sets its own PATH stays unread, because
// its program is looked for where hb does not look.
const SET = /^(?:(?!PATH\+?=)[A-Za-z_]\w*\+?=(?:"(?:[^"\\`$]|\$(?:\w|\{\w+\}))*"|'[^']*'|\$(?:\w|\{\w+\})|[^\s"'\\`$;&|<>(){}])*\s+)+/;
// The program: a word or a quoted path, whole, with nothing in it that only a shell can read.
const PROGRAM = /^(?![A-Za-z_]\w*\+?=|~(?!\/))(?:"[^"\\`$]*"|'[^']*'|[^\s"'\\`$;&|<>(){}[\]*?!#])+(?=\s|$)/;
// The program a command starts, without its quotes, or null where hb cannot read it (DH-3155): a false name would send the
// person to the wrong place, and the check itself says in its own words what it misses.
function programOf(command) {
  const name = PROGRAM.exec(command.trim().replace(SET, ''))?.[0].replace(/"([^"]*)"|'([^']*)'/g, '$1$2');
  return name && !SHELL_WORDS.has(name) ? name : null;
}

// The commands the pump's checks and lanes need: git, node, the program of each configured check that hb can read, and git-lfs
// when the index tracks Git LFS files (counted as hb doctor counts them). Sorted, without repeats.
export function neededCommands(project) {
  const names = new Set(['git', 'node']);
  try {
    const { checks } = loadManifest(project, { offline: true });
    for (const command of checks && typeof checks === 'object' ? Object.values(checks) : []) {
      const program = programOf(String(command));
      if (program) names.add(program);
    }
  } catch { /* no readable manifest: the pump's own checks are all that is known */ }
  if (git(project, 'ls-files', '-z', '--', ':(attr:filter=lfs)').stdout.split('\0').some(Boolean)) names.add('git-lfs');
  return [...names].sort();
}

const executable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

// Whether a program given with a folder below the project folder is not there and Git ignores its path. A check setup may install
// it in the landing's own worktree, so its absence here says nothing (DH-3160). An error of Git is no such answer.
const ignored = (name, project) => name.includes('/') && !/^(?:~|\.\.)?\//.test(path.normalize(name)) && !fs.existsSync(path.resolve(project, name))
  && git(project, 'check-ignore', '-q', '--', path.resolve(project, name)).status === 0;

// The names no folder of pathValue holds an executable of, sorted. A program given with a folder is looked for there alone, from
// the project folder, and left out when it is not there and Git ignores its path.
export function missingCommands(names, pathValue, project) {
  const folders = String(pathValue ?? '').split(path.delimiter).filter(Boolean);
  const found = (name) => (name.includes('/') ? executable(path.resolve(project, name.replace(/^~(?=\/)/, os.homedir())))
    : folders.some((folder) => executable(path.join(folder, name))));
  return names.filter((name) => !found(name) && !ignored(name, project)).sort();
}

// What the pump records when it takes its lock: the missing command names, or undefined on Windows, which records none.
export function pumpMissing(project, pathValue) {
  return process.platform === 'win32' ? undefined : missingCommands(neededCommands(project), pathValue, project);
}

// The doctor's warning for a pump that has not ended, is alive and lists missing commands, or null. A status with no
// list (written by an older release, or on Windows) adds nothing.
export function pumpPathWarning(status, { alive }) {
  const missing = status?.missingCommands;
  if (!status || typeof status !== 'object' || ['ended', 'handoff'].includes(status.phase) || !alive || !Array.isArray(missing) || !missing.length) return null;
  const files = missing.filter((name) => /\//.test(name)), tools = missing.filter((name) => !files.includes(name));
  return `pump: process ${status.pid} ${[
    tools.length && `cannot find ${tools.join(', ')} on its PATH, so its landing checks fail on a missing tool; restart the pump with your own PATH (see ${GUIDE})`,
    files.length && `cannot start ${files.join(', ')}: the file is not there or not executable, so the landing check that starts it fails; put it there or correct that check, then restart the pump`,
  ].filter(Boolean).join('; it also ')}`;
}
