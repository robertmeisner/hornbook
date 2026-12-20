import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';

export function localSocket(name, { platform = process.platform, tmp = os.tmpdir(), root = '/tmp', uid = process.getuid?.(), bind = false, probe = false } = {}) {
  if (platform === 'win32') return `\\\\.\\pipe\\hb-${name}`;
  if (platform === 'linux') return `\0hb-${name}`;
  const file = `hb-${name}.sock`;
  const address = path.join(tmp, file);
  // Darwin reserves one of the 104 sun_path bytes for the terminating NUL.
  if (platform !== 'darwin' || Buffer.byteLength(address) <= 103) return address;

  const dir = path.join(root, `hb-${uid}`);
  if (bind) {
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat && probe) return null;
  if ((bind || stat) && (!stat?.isDirectory() || stat.uid !== uid || (stat.mode & 0o777) !== 0o700)) {
    throw new Error(`unsafe socket directory ${dir}: expected a private directory owned by the current user`);
  }
  return path.join(dir, file);
}

export function projectSocket(project, role, options) {
  const common = commonDir(project);
  if (!common) throw new Error('cannot identify the project Git common directory');
  const real = path.resolve(fs.realpathSync(common)).replaceAll('\\', '/');
  const key = createHash('sha256').update(process.platform === 'win32' ? real.toLowerCase() : real).digest('hex').slice(0, 24);
  return localSocket(`${role}-${key}`, options);
}

export const pumpLockAddress = (project, options) => projectSocket(project, 'pump', options);
