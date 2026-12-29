// Whether the active release is one hb run refuses, and the one step that puts it back (DH-3080). Read only: hb doctor prints
// the step, a person runs it. Release folders never change, so the copy to restore is one Git already holds.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stateName, stateRel } from './names.mjs';
import { ledgerProblems, readActive, readLedger, readRelease, releasePath } from './project.mjs';
import { onBranch, pushCommands } from './setup-saved.mjs';
import { exists, git, hashFile, run, walk } from './util.mjs';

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

// The newest commit here whose copy of the folder is sound, as { commit, tree, files }, or null.
function savedCopy(project, active, folder) {
  const tried = new Set();
  for (const commit of git(project, 'log', '--format=%H', 'HEAD', '--', folder).stdout.split(/\r?\n/).filter(Boolean)) {
    const tree = git(project, 'rev-parse', '--verify', '--quiet', `${commit}:./${folder}`).stdout.trim();
    if (!tree || tried.has(tree)) continue;
    tried.add(tree);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-release-copy-'));
    try {
      const dir = path.join(scratch, stateName(project), 'releases', active.release);
      fs.mkdirSync(dir, { recursive: true });
      const env = { ...process.env, GIT_INDEX_FILE: path.join(scratch, 'index') };
      const read = (...args) => run('git', args, { cwd: project, env, allowFail: true }).ok;
      if (read('read-tree', tree) && read('checkout-index', '-a', '-q', `--prefix=${dir}${path.sep}`) && sound(project, active, scratch)) return { commit, tree, files: walk(dir) };
    } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  }
  return null;
}

// null for a sound release and for a folder that is not here, which hb doctor builds again. Else { changed, added, step }:
// `changed` says that files of the release itself are changed or missing, `added` lists files that are not part of it.
export function releaseDamage(project, { route, target } = {}) {
  const active = readActive(project), dir = active.release && releasePath(project, active.release);
  if (!dir || !exists(dir) || sound(project, active)) return null;
  const folder = stateRel(project, `releases/${active.release}`);
  const inGit = git(project, 'rev-parse', '--is-inside-work-tree').ok;
  const copy = inGit && savedCopy(project, active, folder);
  if (!copy) {
    const tracked = inGit && git(project, 'ls-files', '--', folder).stdout;
    const commands = [tracked && `git rm -r -f -q --cached -- ${folder}`, `git clean -ffdxq -- ${folder}`].filter(Boolean);
    return { changed: true, added: [], step: inGit
      ? `no undamaged copy of ${folder} is in Git, so hb doctor builds it again once the damaged one is gone. Move out what you added there, then remove the folder: run ${commands.join(', then ')}; then hb doctor again`
      : `move what you added out of ${folder}, then remove that folder; hb doctor then builds it again` };
  }
  const held = new Set(copy.files), added = walk(dir).filter((file) => !held.has(file));
  // Whether another file differs shows without the added ones: Git compares the saved copy's files with the folder.
  const changed = git(project, 'diff', '--quiet', '--diff-filter=a', copy.commit, '--', folder).status !== 0;
  const damaged = git(project, 'rev-parse', `HEAD:./${folder}`).stdout.trim() !== copy.tree;
  const branch = target?.branch ?? null;
  const push = damaged && route && branch && onBranch(project, branch) ? pushCommands(project, route, branch, target.tip) : [];
  const commands = [`git restore --source=${damaged ? copy.commit.slice(0, 12) : 'HEAD'} --staged --worktree -- ${folder}`,
    ...(added.length ? [`git clean -ffdxq -- ${folder}`] : []),
    ...(damaged ? [`git commit -m "Restore the Hornbook release" -- ${folder}`, ...push] : [])];
  return { changed, added, step: `${added.length ? `move ${named(added)} out of ${folder} if you want to keep ${added.length > 1 ? 'them' : 'it'}, then remove what was added and restore` : 'restore'} the saved copy of the release: run ${commands.join(', then ')}; then hb doctor again` };
}

export const named = (files) => `${files.slice(0, 10).join(', ')}${files.length > 10 ? ` and ${files.length - 10} more` : ''}`;
