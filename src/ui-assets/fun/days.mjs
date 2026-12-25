// The model of the finished work in Fun mode (DH-2890): the answers of done.json (src/ui-fun-done.mjs) kept as one list,
// the days since the first with what was finished on each, and the search. Pure and without a page, as now.mjs is.
import { stations } from './now.mjs';

const DAY_MS = 86400000;
const keyOf = (project, id) => `${project}:${id}`;

// What the page keeps after one more answer: everything, or what it had with only what is new laid over it.
export function take(kept, answer) {
  const tasks = new Map(answer.whole ? [] : kept?.tasks);
  for (const { key, name, tasks: added } of answer.projects) for (const { gone, ...task } of added) {
    if (gone) tasks.delete(keyOf(key, task.id)); else tasks.set(keyOf(key, task.id), { ...task, project: key, name });
  }
  return { at: answer.at, since: answer.since, tasks, problems: answer.projects.filter((p) => p.problem) };
}

const two = (n) => String(n).padStart(2, '0');
// The day a time falls on for the person who looks, as YYYY-MM-DD.
export const dayOf = (at) => { const d = new Date(at); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };
export const dayAfter = (day, n = 1) => new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

// `days` is every day from the first task to today, { day, tasks }, the latest task of a day first; a task without a
// recorded time is on none of them but in `without`.
export function finishedDays(tasks, now) {
  const on = new Map(), without = [];
  for (const task of tasks) {
    if (!task.at) { without.push(task); continue; }
    const day = dayOf(task.at);
    if (!on.has(day)) on.set(day, []);
    on.get(day).push(task);
  }
  const known = [...on.keys()].sort(), days = [];
  const last = known.length && [known.at(-1), dayOf(now)].sort().at(-1);
  for (let day = known[0]; last && day <= last; day = dayAfter(day)) days.push({ day, tasks: (on.get(day) ?? []).sort((a, b) => (a.at < b.at ? 1 : -1)) });
  return { days, without };
}

// The open tasks of the state of now, each with the station at which the page shows it.
export const openTasks = ({ projects }) => projects.flatMap((project) => {
  const at = new Map(stations(project).flatMap((s) => (s.tasks ?? []).map((t) => [t.id, s.name])));
  return (project.tasks ?? []).map(({ id, title }) => ({ project: project.key, name: project.name, id, title, station: at.get(id) ?? null }));
});

// The tasks a person looks for: a whole number (`DH-1`) is that task, a bare one (`1`) puts it before the others, and
// otherwise every word stands in the number or the title. In any case, in the order given.
export function find(tasks, text) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean), wish = words.join(' ');
  if (!wish) return [];
  const id = (t) => t.id.toLowerCase(), whole = tasks.filter((t) => id(t) === wish);
  if (whole.length) return whole;
  const bare = tasks.filter((t) => id(t).endsWith(`-${wish}`));
  return [...bare, ...tasks.filter((t) => !bare.includes(t) && words.every((w) => `${id(t)} ${(t.title ?? '').toLowerCase()}`.includes(w)))];
}
