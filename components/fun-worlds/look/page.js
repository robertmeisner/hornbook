// The page for looking at the worlds, and the one the tests that draw open: a real caller of the frame, written from the handbook.
// Its address may say: world, moment (quiet, usual, busy, failed, begun, past, pile or day), look, still=1, calm=1, size=320x200 for a small, quick picture,
// bare=1 for the world without a label or a panel, direct=1 to draw the stage in the page itself, patience=2000 (milliseconds until a frame that hangs is taken away) and to=… for the hostile world.
import { moments, day } from '/components/fun-worlds/sample.js';
import { finishedWork } from '/components/fun-worlds/stage/finished.js';
import { hasWebGL, makeDoor } from '/components/fun-worlds/stage/door.js';

const $ = (id) => document.getElementById(id), { fun } = window, asked = new URLSearchParams(location.search), narrow = innerWidth < 640;
const SHARED = '/components/fun-worlds/', from = (file) => { const at = { file, load: () => import(at.file) }; return at; };
const REASONS = { threw: 'it threw an error', silent: 'it gave no sign for ten seconds', empty: 'it drew nothing for ten seconds',
  left: 'it tried to lead somewhere else' };
const NAMES = { quiet: 'A quiet one', usual: 'A usual one', busy: 'A busy one', failed: 'Something failed', begun: 'A project just begun',
  past: 'An hour that has passed', pile: 'A big pile of work' };
const worlds = [
  ...(await (await fetch('/worlds.json')).json()).map((id) => ({ id, name: id.replace(/^_/, 'the ').replaceAll('-', ' ').replace(/^./, (c) => c.toUpperCase()),
    about: '', ...from(`${SHARED}worlds/${id}/index.js`) })),
  { id: 'second', name: 'Test: a second world', about: '', ...from('/worlds/second.js') },
  { id: 'notes', name: 'Test: a world that takes notes', about: '', ...from('/worlds/notes.js') },
  { id: 'guards', name: 'Test: a world that guards the eye', about: '', ...from('/worlds/guards.js') },
  ...['made', 'told', 'drawn', 'again'].map((when) => ({ id: `breaks-${when}`, name: `Test: breaks when ${when}`, about: '',
    ...from(`/worlds/breaks.js?when=${when}`) })),
  { id: 'hangs', name: 'Test: a world that hangs', about: '', ...from('/worlds/hangs.js') },
  ...['tries', 'links', 'goes', 'refreshes', 'sends', 'clicks'].map((what) => ({ id: `hostile-${what}`, name: `Test: a hostile world that ${what}`, about: '',
    ...from(`/worlds/hostile.js?what=${what}&to=${asked.get('to') ?? ''}`) })),
];
const books = new Map();
/** The same finished work is handed over as the same thing, so that a world is not made anew for it. */
function book(source) {
  const key = source.map((t) => t.id).join(); if (!books.has(key)) books.set(key, finishedWork(source)); return books.get(key);
}
let look = asked.get('look') ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'), scene = null, timer = null, hit = null;
fun.patience = Number(asked.get('patience') ?? 10000);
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
    : kind === 'stops' ? state.agents.filter((a) => a.stopped && a.station === key).map((a) => a.name ?? a.task).join(', ')
    : kind === 'needs' ? `${state.project.needsYou} things wait for you` : find?.about ?? '');
  return `${words?.head ?? find?.name ?? key}: ${more}`;
}
function choose(thing) { fun.stage.choose(thing?.id ?? null); tell(thing && wordsOf(thing), thing); }

if (!hasWebGL()) { tell('This browser cannot draw 3D.'); fun.errors.push('no WebGL'); throw new Error('no WebGL'); }
const common = { worlds, still, calm: asked.has('calm'), on: {
  choose(thing) { fun.chosen.push(thing?.id ?? null); choose(thing); },
  world(id) { fun.worlds.push(id); $('world').value = id ?? ''; $('name').textContent = fun.stage.current?.name ?? 'No world'; },
  failed(fault) { fun.failed.push(fault); tell(`The world “${fault.name}” is gone: ${REASONS[fault.reason] ?? fault.reason}`); },
  lost() { fun.failed.push('lost'); tell('The graphics card gave up. Choose a world to try again.'); },
} };
/** The picture: in the closed frame, or the stage itself in this page. */
async function open() {
  const add = (name) => $('picture').appendChild(document.createElement(name));
  if (!asked.has('direct') && !asked.has('bare')) {
    const frame = add('iframe'); frame.title = 'The work as a small 3D world';
    return makeDoor({ ...common, look, frame, address: `${SHARED}frame.html`, patience: fun.patience });
  }
  const { makeStage } = await import(`${SHARED}stage/stage.js`), canvas = add('canvas'), labels = add('div'); labels.id = 'labels'; labels.hidden = asked.has('bare');
  return makeStage({ ...common, look, canvas, labels });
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
$('controls').open = !narrow && !h; $('controls').hidden = asked.has('bare'); $('look').value = look; document.documentElement.dataset.look = look; $('still').checked = still;

const first = asked.get('moment') ?? 'usual'; $('moment').value = moments[first] ? first : 'usual';
fun.stage = await open(); fun.show(moments[first] ?? moments.usual);
await fun.stage.world(asked.get('world') ?? worlds[0].id); if (first === 'day') play();
fun.ready = true;
