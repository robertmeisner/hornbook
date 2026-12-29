// DH-2910: the Git LFS versions a range of commits brings in. A bundle holds only their pointers, and git lfs prune deletes
// the content once no branch reaches the commits.
import fs from 'node:fs';
import path from 'node:path';
import { withLongPaths } from './git-longpaths.mjs';
import { readObjects, sizedObjects } from './receipt-parts.mjs';
import { hashFile } from './store.mjs';
import { run } from './util.mjs';

const POINTER = /^version https:\/\/(?:git-lfs|hawser)\.github\.com\/spec\/v1\n(?:ext-.*\n)*oid sha256:([0-9a-f]{64})\nsize \d+\n/;
const POINTER_BYTES = 1024; // Git LFS takes no larger blob for a pointer

// { ok, versions: [{ path, oid, file }] } of the commits revs (git rev-list --stdin) name in worktree dir, file being where
// this computer holds the content; the shape of a failed Git command when Git fails or a content is not found.
export function committedMedia(dir, revs) {
  const ask = (args, opts) => run('git', args, { ...opts, cwd: dir, allowFail: true, env: withLongPaths(process.env) });
  const listed = ask(['rev-list', '--objects', '--stdin'], { input: revs });
  if (!listed.ok) return listed;
  // `<id> <path>`; a commit has no path. The tip's tree and an unnamed object have an empty one.
  const named = new Map(listed.stdout.split('\n').filter((l) => l.indexOf(' ') > 0).map((l) => [l.slice(0, l.indexOf(' ')), l.slice(l.indexOf(' ') + 1)]));
  const env = withLongPaths(process.env);
  let read;
  try {
    const small = sizedObjects(dir, [...named.keys()], { env }).filter(({ type, size }) => type === 'blob' && size <= POINTER_BYTES);
    read = [...readObjects(dir, small, { env })];
  } catch (e) { return { ok: false, stderr: e.message }; }
  if (!read.length) return { ok: true, versions: [] };
  const setting = ask(['config', '--type=path', '--get', 'lfs.storage']);
  const common = ask(['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common.ok) return common;
  const store = path.resolve(common.stdout.trim(), (setting.ok && setting.stdout.trim()) || 'lfs', 'objects');
  const holds = (file, oid) => { try { return hashFile(file) === oid; } catch { return false; } };
  const versions = [];
  for (const [{ id }, body] of read) {
    if (!body) return { ok: false, stderr: `git has no readable object ${id} of "${named.get(id)}"` };
    const oid = POINTER.exec(body.toString('latin1'))?.[1];
    if (!oid || versions.some((v) => v.oid === oid)) continue;
    const name = named.get(id);
    const file = [path.join(store, oid.slice(0, 2), oid.slice(2, 4), oid), path.join(dir, name)].find((f) => holds(f, oid));
    if (!file) return { ok: false, stderr: `the content of a committed version of "${name}" (sha256:${oid}) is not on this computer, so the archive cannot save it: run git lfs fetch --all in the worktree where a remote has it, or keep the commits on a branch` };
    versions.push({ path: name, oid, file });
  }
  return { ok: true, versions };
}
