// The flow of tasks and the time strip of Fun mode (DH-2889) as HTML, beside the parts of draw.mjs. A station is a tank
// that fills with the tasks standing there; a way between two stations is a bed as wide as what went it in the last day,
// with dots that run closer and faster the more went it in the last hour. The page is given `view`: the history, the
// time shown (null is now), the way whose tasks are listed and whether the replay plays.
import { STATIONS, allRemote, homes, landingNow, stations, unreadOf, working, worthTelling } from './now.mjs';
import { escape, folded, landingPage, minutes, page, part, rest, several, taskPage, thing, unbroken } from './draw.mjs';
import { DAY, HOUR, PLACES, amount, ways } from './past.mjs';

const SHOWN = 8;
const tasksIn = (n) => (n ? `${n} ${n === 1 ? 'task' : 'tasks'}` : 'No task');
export const clockOf = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const agoOf = (t, now) => `${minutes(Math.max(0, Math.round((now - t) / 60000)))} ago`;
export const nowOf = ({ history }) => Date.parse(history.at);

// What it means that a task went a way, where the names of the two stations do not say it.
const MEANS = {
  'Idea:Refinement': 'Somebody began to work out their goal, limits and checks.', 'Refinement:Ready': 'They were approved.', 'Ready:Build and review': 'An agent began to build them.', 'Build and review:Waiting to land': 'Their build passed.',
  'Waiting to land:Landing': 'A landing took them in.', 'Landing:To accept': 'They are in the project.', 'To accept:Done': 'Their result was accepted.', 'Idea:Ready': 'Small repairs that needed no refinement.',
  'Build and review:Ready': 'Their build ended without passing, so they wait for another one.', 'Build and review:Refinement': 'They were given back or their scope was changed, so they wait for a new approval.', 'Landing:Waiting to land': 'Their landing was given up or left them out.',
};

// The ways that pass stations by run as bridges, those forward above the stations and those back below, each in the
// first row where it crosses no other.
function bridges(all) {
  const rows = [];
  const placed = all.map((way) => ({ way, a: Math.min(way.a, way.b), b: Math.max(way.a, way.b) })).sort((x, y) => (x.b - x.a) - (y.b - y.a));
  for (const x of placed) {
    let row = rows.findIndex((r) => r.every((o) => o.b <= x.a || x.b <= o.a));
    if (row < 0) row = rows.push([]) - 1;
    rows[row].push(x);
    x.way.row = row;
  }
  return rows.length;
}

// The count of a bridge stands between two stations, clear of the ends of other bridges. A way that is `dark` tells the
// moves that reached the record and says that the others are not known.
function wayLink(way, chosen) {
  const { key, from, to, a, b, hour, day, row, dark } = way, back = b < a, span = Math.abs(b - a), level = [1, 3, 6, 12, 24].filter((n) => hour.length >= n).length;
  const lately = dark ? `${day.length ? `${tasksIn(day.length)} on record in the last day. ` : ''}${dark}` : `${tasksIn(hour.length)} went it in the last hour and ${day.length || 'none'} in the last day.`;
  const spoken = dark ? lately : `${hour.length} in the last hour, ${day.length} in the last day`;
  const count = dark && !day.length ? '<b>–</b>' : `<b>${hour.length || (dark ? '–' : 0)}</b> · ${day.length}`;
  const about = `The way ${back ? 'back ' : ''}from ${from} to ${to}. ${lately} ${dark && !day.length ? '' : MEANS[key] ?? (back ? 'They were sent back.' : 'They passed the stations between.')} ${day.length ? 'Press to see which.' : ''}`.trim();
  return thing(`fun-way${back ? ' back' : ''}${row === undefined ? '' : ' bridge'}${day.length ? '' : ' none'}${chosen ? ' chosen' : ''}`, `way:${key}`, '#part-way', about,
    `<span class="fun-to">${back ? 'back to' : 'to'} ${escape(to)}</span><span class="fun-bed"><i></i></span><span class="fun-count">${count}</span>`,
    ` data-way="${escape(key)}" data-level="${level}" aria-label="${escape(`${from} to ${to}: ${spoken}`)}" style="--a:${Math.min(a, b)};--b:${Math.max(a, b)};--row:${row ?? 0};--at:${Math.round((100 * (Math.floor((span - 1) / 2) + 0.5)) / span)}%;--wide:${Math.min(14, 4 + Math.round(Math.sqrt(day.length) * 0.7))}px"${chosen ? ' aria-current="true"' : ''}`);
}

function went(state, way) {
  const items = [...way.day].reverse(), now = Date.parse(state.at);
  const ul = (rows) => `<ul class="fun-events">${rows.map((m) => `<li data-key="${escape(`went:${m.project}:${m.task}:${m.at}`)}">${thing('fun-event', `went:${m.project}:${m.task}:${m.at}`, taskPage(m.project, m.task), `It went from ${way.from} to ${way.to} at ${clockOf(m.at)}. Its page shows it with everything before it.`,
    `<b>${unbroken(escape(m.task))}</b> ${escape(m.title ?? '')} <span class="fun-quiet">${agoOf(Date.parse(m.at), now)}</span>`)}</li>`).join('')}</ul>`;
  return `<div class="fun-went" data-key="went"><h3>${escape(way.from)} to ${escape(way.to)}</h3>${items.length ? folded('went', items, SHOWN, ul) : ''}${items.length && !way.dark ? '' : `<p class="fun-rest">${escape(way.dark || 'No task went this way in the last day.')}</p>`}</div>`;
}

// Why work piles up at a station and how fast the tasks of a project go, in the sentences src/ui-flow-words.mjs makes.
function pace({ tasks, facts }, pile) {
  if (!tasks || !facts?.flow) return '';
  const lines = facts.flow.length ? facts.flow : ['The pace of its tasks is not known yet.'];
  return `<div class="fun-pace" data-key="pace">${pile ? `<p><b>${STATIONS.find((s) => s.stages.includes(pile.stage)).name}:</b> ${escape(pile.note)}.</p>` : ''}${lines.map((line) => `<p>${escape(line)}</p>`).join('')}</div>`;
}

export function flow(state, view) {
  const home = homes(state.projects), runsOf = (h) => state.projects.filter((p, i) => home[i] === h).flatMap(working);
  const all = state.projects.map((project) => ({ project, at: stations(project), busy: new Set(runsOf(project).map((r) => r.task)) })), known = all.filter(({ at }) => at[0].tasks);
  const one = several(state) ? null : state.projects[0];
  // The landings of a project in remote mode are not known, so an empty way into or out of one is no zero (DH-3071).
  const unseen = allRemote(state) ? rest(state) : null;
  // DH-3105: the backlog tells most moves, so where one cannot be read only those on another record are known.
  const lost = unreadOf(state), blind = lost && `Not every move is known, as ${lost} cannot be read.`;
  const list = view.history ? ways(view.history, Date.parse(state.at)).map((w) => ({ ...w, a: PLACES.indexOf(w.from), b: PLACES.indexOf(w.to), dark: ([w.from, w.to].includes('Landing') && unseen) || blind })) : [];
  const far = list.filter((w) => Math.abs(w.a - w.b) > 1), above = bridges(far.filter((w) => w.b > w.a)), below = bridges(far.filter((w) => w.b < w.a));
  const pile = one?.facts?.pile, piles = (stages) => pile && stages.includes(pile.stage);
  const net = (place) => list.reduce((n, w) => n + (w.to === place ? w.hour.length : 0) - (w.from === place ? w.hour.length : 0), 0);
  const station = (name, i, { what, next, stages }, tasks, count, href) => {
    const more = name === 'Done' ? 0 : net(name), key = `station:${name}`;
    const token = ({ id, title, stage, priority, holder, wait, project, busy }) => `<li data-key="task:${escape(project.key)}:${escape(id)}">${thing(`fun-token${busy ? ' busy' : ''}`, `task:${project.key}:${id}`, taskPage(project.key, id),
      `${title ? `${title}. ` : ''}A task${several(state) ? ` of ${project.name}` : ''} at the station ${name}: ${what}.${priority ? ` Its priority is ${priority}.` : ''}${wait ? ` It ${wait.replace(/\.$/, '')}.` : holder ? ` ${holder} holds it.` : ''} Next, ${next}.`,
      escape(id), ` data-stage="${escape(stage ?? 'VERIFY')}"`)}</li>`;
    const ul = (items) => (items.length ? `<ul class="fun-tokens">${items.map(token).join('')}</ul>` : '');
    const about = `A station in the life of a task: ${what}.${next ? ` Next, ${next}.` : ''}${stages.length ? ` In commands: ${stages.join(', ')}.` : ''}${count === null ? ' How many tasks stand here is not known.' : ''}${name === 'Done' && blind ? ` ${blind}` : ''}${more > 0 ? ` ${more} more than an hour ago.` : ''}`;
    const stop = thing('fun-stop', key, href, about, `<b>${count ?? '–'}</b> <span class="fun-name">${name}</span>${piles(stages) ? '<span class="fun-piles">piles up here</span>' : ''}${more > 1 ? `<span class="fun-more-here">+${more}<span> in the last hour</span></span>` : ''}`, ` style="--fill:${Math.min(100, Math.round(16 * Math.sqrt(count ?? 0)))}%"`);
    return `<li class="fun-station${count ? '' : ' empty'}" data-key="${key}" data-stage="${stages[0] ?? 'VERIFY'}" style="--i:${i}">${stop}${list.filter((w) => w.from === name).map((w) => wayLink(w, w.key === view.way)).join('')}<div class="fun-here">${folded(name, tasks, SHOWN, ul)}</div></li>`;
  };
  // A station's number leads to exactly its tasks: the board at that stage, or the part Projects of all projects.
  const board = ({ stages }) => (one ? page(one.key, `tasks?layout=board#stage-${stages[0] ?? 'VERIFY'}`) : '#part-projects');
  const rows = STATIONS.map((s, i) => {
    const told = known.filter(({ at }) => at[i].tasks), tasks = told.flatMap(({ project, at, busy }) => at[i].tasks.map((task) => ({ ...task, project, busy: busy.has(task.id) }))).sort((a, b) => b.busy - a.busy);
    const landing = s.name === 'Landing' && state.projects.find(landingNow);
    return station(s.name, i, s, tasks, told.length ? tasks.length : null, landing ? landingPage(landing.key, landing.landing.id) : board(s));
  });
  const finished = list.filter((w) => w.to === 'Done').reduce((n, w) => n + w.day.length, 0), done = view.history && (finished || !blind) ? finished : null;
  rows.push(station('Done', STATIONS.length, { what: 'its result was accepted in the last day', next: '', stages: ['DONE'] }, [], done, board({ stages: ['DONE'] })));
  const chosen = list.find((w) => w.key === view.way);
  return part('way', 'From idea to done', `<p class="fun-quiet fun-key">${view.history ? 'On each arrow: tasks in the <b>last hour</b> · in the last day' : 'What moved between the stations is still being read.'}</p>
<ol class="fun-stations" style="--above:${above};--below:${below};--rows:${'30px '.repeat(above)}92px ${'30px '.repeat(below)}auto">${rows.join('')}</ol>${one ? pace(one, pile) : ''}${chosen ? went(state, chosen) : ''}`);
}

// What the strip of the last day shows, worked out again when the history changes or ten minutes have passed.
const kept = new WeakMap();
function lastDay(history, now) {
  const slot = Math.floor(now / 600000), had = kept.get(history.projects);
  if (had?.slot === slot) return had;
  const bars = Array.from({ length: 48 }, (_, i) => amount(history, now - DAY + ((i + 1) * HOUR) / 2)), seen = new Set();
  const marks = history.projects.flatMap((p) => p.events.filter(worthTelling).flatMap((e) => {
    if (e.kind === 'version') return [{ kind: 'version', at: e.at }];
    if (e.kind === 'landing-ended') return [{ kind: e.outcome === 'given up' ? 'failure' : 'landing', at: e.at }];
    if (e.kind !== 'run-ended' || seen.has(e.id)) return [];
    seen.add(e.id);
    return ['passed', 'cancelled'].includes(e.verdict) ? [] : [{ kind: 'failure', at: e.at }];
  })).filter((m) => Date.parse(m.at) > now - DAY);
  const value = { slot, bars, marks };
  kept.set(history.projects, value);
  return value;
}

const SIGNS = [['landing', 'landing'], ['version', 'new version'], ['failure', 'failure'], ['bar', 'how much goes on']];
// DH-2966: the strip is drawn from the end of the running minute, so it stands still within one and what has just happened
// is on it. The handle counts from the time itself. fun.css puts each mark on a whole pixel.
export function strip(view) {
  if (!view.history) return '';
  const now = nowOf(view), end = Math.ceil(now / 60000) * 60000, { bars, marks } = lastDay(view.history, end), most = Math.max(10, ...bars), past = view.at !== null && view.at !== undefined;
  const value = past ? Math.round((view.at - now) / 60000) : 0, said = past ? `${clockOf(view.at)}, ${agoOf(view.at, now)}` : 'Now';
  const left = (t) => `${(100 * (1 - (end - t) / DAY)).toFixed(2)}%`;
  return `<section class="fun-time" data-key="part:time" aria-label="The last day">
<div class="fun-do" data-key="do"><button type="button" class="fun-play" data-key="do:play" data-do="play">${view.playing ? 'Pause' : past ? 'Play on' : 'Play the last day'}</button>${past ? '<button type="button" class="fun-play" data-key="do:now" data-do="now">Back to now</button>' : ''}</div>
<div class="fun-strip" data-key="strip"><span class="fun-bars" aria-hidden="true">${bars.map((n) => `<i style="height:${Math.round((n / most) * 100)}%"></i>`).join('')}</span>
<span class="fun-marks" aria-hidden="true">${marks.map((m) => `<i class="${m.kind}" style="--at:${left(Date.parse(m.at))}"></i>`).join('')}</span>
<input type="range" id="fun-handle" data-key="handle" aria-label="The time shown" min="-1440" max="0" step="1" value="${value}" aria-valuetext="${escape(said)}"></div>
<p class="fun-signs" data-key="signs"><span class="fun-end">a day ago</span><span class="fun-legend">${SIGNS.map(([kind, name]) => `<span><i class="${kind}" aria-hidden="true"></i>${name}</span>`).join('')}</span><span class="fun-end">now</span></p></section>`;
}
