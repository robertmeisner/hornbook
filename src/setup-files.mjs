// The files a fresh worktree needs from this checkout after an activation, read without changing anything: hb apply stages
// them (src/apply.mjs), and hb doctor names them while they are not committed (src/setup-saved.mjs).
import path from 'node:path';
import { lockName, manifestName, showState, stateRel } from './names.mjs';
import { readActive, readLedger } from './project.mjs';
import { ownCheckout, sourceVersionRecords } from './source-release.mjs';
import { STATE_GIT_FILES, exists, git, run, walk } from './util.mjs';

// The state files a later apply or a fresh worktree reads, besides the release's own files in the ledger.
const setupState = (project) => [...Object.keys(STATE_GIT_FILES), 'active.json', 'ledger.json'].map((f) => stateRel(project, f));

// Repo-relative paths Git reports as changed against HEAD or the index, staged and unstaged, each untracked file
// under its own name, mapped to its two status letters. With -z Git never quotes a path, so spaces, metacharacters
// and leading dashes survive.
export function changedPaths(project) {
  const res = git(project, 'status', '--porcelain', '-z', '--untracked-files=all');
  if (!res.ok) return new Map();
  const parts = res.stdout.split('\0');
  const out = new Map();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    out.set(entry.slice(3), xy);
    // A rename or copy names its source in the next entry. A renamed source is gone, so it stages like a deletion.
    if (/^[RC]/.test(xy)) out.set(parts[++i], xy[0] === 'R' ? 'D ' : xy);
  }
  return out;
}

// The paths a ledger names, from a commit or the index; an absent or unreadable ledger names nothing.
function ledgerPaths(project, ref) {
  const res = showState((spec) => git(project, 'show', spec), ref, 'ledger.json');
  if (!res.ok) return [];
  try { return Object.keys(JSON.parse(res.stdout).files ?? {}); } catch { return []; }
}

// Activation-owned files a project's own ignore rules hide: `git status` never reports them, so a fresh worktree would
// lack them until they are force-added and committed too. Both sides are NUL-separated: without -z Git C-quotes a
// non-ASCII, quote or backslash path, and the quoted string is not a pathname Git accepts back.
function ignoredOwned(project, owned) {
  const rels = [...owned].filter((rel) => exists(path.join(project, rel)));
  if (!rels.length) return [];
  const res = run('git', ['check-ignore', '-z', '--stdin'], { cwd: project, allowFail: true, input: rels.map((rel) => `${rel}\0`).join('') });
  return res.status === 0 ? res.stdout.split('\0').filter(Boolean) : [];
}

// The active release payload is ignored by the state folder's .gitignore, so it is outstanding until force-added and committed.
function payloadChanges(project, rel, changed) {
  const tracked = new Set(git(project, 'ls-files', '-z', '--', `:(literal)${rel}`).stdout.split('\0').filter(Boolean));
  return walk(path.join(project, rel)).filter((f) => !tracked.has(`${rel}/${f}`) || changed.has(`${rel}/${f}`)).length;
}

// The release folders Git still tracks under the state folder's releases/, the active one aside: a payload is generated
// (the state folder's .gitignore says so), and only the active one has to be in Git for a run cut from it. Removing one
// from the index keeps its files on disk, so a rollback still finds it (docs/guide/updating.md has the restore command).
function olderReleases(project, active) {
  const dir = stateRel(project, 'releases');
  const res = git(project, 'ls-files', '-z', '--', `:(literal)${dir}`);
  if (!res.ok) return [];
  const depth = dir.split('/').length + 1;
  const folders = new Set();
  for (const rel of res.stdout.split('\0')) {
    const parts = rel.split('/');
    if (parts.length > depth) folders.add(parts.slice(0, depth).join('/'));
  }
  folders.delete(active ? stateRel(project, `releases/${active}`) : '');
  return [...folders].sort();
}

// The release's files, the state apply writes, the active release payload, and the removals an earlier activation made. HEAD
// and index ledgers still name a removal after a no-op. `addable` is what a plain git add takes, `ignored` what needs -f.
// `changed` names the changes that count; without it every one against HEAD or the index does.
export function setupFiles(project, changed = changedPaths(project)) {
  const id = readActive(project).release;
  const owned = new Set(Object.keys(readLedger(project).files ?? {}));
  const ignored = new Set(ignoredOwned(project, [...owned, ...setupState(project)]));
  // A source checkout's own upgrade prepares these version records (prepareSource), so the setup stages them too (DH-1224).
  const records = ownCheckout(project) ? sourceVersionRecords : [];
  const paths = new Set([...owned, manifestName(project), lockName(project), ...setupState(project), ...records].filter((rel) => changed.has(rel)));
  for (const rel of ignored) paths.add(rel);
  const removals = new Set();
  for (const rel of [...ledgerPaths(project, 'HEAD'), ...ledgerPaths(project, ':0')]) {
    if (owned.has(rel) || exists(path.join(project, rel)) || !changed.has(rel)) continue;
    paths.add(rel);
    removals.add(rel);
  }
  const payload = id && stateRel(project, `releases/${id}`);
  const releaseCount = payload && exists(path.join(project, payload)) ? payloadChanges(project, payload, changed) : 0;
  // git rm --cached has already taken these older files out of ls-files. They still count until commit.
  const retired = [...changed].filter(([file, status]) => status === 'D ' && file.startsWith(`${stateRel(project, 'releases')}/`) && !file.startsWith(`${payload}/`)).length;
  const release = releaseCount ? payload : null;
  const sorted = [...paths].sort();
  // A removal already staged has nothing left to add, and Git refuses an explicit path that matches no file. An ignored
  // path needs -f, so the plain command never names it.
  const addable = sorted.filter((rel) => !ignored.has(rel) && !(removals.has(rel) && changed.get(rel) === 'D '));
  return { owned, paths: sorted, addable, removals: [...removals].sort(), ignored: [...ignored].sort(), release, releaseCount, retired, olderReleases: olderReleases(project, id) };
}
