// When the tasks of an opened day began, which run built them, how they ended and which results they left (DH-2959), as
// "Done, last 24 hours" of the Overview tells them: GET /hb-ui/fun/day.json?project=KEY&tasks=ID,ID. Live asks for it once a
// person opens a day, and only the run records of the tasks it names are opened.
import { runsByTask } from './ui-fun-projects.mjs';
import { overviewMedia } from './ui-media.mjs';
import { builds } from './ui-overview-facts.mjs';
import { readJournal } from './ui-workflows.mjs';

const ID = /^[A-Za-z][A-Za-z0-9]*-\d+$/, MOST = 500;

export function dayReader() {
  return async (projects, query) => {
    const ids = [...new Set(String(query.get('tasks') ?? '').split(',').filter((id) => ID.test(id)))].slice(0, MOST);
    return { projects: ids.length ? projects.map((project) => {
      const journal = readJournal(project.dir), runs = runsByTask(journal), media = overviewMedia(project, journal), built = builds(project, journal, new Set(ids));
      return { key: project.key, tasks: ids.map((id) => {
        const { run = null, workflow = null, start = null } = built.get(id) ?? {};
        return {
          id, run, workflow, started: start === null ? null : new Date(start).toISOString(),
          media: [...new Set((runs.get(id) ?? []).flatMap((one) => [...media.run(one) ?? []]))],
          // The report names how a task ended for the last 24 hours only.
          outcome: project.done?.find((d) => d.id === id)?.outcome ?? null,
        };
      }) };
    }) : [] };
  };
}
