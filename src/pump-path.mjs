// DH-2430: a pump started from a systemd user unit gets systemd's PATH, not the person's, and its landing checks then
// fail on a missing tool (for example git-lfs) with the integration branch blamed. The pump records the commands it
// needs that its own PATH lacks, and hb doctor names them. Only command names are recorded, never PATH values.
import fs from 'node:fs';
import path from 'node:path';
import { loadManifest } from './manifest.mjs';
import { git } from './util.mjs';

const GUIDE = 'docs/guide/pump-detach.md#a-pump-restarted-from-systemd-keeps-the-persons-path-and-keys';

// The commands the pump's checks and lanes need: git, node, the first word of each configured check, and git-lfs when
// the index tracks Git LFS files (counted as hb doctor counts them). Sorted, without repeats.
export function neededCommands(project) {
  const names = new Set(['git', 'node']);
  try {
    const { checks } = loadManifest(project, { offline: true });
    for (const command of checks && typeof checks === 'object' ? Object.values(checks) : []) {
      const first = String(command).trim().split(/\s+/)[0];
      if (first) names.add(first);
    }
  } catch { /* no readable manifest: the pump's own checks are all that is known */ }
  if (git(project, 'ls-files', '-z', '--', ':(attr:filter=lfs)').stdout.split('\0').some(Boolean)) names.add('git-lfs');
  return [...names].sort();
}

const executable = (file) => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };

// The names no folder of pathValue holds an executable of, sorted. A command given with a folder is not looked up.
export function missingCommands(names, pathValue) {
  const folders = String(pathValue ?? '').split(path.delimiter).filter(Boolean);
  return names.filter((name) => !folders.some((folder) => executable(path.join(folder, name)))).sort();
}

// What the pump records when it takes its lock: the missing command names, or undefined on Windows, which records none.
export function pumpMissing(project, pathValue) {
  return process.platform === 'win32' ? undefined : missingCommands(neededCommands(project), pathValue);
}

// The doctor's warning for a pump that has not ended, is alive and lists missing commands, or null. A status with no
// list (written by an older release, or on Windows) adds nothing.
export function pumpPathWarning(status, { alive }) {
  const missing = status?.missingCommands;
  if (!status || typeof status !== 'object' || ['ended', 'handoff'].includes(status.phase) || !alive || !Array.isArray(missing) || !missing.length) return null;
  return `pump: process ${status.pid} cannot find ${missing.join(', ')} on its PATH, so its landing checks fail on a missing tool; restart the pump with your own PATH (see ${GUIDE})`;
}
