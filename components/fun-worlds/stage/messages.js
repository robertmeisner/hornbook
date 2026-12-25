// messages.js: the one list of what may pass between the page and the frame, in each direction. A world may be a stranger's, so the page believes nothing:
// what comes out is made anew from the few fields it may have, with short plain text and real numbers; everything else is dropped. Pure.
import { kindOf } from './label-items.js';

/** From the page into the frame: each message with its fields. */
const INTO = {
  open: ['worlds', 'look', 'still', 'calm', 'beat'], world: ['id', 'ask'], work: ['items'], more: ['items'],
  state: ['state', 'flows', 'since', 'moments', 'fast'],
  look: ['look'], walls: ['walls'], point: ['id'], choose: ['id'], go: ['id'], follow: ['id'], light: ['ids'], next: ['step', 'ask'], where: ['id', 'ask'],
};
export const isWish = (message) => Object.hasOwn(INTO, message?.type ?? '');
/** A message for the frame with the fields of the list and no others. */
export function wish(type, fields = {}) {
  if (!isWish({ type })) throw new Error(`no message called ${type} goes into the frame`);
  return { type, ...Object.fromEntries(INTO[type].filter((name) => fields[name] !== undefined).map((name) => [name, fields[name]])) };
}

const text = (value, most) => (typeof value === 'string' ? value.slice(0, most) : '');
const count = (value) => (Number.isFinite(value) ? value : 0);
const some = (value, most) => (Array.isArray(value) ? value.slice(0, most) : []);
const NUMBERS = ['fps', 'busy', 'quality', 'ratio', 'pictures', 'drawn', 'calls', 'triangles', 'geometries', 'textures', 'programs', 'things'];

/** A thing somebody means: { id, kind, x, y, r?, seen?, i?, of?, words? }, or null when there is no such thing. Only a surprise of a world has own words. */
function hitOf(hit, known) {
  if (typeof hit?.id !== 'string' || !known.thing(hit.id)) return null;
  const clean = { id: hit.id, kind: kindOf(hit.id), x: count(hit.x), y: count(hit.y) };
  for (const name of ['r', 'i', 'of']) if (hit[name] !== undefined) clean[name] = count(hit[name]);
  if (hit.seen !== undefined) clean.seen = hit.seen === true;
  if (clean.kind === 'extra') clean.words = { head: text(hit.words?.head, 80), text: text(hit.words?.text, 200) };
  return clean;
}
function infoOf(info, known) {
  const labels = some(info?.labels, 60).filter((l) => typeof l?.id === 'string' && known.thing(l.id));
  const numbers = Object.fromEntries(NUMBERS.map((name) => [name, count(info?.[name])]));
  return { ...numbers, world: known.world(info?.world) ? info.world : null, mode: text(info?.mode, 20), card: text(info?.card, 200),
    labels: labels.map((l) => ({ id: l.id, text: text(l.text, 200), box: [0, 1, 2, 3].map((i) => count(l.box?.[i])) })) };
}
const legendOf = (legend) => some(legend, 24).map((s) => ({ sign: text(s?.sign, 3), means: text(s?.means, 300) }));

/** The sounds a world may ask the page for. The page plays the others itself, for what it has told. */
const SOUNDS = ['page'];
/** Out of the frame: each message with what makes it anew. known: { world(id), thing(id) } say whether there is such a one. */
const OUT = {
  alive: (m, known) => ({ info: infoOf(m.info, known), legend: legendOf(m.legend) }),
  world: (m, known) => (m.id === null || known.world(m.id) ? { id: m.id } : null),
  failed: (m, known) => (known.world(m.id) ? { id: m.id, words: text(m.words, 300) } : null),
  point: (m, known) => aim(m, known), choose: (m, known) => aim(m, known),
  answer: (m, known) => ({ ask: count(m.ask), hit: hitOf(m.hit, known) }),
  taken: () => ({}), lost: () => ({}), sound: (m) => (SOUNDS.includes(m.name) ? { name: m.name } : null),
};
/** Pointing at nothing is a message too; pointing at what does not exist is none. */
function aim(m, known) { const hit = hitOf(m.hit, known); return hit || m.hit === null ? { hit } : null; }

/** The clean message, or null for everything that is not on the list. */
export function cleaned(message, known) {
  const clean = typeof message?.type === 'string' && Object.hasOwn(OUT, message.type) ? OUT[message.type](message, known) : null;
  return clean && { type: message.type, ...clean };
}
