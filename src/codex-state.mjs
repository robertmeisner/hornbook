import fs from 'node:fs';
import path from 'node:path';

// Only a simple top-level setting is conclusive. Never mistake a comment, another
// profile's setting or the contents of a multiline string for this run's path.
// undefined means absent, null means we cannot establish the setting.
function sqliteHome(folder) {
  if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) return null;
  const file = path.join(folder, 'config.toml');
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return undefined;
  if (!info.isFile() || info.nlink > 1 || info.size > 1024 * 1024) return null;
  const config = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(file));
  let value, table = false;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/"""|'''|^"[^"]*\\/.test(line)) return null;
    if (line.startsWith('[')) table = true;
    if (!line.includes('sqlite_home')) continue;
    const match = /^(?:sqlite_home|"sqlite_home"|'sqlite_home')\s*=\s*('[^']*'|"(?:[^"\\]|\\.)*")\s*(?:#.*)?$/.exec(line);
    if (!match || table || value !== undefined) return null;
    value = match[1].startsWith("'") ? match[1].slice(1, -1) : JSON.parse(match[1]);
  }
  return value;
}

// A relative path can resolve differently inside a worktree. Do not follow a
// network share or resolve '..' across a symlink on behalf of the worker.
function local(dir) {
  return dir && path.isAbsolute(dir) && !/^[\\/]{2}|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(dir)
    && (process.platform !== 'win32' || /^[a-z]:/i.test(dir));
}

export function codexState(project, env) {
  let dir;
  try {
    const user = process.platform === 'win32' ? env.USERPROFILE : env.HOME;
    const home = env.CODEX_HOME || (user && path.join(user, '.codex'));
    if (!local(home)) return 'unknown';
    const configured = sqliteHome(home);
    // Whether Codex will trust a project override in the run's checkout is unknown here.
    if (configured === null || sqliteHome(path.join(project, '.codex')) !== undefined) return 'unknown';
    dir = configured ?? env.CODEX_SQLITE_HOME ?? home;
    if (!local(dir) || !fs.statSync(dir).isDirectory()) return 'unknown';
  } catch { return 'unknown'; }

  try {
    fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
    // Windows access() ignores ACLs. Verify creation with a private empty directory.
    if (process.platform === 'win32') {
      const probe = fs.mkdtempSync(path.join(dir, '.hb-'));
      try { fs.rmdirSync(probe); } catch { return 'unknown'; }
    }
    return 'writable';
  } catch (error) {
    return ['EROFS', 'EACCES', 'EPERM'].includes(error.code) ? 'unwritable' : 'unknown';
  }
}
