// The drawing of the finished work in Fun mode (DH-2890): the search, the strip of days, the tasks of the chosen day and
// those without a recorded time, as HTML. done-page.mjs lays it over what stands in the page, so the focus, the typed
// words and the place in the strip stay.
import { dayAfter, dayOf, find, finishedDays } from './days.mjs';
import { escape, folded, minutes, page, pictures, taskPage } from './draw.mjs';

const SHOWN = 12;
const written = (options) => { const form = new Intl.DateTimeFormat('en-GB', options); return (at) => form.format(new Date(at)); };
// A day is a date without a place, so it is written as it stands; a time is written as it is where the person looks.
const longDay = written({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const plainDay = written({ day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const longMonth = written({ month: 'long', year: 'numeric', timeZone: 'UTC' });
const month = written({ month: 'short', year: 'numeric', timeZone: 'UTC' });
const clock = written({ hour: '2-digit', minute: '2-digit' });
const dayAndClock = written({ day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const dateAndClock = written({ day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const number = (n) => n.toLocaleString('en');
const tasks = (n) => `${number(n)} ${n === 1 ? 'task' : 'tasks'}`;

// What is on record of how a finished task was built: its answer of day.json (src/ui-fun-day.mjs).
function built(t, about) {
  if (!about) return '';
  const { run, workflow, started, outcome, media } = about, took = Math.floor((Date.parse(t.at) - Date.parse(started)) / 60000);
  const words = [started && `started ${(dayOf(started) === dayOf(t.at) ? clock : dateAndClock)(started)}${took >= 0 ? `, took ${minutes(took)}` : ''}`, outcome && escape(outcome), run && `<a href="${escape(page(t.project, `workflows/run/${encodeURIComponent(run)}`))}">${escape(workflow.replace(/^hornbook-/, ''))} run</a>`].filter(Boolean).join(' · ') + pictures(media);
  return words && `<p class="fun-quiet fun-built">${words}</p>`;
}
function rows(items, several, says, about = new Map()) {
  if (!items.length) return '';
  return `<ul class="fun-dids">${items.map((t) => `<li data-key="did:${escape(`${t.project}:${t.id}`)}"><a class="fun-did"${'station' in t ? ' data-open' : ''} href="${escape(taskPage(t.project, t.id))}"><b>${escape(t.id)}</b> <span>${escape(t.title ?? 'Its title is not on record')}</span> <span class="fun-quiet">${escape([several && t.name, says(t)].filter(Boolean).join(' · '))}</span></a>${built(t, about.get(`${t.project}:${t.id}`))}</li>`).join('')}</ul>`;
}
const list = (key, items, several, says, about) => folded(key, items, SHOWN, (some) => rows(some, several, says, about));
const when = (t) => ('station' in t ? `open${t.station ? `, at ${t.station}` : ''}` : t.at ? `finished ${dayAndClock(t.at)}` : 'finished, no recorded time');

function search(all, text, several) {
  const wish = text.trim(), found = find(all, text);
  const says = !wish ? '' : found.length ? `${tasks(found.length)} found` : `No task has “${escape(wish)}” in its number or title.`;
  return `<label class="fun-seek" data-key="seek"><span>Find a task</span><input type="search" id="fun-find" placeholder="Number or title word" maxlength="200" autocomplete="off" spellcheck="false"></label>`
    + `<div class="fun-found" data-key="found"><p class="fun-quiet" role="status">${says}</p>${found.length ? list('found', found, several, when) : ''}</div>`;
}

function strip(days, day, opened) {
  const most = Math.max(...days.map((d) => d.tasks.length)), months = Map.groupBy(days, (d) => d.day.slice(0, 7));
  const reached = day ?? days.at(-1).day;
  const one = (d) => {
    const n = d.tasks.length, open = opened && d.day === day;
    return `<button type="button" class="fun-day${n ? '' : ' none'}" data-key="day:${d.day}" data-day="${d.day}" tabindex="${d.day === reached ? 0 : -1}" aria-expanded="${open}" aria-label="${longDay(d.day)}: ${tasks(n)} finished"><span class="fun-day-bar"><span class="fun-day-count">${number(n)}</span><i style="height:${((n / most) * 100).toFixed(1)}%"></i></span><span class="fun-day-date">${Number(d.day.slice(8))}</span></button>`;
  };
  return `<div class="fun-days" data-key="days" role="toolbar" aria-label="The days since the first finished task">${[...months].map(([key, own]) => (
    `<div class="fun-month" data-key="month:${key}" role="group" aria-label="${longMonth(own[0].day)}"><span class="fun-month-name" aria-hidden="true">${month(own[0].day)}</span><div class="fun-month-days">${own.map(one).join('')}</div></div>`)).join('')}</div>`;
}

function chosen({ day, tasks: own }, days, several, about) {
  const step = (n, name, sign) => `<button type="button" data-step="${n}" aria-label="${name}"${days.some((d) => d.day === dayAfter(day, n)) ? '' : ' disabled'}>${sign}</button>`;
  return `<div class="fun-opened" data-key="opened"><div class="fun-opened-top"><div class="fun-opened-day">${step(-1, 'The day before', '‹')}<h3>${longDay(day)}</h3>${step(1, 'The day after', '›')}</div><span class="fun-quiet">${own.length ? `${tasks(own.length)} finished` : 'Nothing was finished on this day.'}</span><button type="button" data-close>Close</button></div>`
    + `${list(`day:${day}`, own, several, (t) => clock(t.at), about)}</div>`;
}

const PROBLEM = { reading: 'are still being read', unreadable: 'cannot be read' };
// `kept` is what take() of days.mjs keeps, `open` the open tasks, `day` the day last reached and whether it is `opened`,
// `text` what stands in the search and `about` what is known of the tasks of an opened day, by project and number.
export function drawDone({ kept, open, several, day, opened, text, about }) {
  const all = [...kept.tasks.values()], { days, without } = finishedDays(all, kept.at);
  const latest = [...days].reverse().flatMap((d) => d.tasks), one = opened && days.find((d) => d.day === day);
  const lead = all.length ? `${tasks(all.length)} finished${days.length ? ` since ${plainDay(days[0].day)}. Choose a day to see its tasks.` : '.'}` : kept.problems.length ? '' : 'No task is finished yet.';
  return `${lead && `<p class="fun-done-lead" data-key="lead">${lead}</p>`}`
    + kept.problems.map((p) => `<p class="fun-quiet" data-key="problem:${escape(p.key)}">The finished tasks of ${escape(p.name)} ${PROBLEM[p.problem]}.</p>`).join('')
    + search([...open.filter((t) => !kept.tasks.has(`${t.project}:${t.id}`)), ...latest, ...without], text, several)
    + (days.length ? strip(days, day, opened) : '') + (one ? chosen(one, days, several, about) : '')
    + (without.length ? `<details class="fun-more" data-key="without"><summary>${tasks(without.length)} ${without.length === 1 ? 'has' : 'have'} no recorded time of finishing</summary>${rows(without, several, () => '')}</details>` : '');
}
