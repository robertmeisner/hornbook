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
  // The device number can change when the same filesystem is mounted after reboot.
  const { birthtimeNs, ino } = fs.statSync(common, { bigint: true });
  const key = sha256(JSON.stringify([process.getuid?.(), project, common, String(birthtimeNs), String(ino)]));
  const home = os.homedir();
  const base = path.join(home, '.local/state/hornbook/startup', key);
  const user = path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'systemd/user');
  const name = `hb-pump-${key}.service`;
  const unit = path.join(user, name);
  const link = path.join(user, 'default.target.wants', name);
  const consent = path.join(base, 'consent.json');
  const saved = exists(consent) ? JSON.parse(read(consent)) : null;
  if (saved && (!/^[0-9a-f-]{36}$/.test(saved.id) || !path.isAbsolute(saved.node) || !path.isAbsolute(saved.cli)))
    throw new Error('invalid startup consent');
  const argv = [saved?.node ?? process.execPath, saved?.cli ?? path.resolve(cli), 'pump', '--continuous', '--startup', key, '--project', project];
  // ':' disables environment expansion. systemd still expands percent specifiers.
  const body = `[Unit]
Description=Hornbook continuous delivery

[Service]
Type=exec
ExitType=cgroup
ExecStart=:${argv.map(quote).join(' ')}
`;
  function ownedEntries() {
    const file = exists(unit), wants = exists(link);
    if ((file && (!saved || !file.isFile() || read(unit) !== body)) ||
        (wants && (!saved || !wants.isSymbolicLink() || fs.readlinkSync(link) !== unit))) {
      throw new Error(`unrelated or changed systemd entry at ${unit} or ${link}, refusing to change it`);
    }
    return { file, wants };
  }
  const { file, wants } = ownedEntries();
  const enabled = !!(file && wants && saved);
  const intent = saved && path.join(base, `${saved.id}.json`);
  let state = null;
  if (enabled && exists(intent)) {
    try { state = JSON.parse(read(intent)); }
    catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      state = { waiting: true };
    }
  }
  function apply(enable) {
    if (enable === enabled && (enable || !saved)) return;
    if (process.platform !== 'linux' || !path.isAbsolute(user)) throw new Error('startup requires Linux and a systemd user manager');
    const manager = (...args) => {
      const result = spawnSync('systemctl', ['--user', ...args], { windowsHide: true, encoding: 'utf8', timeout: 10000 });
      if (result.status !== 0) throw new Error(`systemd user manager failed to ${args[0]} (systemctl exit ${result.status ?? 'unavailable'})`);
      return result.stdout;
    };
    if (!(parseInt(manager('show', '--property=Version', '--value'), 10) >= 250)) throw new Error('startup requires systemd 250 or later for ExitType=cgroup');
    if (enable) {
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      fs.mkdirSync(path.dirname(link), { recursive: true });
      if (!saved) fs.writeFileSync(consent, JSON.stringify({ id: randomUUID(), node: argv[0], cli: argv[1] }), { flag: 'wx', mode: 0o600 });
      let created = false, linked = false;
      try {
        if (!file) {
          fs.writeFileSync(unit, body, { flag: 'wx', mode: 0o600 });
          created = true;
        }
        if (!wants) {
          fs.symlinkSync(unit, link);
          linked = true;
        }
        manager('daemon-reload');
      } catch (error) {
        if (linked && fs.readlinkSync(link) === unit) fs.unlinkSync(link);
        if (created && read(unit) === body) fs.unlinkSync(unit);
        if (!saved) fs.unlinkSync(consent);
        throw error;
      }
    } else {
      // A manager query can outlive the entries and consent we previewed.
      if (JSON.parse(read(consent)).id !== saved.id) throw new Error('startup consent changed');
      const current = ownedEntries();
      if (current.wants) fs.unlinkSync(link);
      if (current.file) fs.unlinkSync(unit);
      fs.unlinkSync(consent);
      if (exists(intent)) fs.unlinkSync(intent);
      manager('daemon-reload');
    }
  }
  return { project, key, enabled, state, intent, unit, link, argv, apply, incomplete: !!saved && !enabled };
}
