// The page for looking at the worlds, and the one the drawn test opens: a real caller of the stage, written from the handbook.
// Its address may say: world, moment (quiet, usual, busy, failed, begun or day), look, still=1, calm=1, and size=320x200 for a small, quick picture.
import { moments, day } from '/components/fun-worlds/sample.js';
import { finishedWork } from '/components/fun-worlds/stage/finished.js';
import { hasWebGL, makeStage } from '/components/fun-worlds/stage/stage.js';

const $ = (id) => document.getElementById(id), { fun } = window, asked = new URLSearchParams(location.search), narrow = innerWidth < 640;
const NAMES = { quiet: 'A quiet one', usual: 'A usual one', busy: 'A busy one', failed: 'Something failed', begun: 'A project just begun' };
const worlds = [
  ...(await (await fetch('/worlds.json')).json()).map((id) => ({ id, name: id.replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase()),
    about: '', load: () => import(`/components/fun-worlds/worlds/${id}/index.js`) })),
  { id: 'second', name: 'Test: a second world', about: '', load: () => import('/worlds/second.js') },
  { id: 'guards', name: 'Test: a world that guards the eye', about: '', load: () => import('/worlds/guards.js') },
  ...['made', 'told', 'drawn', 'again'].map((when) => ({ id: `breaks-${when}`, name: `Test: breaks when ${when}`, about: '',
    load: () => import(`/worlds/breaks.js?when=${when}`) })),
];
const books = new Map();
/** The same finished work is handed over as the same thing, so that a world is not made anew for it. */
function book(source) {
  const key = source.map((t) => t.id).join(); if (!books.has(key)) books.set(key, finishedWork(source)); return books.get(key);
}
let look = asked.get('look') ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'), scene = null, timer = null, hit = null;
const still = asked.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const [w, h] = (asked.get('size') ?? '').split('x');
if (h) Object.assign($('picture').style, { width: `${w}px`, height: `${h}px`, right: 'auto', bottom: 'auto' });

function tell(text, thing = null) {
  hit = thing; $('told').hidden = !text; $('told').querySelector('p').textContent = text; $('fly').hidden = $('next').hidden = !thing;
}
function wordsOf({ id, kind, words }) {
  const { state } = scene, key = id.slice(id.indexOf(':') + 1), find = { task: () => state.tasks.find((t) => t.id === id) ?? book(scene.finished).get(key),
    agent: () => state.agents.find((a) => a.id === id), station: () => state.stations.find((s) => s.id === id), landing: () => state.landing,
    project: () => state.others.find((p) => p.key === key), way: () => scene.flows.find((f) => f.id === id) }[kind]?.();
  const more = words?.text ?? find?.words ?? find?.title ?? (kind === 'way' ? `${find?.count ?? 0} tasks in the last hour`
    : kind === 'needs' ? `${state.project.needsYou} things wait for you` : find?.about ?? '');
  return `${words?.head ?? find?.name ?? key}: ${more}`;
}
function choose(thing) { fun.stage.choose(thing?.id ?? null); tell(thing && wordsOf(thing), thing); }

if (!hasWebGL()) { tell('This browser cannot draw 3D.'); fun.errors.push('no WebGL'); throw new Error('no WebGL'); }
const stage = fun.stage = makeStage({ canvas: document.querySelector('canvas'), labels: $('labels'), worlds, look, still, calm: asked.has('calm'), on: {
  choose(thing) { fun.chosen.push(thing?.id ?? null); choose(thing); },
  world(id) { $('world').value = id ?? ''; $('name').textContent = stage.current?.name ?? 'No world'; },
  failed(fault) { fun.failed.push(fault); tell(`The world “${fault.name}” broke: ${fault.reason}`); },
  lost() { tell('The graphics card gave up. Load the page again.'); },
} });
/** Shows a moment of the bakery. told: what happened since the last one; without it the picture jumps there. */
fun.show = (next, told = [], fast = false) => {
  scene = next; $('sentence').textContent = scene.state.sentence;
  stage.show(scene.state, { flows: scene.flows, moments: told, fast, finished: book(fast ? day.at(-1).finished : scene.finished) });
};
fun.moments = moments; fun.day = day;

function play() {
  let i = 0; clearInterval(timer);
  const step = () => { if (i === day.length) { stop(); return; } fun.show(day[i], i ? day[i].moments : [], true); i++; };
  const stop = () => { clearInterval(timer); timer = null; $('play').textContent = 'Play a day'; };
  if ($('play').textContent !== 'Play a day') { stop(); return; }
  $('play').textContent = 'Stop'; step(); timer = setInterval(step, 900);
}
const remember = (name, value) => { asked.set(name, value); history.replaceState(null, '', `?${asked}`); };
$('world').append(...worlds.map(({ id, name }) => new Option(name, id)));
$('moment').append(...Object.entries(NAMES).map(([key, name]) => new Option(name, key)));
$('world').onchange = (e) => { remember('world', e.target.value); choose(null); stage.world(e.target.value); };
$('moment').onchange = (e) => { remember('moment', e.target.value); choose(null); if (timer) play(); fun.show(moments[e.target.value]); };
$('look').onchange = (e) => { remember('look', look = e.target.value); document.documentElement.dataset.look = look; stage.setLook(look); };
$('still').onchange = (e) => { if (e.target.checked) asked.set('still', 1); else asked.delete('still'); location.search = asked; };
$('play').onclick = play; $('fly').onclick = () => stage.go(hit.id); $('next').onclick = () => { const next = stage.next(); if (next) choose(next); };
$('close').onclick = () => { choose(null); stage.go(null); };
$('controls').open = !narrow && !h; $('look').value = look; document.documentElement.dataset.look = look; $('still').checked = still;

const first = asked.get('moment') ?? 'usual'; $('moment').value = moments[first] ? first : 'usual'; fun.show(moments[first] ?? moments.usual);
await stage.world(asked.get('world') ?? worlds[0].id); if (first === 'day') play();
fun.ready = true;
