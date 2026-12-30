// Every finished task of each project, as Fun mode shows them (DH-2890): GET /hb-ui/fun/done.json. Which tasks are
// finished comes from the kept list of all tasks, when from the name of a task's last `owner-decision` record; no record
// is opened, and nothing is read again before the project moves to a newer revision of its backlog or of a branch its
// tasks land on (DH-3116). `since`, the mark of an earlier answer of this start, asks only for what changed after it; a
// task opened again is then answered as `gone`.
import { repeatsBacklog } from './ui-components.mjs';
import { within } from './ui-fun-data.mjs';
import { recordNames } from './ui-fun-watch.mjs';
import { allArgs } from './ui-tasks.mjs';

// How long a look waits for a list that is still being read; the page asks again soon.
const WAIT_MS = 2000;

export function doneReader(state) {
  const kept = new Map();
  let step = 0;

  async function look(project) {
    if (!kept.has(project)) kept.set(project, { ledger: null, branches: null, times: new Map(), tasks: new Map(), problem: null });
    const own = kept.get(project), { ledger, branches } = project, known = () => own.ledger === ledger && own.branches === branches;
    if (project.error) own.problem = 'unreadable';
    if (project.error || known()) return own;
    try {
      const list = await within(state.read(project, allArgs(project)), WAIT_MS);
      // Another look may have taken this revision meanwhile, or the project moved on.
      if (known() || project.ledger !== ledger || project.branches !== branches) return own;
      if (!list) { own.problem = 'reading'; return own; }
      for (const { task, step: kind, at } of recordNames(project.dir, own.ledger, ledger)) {
        if (kind === 'owner-decision' && Number.isFinite(Date.parse(at)) && !(own.times.get(task) >= at)) own.times.set(task, at);
      }
      step += 1;
      const done = new Set();
      for (const { id, title = null, stage } of list.tasks ?? []) {
        if (stage !== 'DONE') continue;
        done.add(id);
        const was = own.tasks.get(id), at = own.times.get(id) ?? null;
        if (!was || was.task.gone || was.task.title !== title || was.task.at !== at) own.tasks.set(id, { step, task: { id, title, at } });
      }
      for (const [id, { task }] of own.tasks) if (!task.gone && !done.has(id)) own.tasks.set(id, { step, task: { id, gone: true } });
      Object.assign(own, { ledger, branches });
      own.problem = null;
    } catch { own.problem = 'unreadable'; }
    return own;
  }

  return async (asked, query) => {
    // A second checkout of a backlog has the same finished tasks, so they are told once.
    const projects = asked.length > 1 ? asked.filter((p) => !repeatsBacklog(p, state.projects)) : asked;
    const [boot, mark] = String(query.get('since') ?? '').split(':'), since = boot === state.boot ? Number(mark) || 0 : 0;
    const all = await Promise.all(projects.map(look));
    return {
      at: state.now().toISOString(), since: `${state.boot}:${step}`, whole: !since,
      // `problem` says why a project has no list yet: it is still being read, or it cannot be read.
      projects: projects.map(({ key, name }, i) => ({
        key, name, problem: all[i].ledger ? null : all[i].problem ?? 'reading',
        tasks: [...all[i].tasks.values()].filter((x) => x.step > since && (since || !x.task.gone)).map((x) => x.task),
      })),
    };
  };
}
