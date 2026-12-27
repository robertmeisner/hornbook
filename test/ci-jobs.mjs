// The jobs .github/workflows/ci.yml lists for a full and for a Mac-only run, each as { os, part }, or null when it has no such lists.
// The release check reads the full list with code of its own, so a mistake there does not hide here.
import fs from 'node:fs';

export function ciJobs() {
  const yml = fs.readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const lists = /^ {8}include: >-\n {10}\$\{\{ fromJSON\(inputs\.full && '([^']+)' \|\| '([^']+)'\) \}\}$/m.exec(yml);
  return lists && { full: JSON.parse(lists[1]), mac: JSON.parse(lists[2]) };
}
