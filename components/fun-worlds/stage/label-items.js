// label-items.js: which things deserve a label, how important each one is and what it says. Pure: spots in pixels in, items for labels.js out.
import { labelWords } from './label-words.js';

// Higher wins a place. A world changes nothing here: the same things matter in every world.
const RANK = { needs: 880, landing: 800, station: 500, agent: 460, project: 300, version: 200, task: 150, way: 120, day: 100, done: 90 };
const ALWAYS = new Set(['needs', 'landing', 'station', 'agent', 'project']);
const PLAIN = new Set(['station', 'way', 'day', 'version', 'done']);
const NEAR = 26;                                                    // an open task tells its number once it is this many pixels big
export const kindOf = (id) => { const i = id.indexOf(':'); return i < 0 ? id : id.slice(0, i); };

/** Agents on one task share one label: "BK-1 Review 1, Review 3", or "BK-1 3 agents". */
function together(group, narrow) {
  const first = group.find((g) => g.words.tone === 'bad') ?? group[0]; if (group.length === 1 || first.words.tone === 'bad') return first;
  const steps = [...new Set(group.map((g) => g.words.brief))],
    text = !narrow && steps.length <= 2 && group.length <= 2 ? steps.join(', ') : `${group.length} agents`;
  return { ...first, words: { ...first.words, text, tone: group.every((g) => g.words.tone === 'still') ? 'still' : null } };
}

/** How many labels one can read at once on a page of this size. */
export const roomFor = (w, h) => Math.round(Math.min(26, Math.max(7, w * h / 44000)));

/**
 * spots: [{ id, x, y, r, big, seen, label?, rank?, side?, words? }], big: the size of the thing itself, also when its label hangs on an anchor;
 * about: { state, flows, finished }; marks: { hover, chosen, follow } ids, lit a Set.
 * fast: the replay runs, agents come and go too quickly to be read.
 */
export function labelItems(spots, about, { hover = null, chosen = null, follow = null, lit = new Set() } = {}, { narrow = false, fast = false } = {}) {
  const alarmed = new Set(about.state.alarms.map((a) => a.target)), agents = new Map(), out = [];
  const taken = new Set(fast ? [] : about.state.agents.map((a) => `task:${a.task}`));        // the label of the agent names its task already
  for (const s of spots) {
    if (!s.seen) continue;
    const big = s.big ?? s.r, kind = kindOf(s.id), marked = s.id === hover || s.id === chosen, must = alarmed.has(s.id) || kind === 'landing' || marked;
    const wanted = marked || s.id === follow || lit.has(s.id) || alarmed.has(s.id)
      || (s.label ?? (ALWAYS.has(kind) || (kind === 'task' && big > NEAR && !taken.has(s.id))));
    if (!wanted || (kind === 'agent' && !must && (fast || big < (narrow ? 4 : 8)))) continue;     // from far away a crowd of agents is one crowd
    const words = s.words ?? labelWords(s.id, about, narrow); if (!words) continue;
    const base = s.rank ?? RANK[kind] ?? 100, empty = kind === 'station' && !(Number.parseInt(words.text, 10) > 0) ? 80 : 0;
    const rank = s.id === hover ? 1000 : s.id === chosen ? 990 : alarmed.has(s.id) ? 900 : s.id === follow ? 860 : lit.has(s.id) ? 600 : base - empty;
    const item = { id: s.id, x: s.x, y: s.y, r: s.r, rank, must, side: s.side, chosen: marked, words,
      style: kind === 'landing' ? 'big' : PLAIN.has(kind) ? 'plain' : '' };
    if (kind !== 'agent') { out.push(item); continue; }
    const task = marked ? s.id : words.head === 'A run' ? s.id : words.head; if (!agents.has(task)) agents.set(task, []); agents.get(task).push(item);
  }
  for (const o of out) if (o.chosen && agents.has(o.words.head)) {                             // the chosen task speaks for its agents
    const g = agents.get(o.words.head); if (!g.some((a) => a.chosen)) { o.words = together(g, narrow).words; agents.delete(o.words.head); }
  }
  const people = [...agents.values()].map((g) => together(g, narrow)).sort((a, b) => b.rank - a.rank);
  people.forEach((p, i) => { p.rank += (narrow && i < 2 ? 60 : 0) - Math.min(i, 30); });
  return out.concat(narrow ? people.filter((p, i) => i < 4 || p.must) : people);
}
