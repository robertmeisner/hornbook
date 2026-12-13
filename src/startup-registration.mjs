import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { sha256 } from './util.mjs';
import { primaryOf } from './pump-status.mjs';

const exists = file => fs.lstatSync(file, { throwIfNoEntry: false });
const read = file => fs.readFileSync(file, 'utf8');
const quote = value => {
  if (/[\x00-\x1f\x7f]/.test(value)) throw new Error('unsupported control character in systemd path');
  return JSON.stringify(value.replaceAll('%', '%%'));
};

export function registration(dir, cli = process.argv[1]) {
  const project = fs.realpathSync(primaryOf(dir));
  const common = fs.realpathSync(commonDir(project));
  const { dev, ino } = fs.statSync(common, { bigint: true });
  const key = sha256(JSON.stringify([process.getuid?.(), project, common, String(dev), String(ino)]));
  const home = os.homedir();
  const base = path.join(home, '.local/state/hornbook/startup', key);
  const user = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd/user');
  const name = `hb-pump-${key}.service`;
  const unit = path.join(user, name);
  const link = path.join(user, 'default.target.wants', name);
  const consent = path.join(base, 'consent.json');
  const saved = exists(consent) ? JSON.parse(read(consent)) : null;
  const argv = [saved?.node ?? process.execPath, saved?.cli ?? path.resolve(cli), 'pump', '--continuous', '--startup', key, '--project', project];
  // ':' disables environment expansion. systemd still expands percent specifiers.
  const body = `[Unit]
Description=Hornbook continuous delivery

[Service]
Type=exec
ExitType=cgroup
ExecStart=:${argv.map(quote).join(' ')}
`;
  const file = exists(unit), wants = exists(link);
  if ((file && (!saved || !file.isFile() || read(unit) !== body)) ||
      (wants && (!saved || !wants.isSymbolicLink() || fs.readlinkSync(link) !== unit))) {
    throw new Error(`unrelated or changed systemd entry at ${unit} or ${link}, refusing to change it`);
  }
  const enabled = !!(file && wants && saved);
  const intent = saved && path.join(base, `${saved.id}.json`);
  const state = enabled && exists(intent) ? JSON.parse(read(intent)) : null;
  function apply(enable) {
    if (enable === enabled && (enable || !saved)) return;
    if (process.platform !== 'linux' || !path.isAbsolute(user)) throw new Error('startup requires Linux and a systemd user manager');
    const manager = (...args) => {
      const result = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8', timeout: 10000 });
      if (result.status !== 0) throw new Error(`systemd user manager failed to ${args[0]} (systemctl exit ${result.status ?? 'unavailable'})`);
      return result.stdout;
    };
    if (!(parseInt(manager('show', '--property=Version', '--value'), 10) >= 250)) throw new Error('startup requires systemd 250 or later for ExitType=cgroup');
    if (enable) {
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      fs.mkdirSync(path.dirname(link), { recursive: true });
      if (!saved) fs.writeFileSync(consent, JSON.stringify({ id: randomUUID(), node: argv[0], cli: argv[1] }), { flag: 'wx', mode: 0o600 });
      if (!file) fs.writeFileSync(unit, body, { flag: 'wx', mode: 0o600 });
      if (!wants) fs.symlinkSync(unit, link);
      try { manager('daemon-reload'); }
      catch (error) {
        if (!wants) fs.unlinkSync(link);
        if (!file) fs.unlinkSync(unit);
        if (!saved) fs.unlinkSync(consent);
        throw error;
      }
    } else {
      if (wants) fs.unlinkSync(link);
      if (file) fs.unlinkSync(unit);
      manager('daemon-reload');
      fs.unlinkSync(consent);
      if (exists(intent)) fs.unlinkSync(intent);
    }
  }
  return { project, key, enabled, state, intent, unit, link, argv, apply, incomplete: !!saved && !enabled };
}
