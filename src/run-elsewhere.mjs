// Which other project on this machine recorded a run (DH-2215): the pump names the owner of an active run it cannot place
// instead of advising an inspect command that refuses another project's run.
import fs from 'node:fs';
import path from 'node:path';
import { listedProjects, projectsList } from './changes.mjs';
import { statePath } from './names.mjs';

// Map(run id -> project folder) for each of `ids` that the run log (runs.jsonl) of another project in hb's list of projects
// records. This project, folders that are gone and unreadable files are skipped; any read failure means "not recorded".
export function runsElsewhere(project, ids, { env = process.env } = {}) {
  const found = new Map();
  if (!ids.length) return found;
  let others;
  try {
    const here = path.resolve(project);
    const mine = new Set(listedProjects(project, { env }).map((p) => p.identity));
    // `me: {}` skips this hb's identity: the release state of each project is not read here.
    others = projectsList({ env, me: {} }).filter((p) => path.resolve(p.path) !== here && !mine.has(p.identity));
  } catch { return found; }
  const wanted = new Set(ids);
  for (const p of others) {
    if (found.size === wanted.size) break;
    let text;
    try { text = fs.readFileSync(statePath(p.path, 'runs.jsonl'), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      try { const run = JSON.parse(line)?.run; if (wanted.has(run) && !found.has(run)) found.set(run, p.path); } catch { /* blank or partial */ }
    }
  }
  return found;
}
