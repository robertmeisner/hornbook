import { stateRel } from './names.mjs';
import { run } from './util.mjs';

export function trackedReleasesWarning(project, active) {
  if (typeof active !== 'string' || !active.trim() || /[/\\\0]|^\.{1,2}$/.test(active)) return null;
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
  return `Git tracks ${files} file${files === 1 ? '' : 's'} in ${folders.size} inactive release folder${folders.size === 1 ? '' : 's'}. Review the setup instructions printed by hb apply. Untracking keeps local rollback copies on disk.`;
}
