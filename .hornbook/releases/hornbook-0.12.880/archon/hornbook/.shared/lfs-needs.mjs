// DH-2912: the Git LFS files a project's checks read, for worktrees that hold pointer files:
//   node .archon/workflows/hornbook/.shared/lfs-needs.mjs setup [<the project's checkSetup command>...]
//   node .archon/workflows/hornbook/.shared/lfs-needs.mjs path <file>
// `setup` fills the files `lfs.needs` names from the local store, never a download, then runs the project's own command.
// `path` prints where the shared store keeps the content of one file and leaves the pointer in the worktree.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pointerText } from './lfs-bytes.mjs';
import { manifestPath } from './names.mjs';

const refuse = (message) => { console.error(`lfs-needs: ${message}`); process.exit(1); };
const git = (...args) => {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
  if (r.error) refuse(`cannot run git ${args[0]}: ${r.error.message}`);
  return r;
};
const chunks = (list) => Array.from({ length: Math.ceil(list.length / 100) }, (_, i) => list.slice(i * 100, i * 100 + 100));
const shown = (list) => `${list.slice(0, 20).join(', ')}${list.length > 20 ? ` and ${list.length - 20} more` : ''}`;
// The Git LFS files that every one of `specs` finds, or null when one of them finds none.
function tracked(specs) {
  const r = git('ls-files', '-z', '--error-unmatch', '--', ...specs);
  if (r.status > 1) refuse(r.stderr.trim());
  return r.status === 0 ? [...new Set(r.stdout.split('\0').filter(Boolean))] : null;
}
// The pointer text in the worktree; '' for any other content, null when the file is not there.
function pointer(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat ? (stat.isFile() && pointerText(file, stat.size)) || '' : null;
}

// The list belongs to the checked-out commit, so a task that adds a clip names it itself. A commit that sets none gets the
// one its release was built with, which can come from a profile.
function needed() {
  let list;
  try {
    const own = manifestPath('.');
    list = fs.existsSync(own) ? JSON.parse(fs.readFileSync(own, 'utf8')).lfs?.needs : undefined;
    list ??= JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'lfs.json'), 'utf8')).needs;
  } catch (error) { refuse(`cannot read lfs.needs: ${error.message}`); }
  if (!Array.isArray(list) || !list.every((n) => typeof n === 'string' && n.trim())) refuse('lfs.needs must be an array of file names or patterns');
  return list;
}

function fill(names) {
  const spec = (name) => `:(attr:filter=lfs)${name}`;
  const files = new Set();
  for (const some of chunks(names)) {
    const found = tracked(some.map(spec));
    if (!found) refuse(`lfs.needs names ${some.filter((n) => !tracked([spec(n)])).map((n) => JSON.stringify(n)).join(', ')}, which matches no Git LFS file of this commit`);
    found.forEach((f) => files.add(f));
  }
  const empty = () => [...files].filter((f) => pointer(f) !== '');
  // git lfs checkout reads each path as a pattern: the slash keeps a top-level name to the top folder.
  // shortcut: a ? for each bracket may also fill another file of a like name; escape it when Git LFS reads an escape.
  for (const some of chunks(empty())) {
    const r = git('lfs', 'checkout', '--', ...some.map((f) => (f.includes('/') ? f : `/${f}`).replace(/[[\]]/g, '?')));
    if (r.status !== 0) refuse(`git lfs checkout failed: ${r.stderr.trim()}`);
  }
  const missing = empty();
  if (missing.length) refuse(`this computer has no content for ${shown(missing)}, which lfs.needs names; run git lfs pull in your own checkout of this commit`);
  console.log(`lfs-needs: ${files.size} Git LFS file${files.size === 1 ? '' : 's'} filled for the checks`);
}

function place(file) {
  const found = tracked([`:(literal,attr:filter=lfs)${file}`]);
  // A folder finds the files in it, so the one file found must have the name given.
  if (found?.length !== 1 || path.basename(found[0]) !== path.basename(file)) refuse(`${file} is not a file in Git LFS`);
  const text = pointer(found[0]);
  if (text === '') return path.resolve(found[0]);
  const oid = /^oid sha256:([0-9a-f]{64})$/m.exec(text ?? git('cat-file', 'blob', `:./${found[0]}`).stdout)?.[1];
  const store = /^LocalMediaDir=(.+)$/m.exec(git('lfs', 'env').stdout)?.[1].trim();
  const at = oid && store && path.join(store, oid.slice(0, 2), oid.slice(2, 4), oid);
  if (!at || !fs.existsSync(at)) refuse(`this computer has no content for ${file}; run git lfs pull in your own checkout of this commit`);
  return path.resolve(at);
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === 'path' && rest.length === 1 && rest[0]) console.log(place(rest[0]));
else if (mode === 'setup') {
  const names = needed();
  if (names.length) fill(names);
  if (rest.length) {
    const own = spawnSync(rest[0], rest.slice(1), { stdio: 'inherit', windowsHide: true });
    if (own.error) refuse(`cannot run the project's checkSetup ${rest[0]}: ${own.error.message}`);
    process.exitCode = own.status ?? 1;
  }
} else refuse('usage: lfs-needs.mjs setup [<command>...] or lfs-needs.mjs path <file>');
