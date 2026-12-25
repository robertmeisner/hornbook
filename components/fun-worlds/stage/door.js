// door.js: the page's side of the frame. For the page it is the stage, with the same calls and events; inside, every wish is a message (messages.js), and
// every answer is looked at before it is believed. A frame that hangs, stays empty or is led away is taken away whole, and the page is told why in one word.
import { finishedWork } from './finished.js';
import { Known } from './known.js';
import { cleaned, wish } from './messages.js';
import { wallsOver } from './walls.js';
import { Watch } from './watch.js';
export { hasWebGL } from './webgl.js';

const WALLS = 200;                                                  // milliseconds between two looks at the parts of the page over the picture
const BEATS = 10;                                                   // signs of life within the patience of the page
const CLOCK = { now: () => performance.now(), every: (ms, work) => { const timer = setInterval(work, ms); return () => clearInterval(timer); } };
const plain = (items) => items.map(({ key, title, priority, at }) => ({ id: key, title, priority, at }));
export const makeDoor = (options) => new Door(options);

export class Door {
  #frame; #page; #worlds; #on; #wallsOf; #clock; #watch; #port; #known = new Known(); #book; #sent = { book: null, count: 0, walls: '' };
  #asked = new Map(); #ask = 0; #turn = 0; #coming = null; #told = false; #info; #legend = []; #ends = []; #off = new AbortController(); #closed = false;
  #real = { world: (id) => typeof id === 'string' && this.#worlds.some((w) => w.id === id), thing: (id) => this.#known.thing(id) };

  constructor({ frame, address, worlds, look = 'dark', still = false, calm = false, walls = '[data-wall]', finished = finishedWork([]), on = {},
    patience = 10000, clock = CLOCK }) {
    this.#frame = frame; this.#page = frame.ownerDocument; this.#worlds = worlds; this.#on = on; this.#wallsOf = walls; this.#book = finished;
    this.#clock = clock;
    const { port1, port2 } = new MessageChannel(), { signal } = this.#off, view = this.#page.defaultView, beat = patience / BEATS; let loaded = false;
    this.#port = port1; port1.onmessage = ({ data }) => this.#hear(cleaned(data, this.#real)); this.#info = cleaned({ type: 'alive' }, this.#real).info;
    this.#watch = new Watch(clock.now(), { patience, nap: 3 * beat });
    frame.setAttribute('sandbox', 'allow-scripts'); frame.style.colorScheme = look;
    frame.addEventListener('load', () => {
      if (loaded) { this.#gone('left'); return; }                   // it went somewhere else: nothing there is ours
      loaded = true; frame.contentWindow.postMessage('open', '*', [port2]);      // it has no origin that could be named here
    }, { signal });
    // a click into the picture takes the keyboard into the frame; the keys belong to the page
    view.addEventListener('blur', () => setTimeout(() => { if (this.#page.activeElement === frame) { frame.blur(); view.focus(); } }), { signal });
    this.#say('open', { look, still, calm, beat,
      worlds: worlds.map(({ id, name, about, file }) => ({ id, name, about, file: new URL(file, this.#page.baseURI).href })) });
    frame.src = address; this.#ends = [clock.every(WALLS, () => this.#walls()), clock.every(beat, () => this.#look())];
  }
  #say(type, fields) { if (!this.#closed) this.#port.postMessage(wish(type, fields)); }
  #question(type, fields) {
    if (this.#closed) return Promise.resolve(null);
    return new Promise((ok) => { this.#asked.set(++this.#ask, ok); this.#say(type, { ...fields, ask: this.#ask }); });
  }

  // ----- what comes out -----
  #hear(m) {
    if (!m || this.#closed) return; const on = this.#on;
    if (m.type === 'alive') { this.#info = m.info; this.#legend = m.legend; this.#watch.alive(this.#clock.now(), this.#coming ? null : m.info.drawn); }
    else if (m.type === 'world') on.world?.(m.id);
    else if (m.type === 'failed') { console.error(`The world "${m.id}" failed: ${m.words}`); this.#fail(m.id, 'threw'); }
    else if (m.type === 'point') on.point?.(m.hit); else if (m.type === 'choose') on.choose?.(m.hit); else if (m.type === 'taken') on.taken?.();
    else if (m.type === 'sound') on.sound?.(m.name);
    else if (m.type === 'lost') { this.dispose(); on.lost?.(); }
    else { this.#asked.get(m.ask)?.(m.hit); this.#asked.delete(m.ask); }
  }
  #fail(id, reason) { this.#on.failed?.({ id, name: this.#worlds.find((w) => w.id === id)?.name ?? null, reason }); }
  #look() {
    const why = this.#watch.check(this.#clock.now(), { seen: !this.#page.hidden, draws: this.#told && Boolean(this.#coming ?? this.#info.world) });
    if (why) this.#gone(why);
  }
  #gone(why) { const id = this.#coming ?? this.#info.world; this.dispose(); this.#fail(id, why); this.#on.world?.(null); }
  #walls() {
    if (this.#page.hidden) return;
    const walls = wallsOver(this.#wallsOf, this.#frame.getBoundingClientRect(), this.#page), now = JSON.stringify(walls);
    if (now !== this.#sent.walls) { this.#sent.walls = now; this.#say('walls', { walls }); }
  }

  // ----- what goes in: the calls of the stage -----
  /** Asks for a world and answers with the one that then is on show, or null. Only an id that nobody handed in is refused. */
  async world(id) {
    if (!this.#real.world(id)) throw new Error(`no world called ${id}`);
    const turn = ++this.#turn; this.#coming = id; this.#watch.begin(this.#clock.now()); await this.#question('world', { id });
    if (turn === this.#turn) this.#coming = null; return this.current;
  }
  /** The world on show: { id, name, about, legend }, or null. */
  get current() {
    const w = this.#closed ? null : this.#worlds.find((x) => x.id === this.#info.world);
    return w ? { id: w.id, name: w.name, about: w.about, legend: this.#legend } : null;
  }
  show(state, { flows = [], since = null, moments = [], fast = false, finished = this.#book } = {}) {
    const sent = this.#sent, { list } = finished; this.#book = finished; this.#known.told({ state, moments, book: finished }); this.#told = true;
    if (sent.book !== finished) this.#say('work', { items: plain(list) });
    else if (list.length > sent.count) this.#say('more', { items: plain(list.slice(sent.count)) });
    sent.book = finished; sent.count = list.length; this.#say('state', { state, flows, since, moments, fast });
  }
  setLook(look) { this.#frame.style.colorScheme = look; this.#say('look', { look }); }
  point(id = null) { this.#say('point', { id }); }
  choose(id = null) { this.#say('choose', { id }); }
  go(id = null) { this.#say('go', { id }); }
  follow(id = null) { this.#say('follow', { id }); }
  finished(ids = null) { this.#say('light', { ids: ids && [...ids] }); }
  /** These two ask the frame, so their answer comes later. */
  next(step = 1) { return this.#question('next', { step }); }
  where(id) { return this.#question('where', { id }); }
  /** The numbers of the last sign of life. */
  info() { return this.#info; }

  /** The end: the frame goes, and whoever still waits for an answer gets null. */
  dispose() {
    if (this.#closed) return; this.#closed = true; for (const end of this.#ends) end(); this.#off.abort(); this.#port.close(); this.#frame.remove();
    for (const ok of this.#asked.values()) ok(null); this.#asked.clear();
  }
}
