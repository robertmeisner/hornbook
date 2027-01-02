// Whether the active release is one hb run refuses, or one whose folder differs from the copy the project saved, and the one
// step that puts it back (DH-3080). Read only: hb doctor prints the step, a person runs it. Release folders never change, so
// the copy to restore is one Git already holds.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stateRel } from './names.mjs';
import { ledgerProblems, readActive, readLedger, readRelease, releasePath } from './project.mjs';
import { onBranch, pushCommands } from './setup-saved.mjs';
import { exists, hashFile, run, walk } from './util.mjs';

// Reading the saved copy for a repair step must not fetch objects from a partial clone.
const gitEnv = () => ({ ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' });
const git = (cwd, ...args) => run('git', args, { cwd, env: gitEnv(), allowFail: true });

// The release files, licence texts among them, that differ from what the ledger records although the installed copies agree
// with it. An installed copy that differs too is drift, which has its own step.
function besideLedger(project, release, dir, ledger) {
  const installed = (rel) => { const file = path.join(project, rel); return exists(file) ? hashFile(file) : undefined; };
  return ledgerProblems(release, dir, ledger, project)
    .filter((rel) => !Object.hasOwn(ledger.reused ?? {}, rel) && (ledger.files?.[rel] ?? ledger.preexisting?.[rel]) === installed(rel));
}

// The same questions hostRelease (src/host.mjs) asks, of the release folder under `home`: the project, or a copy in a scratch folder.
function sound(project, active, home = project) {
  try {
    const { release, dir } = readRelease(home, active.release);
    if (!release) return false;
    if (active.content && ['id', 'content', 'lockFingerprint'].some((key) => release[key] !== (key === 'id' ? active.release : active[key]))) return false;
    const ledger = readLedger(project);
    return ledger.release !== active.release || !besideLedger(project, release, dir, ledger).length;
  } catch { return false; }
}

// The saved copy of the folder as { commit, tree, changed, added }, or null: the one this branch shares with `tip`, the commit runs
// start from, else the oldest one here that is sound. A later copy may be the damage itself, committed. `changed` and `added` say
// how the folder differs from the copy, also in the files no hash covers: the lock, the release record and the built-in guide.
function savedCopy(project, active, folder, tip, fine, directory) {
  const lines = (...args) => git(project, ...args).stdout.split(/\r?\n/).filter(Boolean);
  const prefix = git(project, 'rev-parse', '--show-prefix').stdout.trim(), tried = new Set();
  function* commits() {
    if (tip) yield* lines('merge-base', 'HEAD', tip);
    yield* lines('log', '--reverse', '--format=%H', 'HEAD', '--', folder);
  }
  for (const commit of commits()) {
    const tree = git(project, 'rev-parse', '--verify', '--quiet', `${commit}:./${folder}`).stdout.trim();
    if (!tree || tried.has(tree)) continue;
    tried.add(tree);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-release-copy-'));
    try {
      // An index of its own that holds only this copy: the project's index may lack the folder, or hold the damage.
      const read = (...args) => run('git', args, { cwd: project, env: { ...gitEnv(), GIT_INDEX_FILE: path.join(scratch, 'index') }, allowFail: true });
      if (!read('read-tree', `--prefix=${prefix}${folder}/`, tree).ok) continue;
      const held = new Set(read('ls-files', '-z', '--', folder).stdout.split('\0').map((file) => file.slice(folder.length + 1)));
      const copy = { commit, tree, changed: !directory || read('diff', '--quiet', '--', folder).status === 1,
        added: directory ? walk(releasePath(project, active.release)).filter((file) => !held.has(file)) : [] };
      if (fine && !copy.changed && !copy.added.length) return copy;
      if (read('checkout-index', '-a', '-q', `--prefix=${scratch}${path.sep}`).ok && sound(project, active, path.join(scratch, prefix))) return copy;
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  }
  return null;
}

// null for an undamaged release and for a folder that is not here, which hb doctor builds again. Else { changed, added, step }:
// `changed` says that files of the release itself are changed or missing, `added` lists files that are not part of it.
export function releaseDamage(project, { route, target } = {}) {
  const active = readActive(project), dir = active.release && releasePath(project, active.release);
  const entry = dir && fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!entry) return null;
  const directory = entry.isDirectory();
  const folder = stateRel(project, `releases/${active.release}`), fine = directory && sound(project, active);
  const inGit = git(project, 'rev-parse', '--is-inside-work-tree').ok;
  const copy = inGit && savedCopy(project, active, folder, target?.tip ?? target?.fallback?.tip, fine, directory);
  if (fine && !(copy && (copy.changed || copy.added.length))) return null;
  if (!copy) {
    const tracked = inGit && git(project, 'ls-files', '--', folder).stdout;
    const commands = [tracked && `git rm -r -f -q --cached -- ${folder}`, `git clean -ffdxq -- ${folder}`].filter(Boolean);
    return { changed: true, added: [], step: inGit
      ? `no undamaged copy of ${folder} is in Git, so hb doctor builds it again once the damaged one is gone. Move out what you added there, then remove the folder: run ${commands.join(', then ')}; then hb doctor again`
      : `move what you added out of ${folder}, then remove that folder; hb doctor then builds it again` };
  }
  const { changed, added } = copy;
  const damaged = git(project, 'rev-parse', `HEAD:./${folder}`).stdout.trim() !== copy.tree;
  const branch = target?.branch ?? null;
  const push = damaged && route && branch && onBranch(project, branch) ? pushCommands(project, route, branch, target.tip) : [];
  const commands = [`git restore --source=${damaged ? copy.commit.slice(0, 12) : 'HEAD'} --staged --worktree -- ${folder}`,
    ...(added.length ? [`git clean -ffdxq -- ${folder}`] : []),
    ...(damaged ? [`git commit -m "Restore the Hornbook release" -- ${folder}`, ...push] : [])];
  const keep = directory ? '' : `move the entry at ${folder} aside if you want to keep it, then `;
  return { changed, added, step: `${keep}${added.length ? `move ${named(added)} out of ${folder} if you want to keep ${added.length > 1 ? 'them' : 'it'}, then remove what was added and restore` : 'restore'} the saved copy of the release: run ${commands.join(', then ')}; then hb doctor again` };
}

export const named = (files) => `${files.slice(0, 10).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}`;
