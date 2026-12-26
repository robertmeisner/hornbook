// DH-2879: what comes next for an open task and who does it, as one sentence. The task's page shows it whole (`line`),
// its cards on the Board, the List and Links at most SHORT_MAX characters of it (`short`). A field a project's older
// release does not give leaves its words out.
import { needsText } from './ui-backlog.mjs';
import { ago, dateText } from './ui-components.mjs';

export const SHORT_MAX = 100;

// At most `max` characters; a longer text is cut and ends in an ellipsis.
export const cut = (text, max = SHORT_MAX) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

const words = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const ENDED = new Set(['DONE', 'CLOSED']);
// A dependency in one of these stages is not waited for; one that was closed needs the coordinator, who starts the task.
const SETTLED = new Set(['ACCEPTANCE', ...ENDED]);

// DH-1841: a waiting item as a sentence, without its text when that is the task's title, which stands beside it.
export function waitText(item, title) {
  const what = String(item.result ?? '').split(' — write the decision')[0];
  return title && what === title ? needsText({ ...item, result: '' }).replace(/: $/, '') : needsText(item);
}

// The row nextStep reads, from a task's own `show` read.
export function showRow(show) {
  const d = show.derived ?? {};
  return { ...d, id: show.id, title: show.meta?.title, dependencies: show.meta?.dependencies ?? [], children: d.children ?? [], claimant: d.claim?.actor?.id ?? null,
    coordinator: d.roles?.coordinator?.holder ?? null, po: d.roles?.po?.holder ?? null };
}

const both = (line) => ({ line, short: cut(line) });

function pausedStep({ paused, po }, now) {
  const reason = oneLine(paused?.reason);
  const why = reason && `: ${reason}`;
  const known = Number.isFinite(Date.parse(paused?.at));
  const long = known ? ago(paused.at, now).replace(/<[^>]+>/g, '') : '';
  const until = /^human:/.test(po ?? '') ? `, until ${po} resumes it` : '';
  return { line: `paused${known ? ` since ${dateText(paused.at)} UTC (${long})` : ''}${until}${why}`, short: cut(`paused${known ? ` ${long}` : ''}${why}`) };
}

function childrenStep(children, stages) {
  const stageOf = (c) => c.stage ?? stages.get(c.id ?? c);
  // The Board's and the List's rows hold every task but the closed ones, so a child missing beside a known one is closed.
  const open = children.filter((c) => stageOf(c) && !ENDED.has(stageOf(c))).length;
  return open ? `waits for ${open} of its ${children.length} children` : 'waits for its children';
}

const STEPS = {
  IDEA: refineStep,
  REFINING: refineStep,
  READY: ({ startHold: hold, dependencies, coordinator }, stages) => {
    if (hold) return `start held${hold.by ? ` by ${hold.by}` : ''}${hold.until ? ` until ${hold.until} is done` : ''}${hold.reason ? `: ${oneLine(hold.reason)}` : ''}`;
    const open = (dependencies ?? []).filter((id) => stages.has(id) && !SETTLED.has(stages.get(id)));
    if (open.length) return `waits for ${words(open)} to land`;
    return coordinator ? `waits on ${coordinator} to start it` : 'waits to be started';
  },
  IMPLEMENTING: ({ claimant }) => `being built${claimant ? ` by ${claimant}` : ''}`,
  REVIEW: ({ claimant }) => (claimant ? `waits on ${claimant} for its review` : 'waits for its review'),
  VERIFY: ({ coordinator }) => (coordinator ? `waits on ${coordinator} to land it` : 'waits to be landed'),
  ACCEPTANCE: () => 'waits for acceptance by the owner',
};

function refineStep({ groomHold: hold, declined, regrill, coordinator }) {
  if (hold) return `refinement held${hold.by ? ` by ${hold.by}` : ''}${hold.reason ? `: ${oneLine(hold.reason)}` : ''}`;
  const what = declined || regrill ? 'a new refinement' : 'its refinement';
  return coordinator ? `waits on ${coordinator} for ${what}` : `waits for ${what}`;
}

// row: a row of `hb task list`, or showRow; waiting: waitingItems of the project; stages: the
// stage of each task the page knows, by id; now: ms. Returns { line, short }, or null when nothing comes next.
export function nextStep(row, { waiting = [], stages = new Map(), now = Date.now() } = {}) {
  if (ENDED.has(row.stage)) return null;
  if (String(row.condition ?? '').toUpperCase() === 'PAUSED') return pausedStep(row, now);
  const items = waiting.filter((n) => n.id === row.id).map((n) => oneLine(waitText(n, row.title)));
  if (items.length) return { line: items.join('; '), short: cut(items[0]) };
  if (row.children?.length) return both(childrenStep(row.children, stages));
  return Object.hasOwn(STEPS, row.stage ?? '') ? both(STEPS[row.stage](row, stages)) : null;
}

// Every item of a project's report that says what a task waits for: a person, an agent or a time (DH-2984).
export const waitingItems = (project) => [...(project.needsYou ?? []), ...(project.agentQueue ?? []), ...(project.waiting ?? [])];

// nextStep for every card of a page: its waiting items and the stages of its rows are gathered once.
export function nextSteps(project, rows, now) {
  const waiting = waitingItems(project);
  const stages = new Map(rows.map((t) => [t.id, t.stage]));
  return (row) => nextStep(row, { waiting, stages, now });
}
