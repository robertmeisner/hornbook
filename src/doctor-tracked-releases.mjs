import fs from 'node:fs';
import { stateRel } from './names.mjs';
import { printedArg, releasePath } from './project.mjs';
import { git, run } from './util.mjs';

const folderName = (active) => typeof active === 'string' && active.trim() && !/[/\\\0]|^\.{1,2}$/.test(active);
const literal = (rel) => printedArg(`:(literal)${rel}`);

export function trackedReleasesWarning(project, active) {
  if (!folderName(active)) return null;
  const dir = stateRel(project, 'releases');
  // Keep distinct Git path bytes even when filenames are not valid UTF-8.
  const activeBytes = Buffer.from(active).toString('latin1');
  const result = run('git', ['ls-files', '-z', '--', `:(literal)${dir}`], { cwd: project, encoding: 'latin1', allowFail: true });
  if (!result.ok || result.error || !result.stdout.endsWith('\0')) return null;

  const folders = new Set();
  let files = 0;
  // A conflicted path can appear once per index stage.
  for (const file of new Set(result.stdout.split('\0'))) {
    if (!file.startsWith(dir + '/')) continue;
    const relative = file.slice(dir.length + 1);
    const slash = relative.indexOf('/');
    if (slash < 1) continue;
    const folder = relative.slice(0, slash);
    if (folder === activeBytes) continue;
    folders.add(folder);
    files++;
  }
  if (!files) return null;
  const named = [...folders].sort().map((folder) => literal(`${dir}/${Buffer.from(folder, 'latin1').toString('utf8')}`));
  return `Git tracks ${files} file${files === 1 ? '' : 's'} in ${folders.size} inactive release folder${folders.size === 1 ? '' : 's'}. Stop tracking them with \`git rm -r --cached -- ${named.join(' ')}\`, then commit; their files stay on disk for a rollback.`;
}

// Git's active.json names the active release while Git lacks its folder, as after hb rollback and `git commit -a` (DH-2853).
// Judged by the index, so a project that keeps the state folder out of Git, and a switch not yet saved, get no line.
export function untrackedActiveWarning(project, active) {
  if (!folderName(active) || !fs.existsSync(releasePath(project, active))) return null;
  const saved = git(project, 'show', `:./${stateRel(project, 'active.json')}`);
  try { if (!saved.ok || JSON.parse(saved.stdout).release !== active) return null; } catch { return null; }
  const folder = stateRel(project, `releases/${active}`);
  const listed = git(project, 'ls-files', '--', `:(literal)${folder}/release.json`);
  if (!listed.ok || listed.stdout) return null;
  return `Git holds active.json but not the active release folder ${folder} it names, so another copy of the project cannot be set up. Save it with \`git add -f -- ${literal(folder)}\` and \`git commit\`, then push.`;
}
