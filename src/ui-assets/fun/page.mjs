// Fun mode in the browser (DH-2888): it asks for the state of now while somebody can see the page, draws it over what
// stands there without losing the focus, an open fold or the place, shows each moment where it happens and explains what
// a person points at. It only reads: every link opens a page of the panel.
import { asker } from './ask.mjs';
import { finishedWork } from './done-page.mjs';
import { draw, escape } from './draw.mjs';
import { moments } from './now.mjs';

const byId = (id) => document.getElementById(id);
const stage = byId('fun-stage'), bubble = byId('fun-about'), sky = byId('fun-moments'), said = byId('fun-said'), lost = byId('fun-lost');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const at = (key) => stage.querySelector(`a[data-key="${CSS.escape(key)}"]`);
let state = JSON.parse(byId('fun-first').textContent), drawn = draw(state);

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
  const held = stage.contains(document.activeElement) ? document.activeElement : null, key = held?.dataset.key, near = held?.closest('.fun-part')?.querySelector('h2');
  const next = document.createElement('main');
  for (const { name, value } of stage.attributes) next.setAttribute(name, value);
  next.innerHTML = html;
  morph(stage, next);
  if (held && document.activeElement !== held) ((key && at(key)) || (held.isConnected && held) || (near?.isConnected && near) || byId('fun-now-said')).focus({ preventScroll: true });
}

// A moment is a short word at the place where it happens. A thing that is gone tells it where it last stood.
const LASTS_MS = 5000, ROOM = 8;
const boxes = [];
function show(moment, box) {
  const place = at(moment.key), rect = place?.getBoundingClientRect() ?? box;
  if (!rect || (!rect.width && !rect.height)) return;
  const pill = document.createElement('span');
  pill.className = `fun-moment ${moment.kind}`;
  pill.textContent = moment.text;
  sky.append(pill);
  const { offsetWidth: w, offsetHeight: h } = pill;
  const left = Math.max(ROOM, Math.min(rect.left + ROOM, innerWidth - w - ROOM));
  const wish = Math.max(ROOM, Math.min(rect.top - h / 2, innerHeight - h - ROOM));
  const free = (y) => y >= ROOM && y + h <= innerHeight && !boxes.some((b) => b.top < y + h && y < b.top + b.h && b.left < left + w && left < b.left + b.w);
  // The nearest free place above or below; more moments at one place than fit lie over each other.
  const top = Array.from({ length: 24 }, (_, i) => wish + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * (h + 4)).find(free) ?? wish;
  pill.style.left = `${left}px`;
  pill.style.top = `${top}px`;
  const taken = { left, top, w, h };
  boxes.push(taken);
  setTimeout(() => { pill.remove(); boxes.splice(boxes.indexOf(taken), 1); }, LASTS_MS);
  if (place && !calm.matches) place.animate([{ boxShadow: '0 0 0 0 var(--accent)', transform: 'scale(1.03)' }, { boxShadow: '0 0 0 14px transparent', transform: 'none' }], { duration: 1200, easing: 'ease-out' });
}

function take(next) {
  const news = moments(state, next), was = new Map(news.map(({ key }) => [key, at(key)?.getBoundingClientRect()]));
  state = next;
  redraw(draw(state));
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
  const html = `<span>${escape(thing.getAttribute('aria-description'))}</span>${touched ? `<a href="${escape(thing.getAttribute('href'))}">Open its page</a>` : ''}`;
  if (bubble.dataset.shows !== html) { bubble.dataset.shows = html; bubble.innerHTML = html; }
  bubble.hidden = false;
  const rect = thing.getBoundingClientRect(), { offsetWidth: w, offsetHeight: h } = bubble;
  const below = rect.bottom + ROOM + h <= innerHeight || rect.top < h + 2 * ROOM;
  bubble.style.left = `${Math.max(ROOM, Math.min(rect.left, innerWidth - w - ROOM))}px`;
  bubble.style.top = `${below ? Math.min(rect.bottom + ROOM, innerHeight - h - ROOM) : rect.top - h - ROOM}px`;
}
function hide() { pointed = null; bubble.hidden = true; }
const thingAt = (target) => target.closest?.('#fun-stage a[aria-description]');
let touch = false;
addEventListener('pointerdown', (e) => { touch = e.pointerType === 'touch'; }, true);
addEventListener('keydown', (e) => { touch = false; if (e.key === 'Escape') hide(); }, true);
document.addEventListener('pointerover', (e) => { if (e.pointerType === 'touch') return; const thing = thingAt(e.target); if (thing) explain(thing); else if (pointed && pointed !== document.activeElement) hide(); });
document.addEventListener('focusin', (e) => { const thing = thingAt(e.target); if (thing?.matches(':focus-visible') && !touch) explain(thing); else if (!touch) hide(); });
document.addEventListener('click', (e) => {
  if (!touch || bubble.contains(e.target)) return;
  const thing = thingAt(e.target);
  if (!thing) hide(); else if (thing !== pointed) { e.preventDefault(); explain(thing, true); }
});
addEventListener('scroll', () => { if (pointed) explain(pointed, bubble.classList.contains('touched')); }, { passive: true });

async function ask() {
  try {
    const answer = await fetch(`/hb-ui/fun/now.json${location.search}`, { signal: AbortSignal.timeout(20000) });
    if (!answer.ok) throw new Error('no answer');
    const next = await answer.json();
    lost.hidden = true;
    take(next);
  } catch {
    lost.textContent = `The panel does not answer. This is how it stood at ${new Date(state.at).toLocaleTimeString()}; the page keeps asking.`;
    lost.hidden = false;
  }
}
const asking = asker({ ask, hidden: () => document.hidden });
document.addEventListener('visibilitychange', () => asking.seen());
asking.start();
finishedWork({ box: byId('fun-done'), state: () => state, morph });
