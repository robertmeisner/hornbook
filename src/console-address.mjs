// The address of an Archon console (DH-3137): where hb asks for it and where its links lead.
import path from 'node:path';
import { readJson } from './util.mjs';

// The host in the web address of a console that listens on `host`, read as a browser reads it: 127.1 is 127.0.0.1 and ::1
// stands in brackets. A console on every address answers at 127.0.0.1, which also stands in for what is no host.
export function consoleHost(host) {
  const name = String(host ?? '');
  const colons = name.split(':').length - 1;
  if (!name || colons === 1 || /[\s/\\?#@]/.test(name)) return '127.0.0.1';
  let read;
  try { read = new URL(`http://${colons && name[0] !== '[' ? `[${name}]` : name}`).hostname; } catch { return '127.0.0.1'; }
  return ['0.0.0.0', '[::]'].includes(read) ? '127.0.0.1' : read;
}

// The hosts at which the console on `port` is asked, in order: `address`, the one of hb's own record or start, then the one
// Archon's own server.json in `home` names for that port (one whose HOST stands in Archon's settings, or one hb has no
// record of, for which the caller gives no `address`).
export function consoleHosts(port, { address, home }) {
  let server = null;
  try { server = home && readJson(path.join(home, 'server.json'), null); } catch { /* Archon is writing it, or it is damaged */ }
  const known = [address, Number(server?.port) === port && server.host].filter((host) => host && typeof host === 'string');
  return known.length ? [...new Set(known.map(consoleHost))] : ['127.0.0.1'];
}

// The first health answer of the console on `port`, with the host that gave it as `address`, else null.
export async function askConsole(port, { health, ...where }) {
  for (const address of consoleHosts(port, where)) {
    const answer = await health(port, { address });
    if (answer?.version) return { version: answer.version, address };
  }
  return null;
}
