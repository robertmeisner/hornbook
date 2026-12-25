// The finished work of Fun mode in the browser (DH-2890): it asks for everything once and then only for what is new,
// opens the day a person chooses with the mouse, by touch or with the arrow keys, and searches while they type.
import { askFor, asker, projectOf } from './ask.mjs';
import { dayAfter, find, finishedDays, openTasks, take } from './days.mjs';
import { drawDone } from './done.mjs';
import { once } from './now.mjs';

// The backlog is read again about once a minute, so a finished task is at most this much later here.
const EVERY_MS = 15000, SOON_MS = 1000;

// `state` gives the page's state of now and `morph` lays a drawing over what stands there (page.mjs). `told` hears what is
// kept, found and open, so a 3D world shows the same.
export function finishedWork({ box, state, morph, told = () => {} }) {
  let kept = null, day = null, opened = false, text = '', drawn = '';
  // What day.json says of the tasks of the days that were opened, and when each task asked about was finished.
  const about = new Map(), asked = new Map();
  const strip = () => box.querySelector('.fun-days');
  const button = () => day && box.querySelector(`[data-day="${day}"]`);

  // Asks for the tasks of an opened day that are not known yet; what failed is asked for again with the next look. All count
  // as asked until the last answer, as each answer draws the day and so comes here again (DH-2965).
  async function details(tasks) {
    const fresh = tasks.filter((t) => asked.get(`${t.project}:${t.id}`) !== t.at), failed = [];
    for (const t of fresh) asked.set(`${t.project}:${t.id}`, t.at);
    for (const [project, own] of Map.groupBy(fresh, (t) => t.project)) {
      try {
        const answer = await fetch(askFor('day.json', project, { tasks: own.map((t) => t.id).join() }), { signal: AbortSignal.timeout(20000) });
        if (!answer.ok) throw new Error('no answer');
        for (const d of (await answer.json()).projects[0]?.tasks ?? []) about.set(`${project}:${d.id}`, d);
        show();
      } catch { failed.push(...own); }
    }
    for (const t of failed) asked.delete(`${t.project}:${t.id}`);
  }

  function show() {
    if (!kept) return;
    const all = [...kept.tasks.values()], own = opened && finishedDays(all, kept.at).days.find((d) => d.day === day);
    told({ tasks: kept.tasks, problems: kept.problems, found: text.trim() ? find(all, text) : null, day: own || null });
    if (own) details(own.tasks);
    const now = once(state()), html = drawDone({ kept, open: openTasks(now), several: now.projects.length > 1, day, opened, text, about });
    if (html === drawn) return;
    const was = strip(), end = !was || was.scrollLeft + was.clientWidth >= was.scrollWidth - 2;
    const next = box.cloneNode(false);
    next.innerHTML = drawn = html;
    morph(box, next);
    if (end && strip()) strip().scrollLeft = strip().scrollWidth;
  }
  // Goes to a day and opens it, with the focus on it unless the person works the buttons beside its name.
  function go(to, { focus = true, open = true } = {}) {
    if (!box.querySelector(`[data-day="${to}"]`)) return;
    day = to;
    opened = open;
    show();
    if (focus) button().focus({ preventScroll: true });
    button().scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  box.addEventListener('click', (e) => {
    const to = e.target.closest('button');
    if (!to) return;
    if (to.dataset.day) go(to.dataset.day, { open: !(opened && day === to.dataset.day) });
    else if (to.dataset.step) go(dayAfter(day, Number(to.dataset.step)), { focus: false });
    else if ('close' in to.dataset) go(day, { open: false });
  });
  box.addEventListener('keydown', (e) => {
    const from = e.target.closest('.fun-day')?.dataset.day;
    if (e.key === 'Escape' && opened && e.target.closest('.fun-day,.fun-opened')) { e.preventDefault(); go(day, { open: false }); }
    if (!from || e.altKey || e.ctrlKey || e.metaKey) return;
    const days = box.querySelectorAll('[data-day]');
    const to = { ArrowLeft: dayAfter(from, -1), ArrowRight: dayAfter(from), Home: days[0].dataset.day, End: days[days.length - 1].dataset.day }[e.key];
    if (!to) return;
    e.preventDefault();
    go(to);
  });
  box.addEventListener('input', (e) => { text = e.target.value; show(); });

  async function ask() {
    const answer = await fetch(askFor('done.json', projectOf(location.pathname), kept && { since: kept.since }), { signal: AbortSignal.timeout(20000) });
    if (!answer.ok) throw new Error('no answer');
    kept = take(kept, await answer.json());
    show();
  }
  const soon = () => !kept || kept.problems.some((p) => p.problem === 'reading');
  const asking = asker({ ask, hidden: () => document.hidden, wait: (fn) => setTimeout(fn, soon() ? SOON_MS : EVERY_MS) });
  document.addEventListener('visibilitychange', () => asking.seen());
  asking.start();
}
