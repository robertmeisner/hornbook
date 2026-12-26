// DH-2910: the media files only this worktree holds because Git ignores them: ignored files of a kind the project keeps
// in Git LFS (filter=lfs), such as a render. git status is silent about them, and they go with the folder. Needs Git, not
// Git LFS.
import fs from 'node:fs';
import path from 'node:path';
import { keptFiles } from './deliverables.mjs';
import { withLongPaths } from './git-longpaths.mjs';
import { citedObjects, hashFile, objectSizes } from './store.mjs';
import { run } from './util.mjs';

const NONE = { files: [], reason: null };
const attempt = (fn, otherwise) => { try { return fn(); } catch { return otherwise; } };

// Whether a path relative to folder dir belongs to installed packages, which can be installed again: node_modules, or a
// Python environment (a folder with a pyvenv.cfg).
export function installedIn(dir) {
  const environments = new Map();
  const inEnvironment = (folder) => {
    if (folder === '.') return false;
    if (!environments.has(folder)) environments.set(folder, fs.existsSync(path.join(dir, folder, 'pyvenv.cfg')) || inEnvironment(path.posix.dirname(folder)));
    return environments.get(folder);
  };
  return (f) => f.split('/').includes('node_modules') || inEnvironment(path.posix.dirname(f));
}

// { files, reason }: the ignored media files of worktree dir, relative to it, that hb keeps nowhere else, and why dir
// stays for them, or null. When Git gives no answer files is null.
export function ignoredMedia(project, dir) {
  const ask = (args, opts) => run('git', args, { ...opts, cwd: dir, allowFail: true, env: withLongPaths(process.env) });
  const unknown = (r) => ({ files: null, reason: `Git cannot say whether it holds ignored media: ${(r.stderr || r.error?.message || `git exited ${r.status}`).trim().split('\n').pop()}` });
  // Every ignored file, not the pathspec :(attr:filter=lfs): Git 2.56 looks for that one only in folders with a tracked file.
  const listed = ask(['--no-optional-locks', 'ls-files', '-z', '--others', '--ignored', '--exclude-standard']);
  if (!listed.ok) return unknown(listed);
  const installed = installedIn(dir);
  // A repository of its own is listed as a folder, `<path>/`; innerRepository judges it.
  const names = listed.stdout.split('\0').filter((f) => f && !f.endsWith('/') && !installed(f));
  if (!names.length) return NONE;
  const attr = ask(['check-attr', '-z', '--stdin', 'filter'], { input: names.map((f) => `${f}\0`).join('') });
  if (!attr.ok) return unknown(attr);
  const media = [...attr.stdout.matchAll(/([^\0]+)\0filter\0([^\0]*)\0/g)].filter((m) => m[2] === 'lfs').map((m) => m[1]);
  // A link goes without what it points at. A file that cannot be looked at stays in the list.
  const files = notKept(project, dir, media.filter((f) => attempt(() => !fs.lstatSync(path.join(dir, f)).isSymbolicLink(), true)));
  return files.length ? { files, reason: `it holds media that Git ignores and hb keeps nowhere else: "${files[0]}"${files.length > 1 ? ` and ${files.length - 1} more` : ''}; run hb store put <file> and write the hash it prints in a tracked file or on the task, or move the file out of the worktree` } : NONE;
}

// The files whose content is neither a deliverable nor an artifact store object that a tracked file or a task names. A file
// is hashed only when a kept one has its size; what cannot be read counts as not kept.
function notKept(project, dir, files) {
  if (!files.length) return files;
  const bytes = (file) => attempt(() => fs.statSync(file).size, null);
  const objects = attempt(() => objectSizes(project), new Map());
  const delivered = attempt(() => keptFiles(project), []).map((file) => ({ file, size: bytes(file) }));
  const sizes = new Set([...objects.values(), ...delivered.map((d) => d.size)]);
  const hashes = new Map();
  for (const f of files) {
    const size = bytes(path.join(dir, f));
    const hash = size !== null && sizes.has(size) && attempt(() => hashFile(path.join(dir, f)), null);
    if (hash) hashes.set(f, { hash, size });
  }
  const cited = attempt(() => citedObjects(project, [...hashes.values()].map((h) => h.hash).filter((h) => objects.has(h))), new Set());
  const isKept = ({ hash, size }) => cited.has(hash) || delivered.some((d) => d.size === size && attempt(() => hashFile(d.file) === hash, false));
  return files.filter((f) => !hashes.has(f) || !isKept(hashes.get(f)));
}
