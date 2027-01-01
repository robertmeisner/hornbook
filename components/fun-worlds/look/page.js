// The page of `hb world look`: the worlds of one folder in the closed frame, with the invented bakery of sample.js. A real caller of the frame, written from
// the handbook. Its address may say: world, moment (quiet, usual, needed, busy, failed, begun, past, pile, several or day), look, still=1, calm=1,
// size=320x200 for a small, quick picture, picture=1 for a world without a label or a panel, and patience=2000, the milliseconds until a frame that hangs
// is taken away.
import { moments, day } from '/components/fun-worlds/sample.js';
import { finishedWork } from '/components/fun-worlds/stage/finished.js';
import { hasWebGL, makeDoor } from '/components/fun-worlds/stage/door.js';

const $ = (id) => document.getElementById(id), { fun } = window, asked = new URLSearchParams(location.search), narrow = innerWidth < 640;
const SHARED = '/components/fun-worlds/';
const REASONS = { threw: 'it threw an error', silent: 'it gave no sign for ten seconds', empty: 'it drew nothing for ten seconds',
  left: 'it tried to lead somewhere else' };
const NAMES = { quiet: 'A quiet one', usual: 'A usual one', needed: 'One thing waits for you', busy: 'A busy one', failed: 'Something failed', begun: 'A project just begun',
  past: 'An hour that has passed', pile: 'A big pile of work', several: 'Several projects' };
// inPage: draw the stage in the page itself, with /in-page.js. Only the server of hb's own tests says so and has that file.
const { worlds, inPage = false } = await (await fetch(`/worlds.json${location.search}`)).json();
const books = new Map();
/** The same finished work is handed over as the same thing, so that a world is not made anew for it. */
function book(source) {
  const key = source.map((t) => t.id).join(); if (!books.has(key)) books.set(key, finishedWork(source)); return books.get(key);
}
let look = asked.get('look') ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'), scene = null, timer = null, hit = null;
fun.patience = Number(asked.get('patience') ?? 10000);
const still = asked.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches;
const plain = asked.has('picture'), [w, h] = (asked.get('size') ?? '').split('x');
if (h) Object.assign($('picture').style, { width: `${w}px`, height: `${h}px`, right: 'auto', bottom: 'auto' });

function tell(text, thing = null) {
  hit = thing; $('told').hidden = !text; $('told').querySelector('p').textContent = text; $('fly').hidden = $('next').hidden = !thing;
}
function wordsOf({ id, kind, words }) {
  const { state } = scene, key = id.slice(id.indexOf(':') + 1), find = { task: () => state.tasks.find((t) => t.id === id) ?? book(scene.finished).get(key),
    agent: () => state.agents.find((a) => a.id === id), station: () => state.stations.find((s) => s.id === id), landing: () => state.landing,
    project: () => state.others.find((p) => p.key === key), way: () => scene.flows.find((f) => f.id === id) }[kind]?.();
  const more = words?.text ?? find?.words ?? find?.title ?? (kind === 'way' ? `${find?.count ?? 0} tasks in the last hour`
    : kind === 'stops' ? state.agents.filter((a) => a.stopped && a.station === key).map((a) => a.name ?? a.task).join(', ')
    : kind === 'needs' ? state.alarms.filter((a) => a.kind === 'needs').map((a) => a.words).join(', ') : find?.about ?? '');
  return `${words?.head ?? find?.name ?? key}: ${more}`;
}
function choose(thing) { fun.stage.choose(thing?.id ?? null); tell(thing && wordsOf(thing), thing); }

if (!hasWebGL()) { tell('This browser cannot draw 3D.'); fun.errors.push('no WebGL'); throw new Error('no WebGL'); }
/** For a picture without words: parts all over it, each too small to make room for, so the labels stay away and the eye stays where it is. */
const tiles = () => { const { left, top, width, height } = $('picture').getBoundingClientRect(), [x, y] = [width / 3, height / 2];
  return [0, 1, 2, 3, 4, 5].map((i) => new DOMRect(left + (i % 3) * x, top + Math.floor(i / 3) * y, x, y)); };
const common = { worlds, still, calm: plain || asked.has('calm'), ...(plain && { walls: tiles }), on: {
  choose(thing) { fun.chosen.push(thing?.id ?? null); choose(thing); },
  world(id) { fun.worlds.push(id); $('world').value = id ?? ''; $('name').textContent = fun.stage.current?.name ?? 'No world'; },
  failed(fault) { fun.failed.push(fault); tell(`The world “${fault.name}” is gone: ${REASONS[fault.reason] ?? fault.reason}`); },
  lost() { fun.failed.push('lost'); tell('The graphics card gave up. Choose a world to try again.'); },
} };
/** The picture, in the closed frame. */
async function open() {
  const made = inPage && await (await import('/in-page.js')).make({ ...common, look, asked, shared: SHARED, picture: $('picture') }); if (made) return made;
  const frame = $('picture').appendChild(document.createElement('iframe')); frame.title = 'The work as a small 3D world';
  return makeDoor({ ...common, look, frame, address: `${SHARED}frame.html`, patience: fun.patience });
}
/** Shows a moment of the bakery. told: what happened since the last one; without it the picture jumps there. */
fun.show = (next, told = [], fast = false) => {
  scene = next; $('sentence').textContent = scene.state.sentence;
  fun.stage.show(scene.state, { flows: scene.flows, moments: told, fast, finished: book(fast ? day.at(-1).finished : scene.finished) });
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
$('world').onchange = async (e) => {
  const id = e.target.value; remember('world', id); choose(null);
  if (!$('picture').firstChild) { fun.stage = await open(); fun.show(scene); }          // the frame was taken away: a new one
  fun.stage.world(id);
};
$('moment').onchange = (e) => { remember('moment', e.target.value); choose(null); if (timer) play(); fun.show(moments[e.target.value]); };
$('look').onchange = (e) => { remember('look', look = e.target.value); document.documentElement.dataset.look = look; fun.stage.setLook(look); };
$('still').onchange = (e) => { if (e.target.checked) asked.set('still', 1); else asked.delete('still'); location.search = asked; };
$('play').onclick = play; $('fly').onclick = () => fun.stage.go(hit.id);
$('next').onclick = async () => { const next = await fun.stage.next(); if (next) choose(next); };
$('close').onclick = () => { choose(null); fun.stage.go(null); };
$('controls').open = !narrow && !h; $('controls').hidden = plain; $('look').value = look; document.documentElement.dataset.look = look; $('still').checked = still;

const first = asked.get('moment') ?? 'usual'; $('moment').value = moments[first] ? first : 'usual';
fun.stage = await open(); fun.show(moments[first] ?? moments.usual);
await fun.stage.world(asked.get('world') ?? worlds[0].id); if (first === 'day') play();
fun.ready = true;
