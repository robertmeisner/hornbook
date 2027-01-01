// hb clean's left-behind browser folders (DH-3183). On Linux a browser under a temporary folder with a long path works in a
// short one, /tmp/hb-browser-<random> (openBrowser in components/backlog/lib/browser.mjs). It goes when the command ends; a
// command stopped with Ctrl-C or a kill gets no chance to remove it. After a day, and once the process that made it is gone,
// nobody needs it any more. A folder of an older release names no process and goes by its age alone.
import fs from 'node:fs';
import path from 'node:path';
import { bytesOf } from './clean-releases.mjs';
import { tempOwnerLive } from './util.mjs';

export const BROWSER_KIND = 'browser-folder';
const DAY_MS = 24 * 3600 * 1000;
const unreadable = (e) => `it cannot be read (${e.code ?? e.message})`;

// Why a folder stays, null when it may go, or undefined when it is not a real folder of this user: a link, a file, another person's.
function keepReason(dir) {
  const s = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!s?.isDirectory() || s.uid !== process.getuid()) return undefined;
  const pid = tempOwnerLive(dir);
  if (pid) return `in use by pid ${pid}`;
  return Date.now() - s.mtimeMs < DAY_MS ? 'it is less than a day old' : null;
}

/** { remove, keep } of browser-folder items: { kind, name, path, reason, bytes }, one for each such folder of this user directly
 * in `root`. HB_TEST_BROWSER_TMP_ROOT names the folder a test uses in place of /tmp. */
export function browserPlan(root = process.env.HB_TEST_BROWSER_TMP_ROOT || '/tmp') {
  const remove = [];
  const keep = [];
  if (process.platform !== 'linux') return { remove, keep };
  const add = (to, dir, reason, bytes = null) => to.push({ kind: BROWSER_KIND, name: dir, path: dir, reason, bytes });
  let names = [];
  try { names = fs.readdirSync(root); } catch (e) { if (e.code !== 'ENOENT') add(keep, root, unreadable(e)); }
  for (const name of names.filter((n) => n.startsWith('hb-browser-')).sort()) {
    const dir = path.join(root, name);
    try {
      const why = keepReason(dir);
      if (why) add(keep, dir, why);
      else if (why === null) add(remove, dir, 'a browser command that was stopped left it behind', bytesOf(dir));
    } catch (e) { if (e.code !== 'ENOENT') add(keep, dir, unreadable(e)); }
  }
  return { remove, keep };
}

/** Why a listed folder may no longer go, or null. */
export function browserChanged(item) {
  try {
    const why = keepReason(item.path);
    return why === undefined ? 'gone or replaced since the listing' : why;
  } catch (e) { return unreadable(e); }
}

/** Removes the folder with what the browser left in it, following no link; { ok, stderr }. */
export function browserRemove(item) {
  try {
    fs.rmSync(item.path, { recursive: true });
    return { ok: true };
  } catch (e) { return { ok: false, stderr: e.message }; }
}
