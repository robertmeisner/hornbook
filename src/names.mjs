import fs from 'node:fs';
import path from 'node:path';

// The one lookup of the project's settings file and pin file (DH-803). components/backlog/lib/names.mjs and
// components/workflows/.shared/names.mjs are byte-identical copies, because a component cannot import src.
// A test keeps them equal; edit all three together.
const FILES = {
  manifest: { current: 'hornbook.json', old: 'harness.json' },
  lock: { current: 'hornbook.lock.json', old: 'harness.lock.json' },
};
// The lock inside a release folder is not the project's pin file: it keeps its name, a part of the release's content.
export const RELEASE_LOCK = 'harness.lock.json';

const has = (dir, f) => fs.existsSync(path.join(dir, f));

// The name a project uses for `kind`: the new name when present, the old one when only it exists, else the new name.
// A pin file not written yet follows the settings file, so a project with the old settings file never gets a second
// naming beside it. Both of a pair present is refused, because two files would disagree about one project.
function nameIn(dir, kind) {
  const { current, old } = FILES[kind];
  if (has(dir, current) && has(dir, old)) throw new Error(`both ${current} and ${old} exist in ${path.resolve(dir)}; keep one: move what ${old} holds into ${current} and delete ${old}, then run the command again`);
  if (has(dir, current)) return current;
  return has(dir, old) || (kind === 'lock' && nameIn(dir, 'manifest') === FILES.manifest.old) ? old : current;
}

export const manifestName = (dir) => nameIn(dir, 'manifest');
export const lockName = (dir) => nameIn(dir, 'lock');
export const manifestPath = (dir) => path.join(dir, manifestName(dir));
export const lockPath = (dir) => path.join(dir, lockName(dir));

// Every name the settings and pin files can have, for lists that must cover a project of either naming.
export const SETTINGS_FILES = Object.values(FILES).flatMap((f) => [f.current, f.old]);

// Both manifest names, the new one first: a base, a profile or a commit written by others can carry either.
export const MANIFEST_NAMES = [FILES.manifest.current, FILES.manifest.old];
export const baseManifestPath = (dir) => MANIFEST_NAMES.map((f) => path.join(dir, f)).find((f) => fs.existsSync(f)) ?? null;

// The old files a project holds, each as its name; the lookup refuses a project that holds both of a pair.
export const oldNamesIn = (dir) => Object.keys(FILES).filter((k) => nameIn(dir, k) === FILES[k].old && has(dir, FILES[k].old)).map((k) => FILES[k].old);

// The one stderr line for a project that still uses the old names, or null. hb prints it once per process tree:
// the environment mark keeps the hosts and scripts it starts from printing it again.
export function oldNamesNotice(dir) {
  const old = oldNamesIn(dir);
  if (!old.length || process.env.HB_OLD_NAMES_NOTICED) return null;
  process.env.HB_OLD_NAMES_NOTICED = '1';
  // It names the new names without promising a move: hb upgrade does not move the files yet (DH-806).
  const now = Object.values(FILES).filter((f) => old.includes(f.old)).map((f) => f.current);
  return `hb: this project still uses ${old.join(' and ')}; the new name${now.length > 1 ? 's are' : ' is'} ${now.join(' and ')}`;
}
