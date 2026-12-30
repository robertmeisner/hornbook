// Fun mode in the browser (DH-2888): it asks for the state of now while somebody can see the page, draws it over what
// stands there without losing the focus, an open fold or the place, shows each moment where it happens and explains what
// a person points at. The history of the last days comes in a question of its own, now and then (DH-2889): with it the
// flow is drawn, and the handle or the replay shows an earlier time. It only reads: every link opens a page of the panel.
import { askFor, asker, projectOf } from './ask.mjs';
import { finishedWork } from './done-page.mjs';
import { draw, escape } from './draw.mjs';
import { moments, once } from './now.mjs';
import { placeOf } from './old-places.mjs';
import { joined, merged, moves, stateAt } from './past.mjs';
import { bubbleAt, noticeAt } from './place.mjs';
import { keyed, player } from './replay.mjs';

const byId = (id) => document.getElementById(id);
const stage = byId('fun-stage'), bubble = byId('fun-about'), sky = byId('fun-moments'), said = byId('fun-said'), lost = byId('fun-lost');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const at = (key) => stage.querySelector(`a[data-key="${CSS.escape(key)}"]`);
let state = JSON.parse(byId('fun-first').textContent), drawn = draw(state), ahead = Date.parse(state.at) - Date.now();
// The 3D world behind this page (world-mode.mjs), or null; it is told of every project, so `all` is the last whole answer.
let over = null, all = state, done = null;
const project = projectOf(location.pathname);
const view = { history: null, at: null, way: null, playing: false }, now = () => Date.now() + ahead;

// Makes `old` read as `next` and keeps every element that stays, so the focus and an open fold stay with it.
function morph(old, next) {
  for (const { name } of [...old.attributes]) if (name !== 'open' && !next.hasAttribute(name)) old.removeAttribute(name);
  for (const { name, value } of [...next.attributes]) if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  const wanted = [...next.childNodes], keys = new Set(wanted.map((n) => n.dataset?.key).filter(Boolean));
  const kept = new Map([...old.children].filter((n) => n.dataset.key).map((n) => [n.dataset.key, n]));
  let here = old.firstChild;
  const step = () => { while (here?.dataset?.key && !keys.has(here.dataset.key)) { const gone = here; here = here.nextSibling; gone.remove(); } };
  for (const node of wanted) {
    step();
    const key = node.dataset?.key, same = key ? kept.get(key) : here && !here.dataset?.key && here.nodeName === node.nodeName ? here : null;
    if (!same) { old.insertBefore(node, here); continue; }
    if (same === here) here = here.nextSibling; else old.insertBefore(same, here);
    if (same.nodeType === Node.ELEMENT_NODE) { if (!('own' in same.dataset)) morph(same, node); } else if (same.nodeValue !== node.nodeValue) same.nodeValue = node.nodeValue;
  }
  while (here) { const gone = here; here = here.nextSibling; gone.remove(); }
}

function redraw(html) {
  if (html === drawn) return;
  drawn = html;
  const held = stage.contains(document.activeElement) ? document.activeElement : null, key = held?.dataset.key, near = held?.closest('.fun-part')?.querySelector('h2') ?? held?.closest('.fun-time')?.querySelector('input');
  const next = document.createElement('div');
  for (const { name, value } of stage.attributes) next.setAttribute(name, value);
  next.innerHTML = html;
  morph(stage, next);
  if (held && document.activeElement !== held) ((key && at(key)) || (held.isConnected && held) || (near?.isConnected && near) || byId('fun-now-said')).focus({ preventScroll: true });
}

function render() {
  view.playing = replay.playing;
  stage.classList.toggle('playing', view.playing);
  const shown = view.at === null ? state : stateAt(state, view.history, view.at);
  over?.tell({ now: all, state: shown, view });
  stage.classList.toggle('folded', Boolean(over?.folded));
  redraw(over?.shown ? over.draw(shown, view) : draw(shown, view));
  // A handle somebody has moved keeps its own value, whatever its attribute says.
  const handle = byId('fun-handle');
  if (handle) handle.value = handle.getAttribute('value');
}
// The ways tasks went between two times light up.
function light(projects, from, to) {
  if (calm.matches || document.hidden) return;
  for (const key of new Set(projects.flatMap((p) => moves(p, from, to).map((m) => `way:${m.from}:${m.to}`)))) at(key)?.animate([{ filter: 'brightness(1.8)' }, { filter: 'none' }], { duration: 900, easing: 'ease-out' });
}
// Shows the time `to`, null for now.
function goTo(to) {
  const was = view.at;
  view.at = to;
  render();
  if (to !== null && was !== null && to > was) light(joined(view.history, state.projects).projects, was, to);
}
const replay = player({ now, show: goTo, calm: () => calm.matches });

// A moment is a short word at the place where it happens. A thing that is gone tells it where it last stood.
const LASTS_MS = 5000, boxes = [];
// The sky is what is free between the menu, the top bar and the strip of the last day, so no notice reaches over them,
// not even while it rises. A notice stands in the sky, the bubble in the window.
const foot = () => sky.getBoundingClientRect().bottom;
function put(spot, { left, top }) { spot.style.left = `${left}px`; spot.style.top = `${top}px`; }
function settle(box) {
  const { offsetWidth: w, offsetHeight: h } = box.pill, { x, y, width, height } = sky.getBoundingClientRect(), { rect } = box;
  Object.assign(box, { w, h }, noticeAt({ rect: new DOMRect(rect.x - x, rect.y - y, rect.width, rect.height), w, h, width, foot: height, taken: boxes.filter((b) => b !== box) }));
  put(box.pill, box);
}
function show(moment, was) {
  const place = at(moment.key), rect = place?.getBoundingClientRect() ?? was;
  if (!rect || (!rect.width && !rect.height)) return;
  const pill = document.createElement('span'), box = { pill, rect };
  pill.className = `fun-moment ${moment.kind}`;
  pill.textContent = moment.text;
  sky.append(pill);
  fit();
  settle(box);
  boxes.push(box);
  setTimeout(() => { pill.remove(); boxes.splice(boxes.indexOf(box), 1); }, LASTS_MS);
  if (place && !calm.matches) place.animate([{ boxShadow: '0 0 0 0 var(--accent)', transform: 'scale(1.03)' }, { boxShadow: '0 0 0 14px transparent', transform: 'none' }], { duration: 1200, easing: 'ease-out' });
}

function take(next) {
  const news = view.at === null ? moments(once(state), once(next)) : [], was = new Map(news.map(({ key }) => [key, at(key)?.getBoundingClientRect()]));
  state = next;
  ahead = Date.parse(state.at) - Date.now();
  if (view.at === null) render();
  if (pointed) { const still = at(pointed.dataset.key); if (still) explain(still, bubble.classList.contains('touched')); else hide(); }
  for (const moment of news) show(moment, was.get(moment.key));
  if (news.length) said.textContent = news.map((m) => m.text).join('. ');
}

// What a thing is and what comes next, beside the thing a person points at, has reached with Tab or has touched. The
// first touch explains and the second one, or its Open link, opens the page.
let pointed = null;
function explain(thing, touched = false) {
  pointed = thing;
  bubble.classList.toggle('touched', touched);
  const { way } = thing.dataset, open = way === undefined ? '>Open its page' : ` data-way="${escape(way)}">Show the tasks`;
  const html = `<span>${escape(thing.getAttribute('aria-description'))}</span>${touched ? `<a href="${escape(thing.getAttribute('href'))}"${open}</a>` : ''}`;
  if (bubble.dataset.shows !== html) { bubble.dataset.shows = html; bubble.innerHTML = html; }
  bubble.hidden = false;
  const rect = thing.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = bubble;
  put(bubble, bubbleAt({ rect, w, h, width: innerWidth, foot: foot() }));
}
function hide() { pointed = null; bubble.hidden = true; }
const again = () => { if (pointed?.isConnected) explain(pointed, bubble.classList.contains('touched')); };
// The strip has come or changed its height, or the window has: what stands too low now moves up.
function fit() {
  sky.style.top = `${document.querySelector('.topbar').getBoundingClientRect().height}px`;
  sky.style.bottom = `${stage.querySelector('.fun-time')?.getBoundingClientRect().height ?? 0}px`;
  for (const box of boxes) if (box.pill.offsetTop + box.pill.offsetHeight > sky.clientHeight) settle(box);
  again();
}
const heights = new ResizeObserver(fit);
addEventListener('resize', fit);
const thingAt = (target) => target.closest?.('#fun-stage a[aria-description]');
let touch = false;
addEventListener('pointerdown', (e) => { touch = e.pointerType === 'touch'; }, true);
addEventListener('keydown', (e) => { touch = false; if (e.key === 'Escape') hide(); }, true);
document.addEventListener('pointerover', (e) => { if (e.pointerType === 'touch') return; const thing = thingAt(e.target); if (thing) explain(thing); else if (pointed && pointed !== document.activeElement) hide(); });
document.addEventListener('focusin', (e) => { const thing = thingAt(e.target); if (thing?.matches(':focus-visible') && !touch) explain(thing); else if (!touch) hide(); });
document.addEventListener('click', (e) => {
  const thing = thingAt(e.target), way = e.target.closest?.('[data-way]'), press = e.target.closest?.('[data-do]')?.dataset.do;
  if (touch && !bubble.contains(e.target)) {
    if (!thing) hide(); else if (thing !== pointed) { e.preventDefault(); explain(thing, true); return; }
  }
  if (way) {
    e.preventDefault();
    view.way = view.way === way.dataset.way ? null : way.dataset.way;
    hide();
    render();
    stage.querySelector('.fun-went')?.scrollIntoView({ block: 'nearest' });
  }
  if (press === 'now' || (press === 'play' && replay.playing)) { replay.stop(); goTo(press === 'now' ? null : view.at); } else if (press) replay.start(view.at ?? undefined);
});
const moved = (to) => { replay.stop(); goTo(to); };
stage.addEventListener('input', ({ target }) => { if (target.id === 'fun-handle') moved(Number(target.value) < 0 ? now() + target.value * 60000 : null); });
stage.addEventListener('keydown', (e) => {
  const to = e.target.id === 'fun-handle' ? keyed(e.key, view.at, now()) : undefined;
  if (to !== undefined) { e.preventDefault(); moved(to); }
});
addEventListener('scroll', again, { passive: true });

async function ask() {
  try {
    const answer = await fetch(askFor('now.json', over ? null : project, over && project !== null ? { about: project } : {}), { signal: AbortSignal.timeout(20000) });
    if (!answer.ok) throw new Error('no answer');
    all = await answer.json();
    const next = over && project !== null ? { ...all, projects: all.projects.filter((p) => p.key === state.projects[0].key) } : all;
    if (!next.projects.length) throw new Error('the project is gone');
    lost.hidden = true;
    take(next);
  } catch {
    lost.textContent = `The panel does not answer. This is how it stood at ${new Date(state.at).toLocaleTimeString()}; the page keeps asking.`;
    lost.hidden = false;
  }
}

// The history: everything once, then what is new. An answer reaches back over the end of the last one, as a task's new
// stage is on record a little after its step; once something can be read again, everything is asked for again.
const OVER_MS = 900000, HISTORY_MS = 10000;
let whole = true;
async function askHistory() {
  const had = whole ? null : view.history;
  const answer = await fetch(askFor('history.json', project, had && { since: new Date(Date.parse(had.at) - OVER_MS).toISOString() }), { signal: AbortSignal.timeout(20000) });
  if (!answer.ok) return;
  const next = merged(had, await answer.json());
  whole = next.projects.some((p) => had?.projects.find((o) => o.key === p.key)?.unknown.length > p.unknown.length);
  view.history = next;
  render();
  if (!had) {
    heights.observe(stage.querySelector('.fun-time'), { box: 'border-box' });
    // The strip makes the page longer and covers its foot, so the part the address names goes up to where it now can.
    const part = byId(location.hash.slice(1)), box = part?.getBoundingClientRect();
    if (box && box.top >= 0 && box.bottom <= innerHeight) part.scrollIntoView();
  }
  if (had && view.at === null) light(joined(next, state.projects).projects.filter((p) => !had.projects.includes(p)), Date.parse(had.at), Infinity);
}
const hidden = () => document.hidden, asking = [asker({ ask, hidden }), asker({ ask: askHistory, hidden, everyMs: HISTORY_MS })];
document.addEventListener('visibilitychange', () => asking.forEach((a) => a.seen()));
asking.forEach((a) => a.start());
finishedWork({ box: byId('fun-done'), state: () => state, morph, told: (next) => { done = next; over?.finished(next); } });
// DH-3004: an address that names a part of Live after `#`, by its name or the one it had on the page before Live, opens
// the plain page there, as a world draws no parts; the world that is kept opens again with an address that names none.
function named() {
  const place = placeOf(location.hash.slice(1), { project, first: state.projects[0]?.key, drawn: (id) => byId(id) !== null });
  if (place?.to) location.replace(place.to); else if (place?.part && location.hash !== `#${place.part}`) location.replace(`#${place.part}`);
  return place;
}
const place = named();
addEventListener('hashchange', () => { if (named() && over && !new URLSearchParams(location.search).has('world')) { history.scrollRestoration = 'manual'; location.reload(); } });
if (byId('fun-choice')) {
  over = await (await import('./world-mode.mjs')).worldMode({ stage, changed: render, plain: place !== null });
  if (over) { if (done) over.finished(done); render(); }
}
