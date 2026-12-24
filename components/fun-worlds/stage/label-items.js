// label-items.js: which things deserve a label, how important each one is and what it says. Pure: spots in pixels in, items for labels.js out.
import { labelWords } from './label-words.js';

// Higher wins a place. A world changes nothing here: the same things matter in every world.
const RANK = { needs: 880, landing: 800, station: 500, agent: 460, project: 300, version: 200, task: 150, way: 120, day: 100, done: 90 };
const ALWAYS = new Set(['needs', 'landing', 'station', 'agent', 'project']);
const PLAIN = new Set(['station', 'way', 'day', 'version', 'done']);
const NEAR = 26;                                                    // an open task tells its number once it is this many pixels big
const CROWD = 5;                                                    // more tasks in work at one station share its label, until the eye is near
const STOPS = 3;                                                    // so many stopped agents at one station share one alarm
export const kindOf = (id) => { const i = id.indexOf(':'); return i < 0 ? id : id.slice(0, i); };

/** Agents on one task share one label: "BK-1 Review 1, Review 3", or "BK-1 3 agents". */
function together(group, narrow) {
  const first = group.find((g) => g.words.tone === 'bad') ?? group[0];
  if (group.length === 1 || first.words.tone === 'bad') return first;
  const steps = [...new Set(group.map((g) => g.words.brief))],
    text = !narrow && steps.length <= 2 && group.length <= 2 ? steps.join(', ') : `${group.length} agents`;
  return { ...first, words: { ...first.words, text, tone: group.every((g) => g.words.tone === 'still') ? 'still' : null } };
}

/** The stations at which so many tasks are in work that their labels would lie over each other: station → number of agents. */
function crowdsOf(agents) {
  const tasks = new Map(), crowds = new Map();
  for (const a of agents) if (!a.stopped) tasks.set(a.station, [...tasks.get(a.station) ?? [], a.task ?? a.id]);
  for (const [station, list] of tasks) if (new Set(list).size > CROWD) crowds.set(station, list.length);
  return crowds;
}

/** Many stopped agents at one station say it once, in their middle: "8 agents stopped". A hit on that label opens the list, so it counts all of that. */
function alarmsTogether(stopped, agents, narrow) {
  const groups = new Map(), out = [];
  for (const s of stopped) groups.set(s.station, [...groups.get(s.station) ?? [], s.item]);
  for (const [station, group] of groups) {
    if (group.length < STOPS) { out.push(...group); continue; }
    const x = group.reduce((n, i) => n + i.x, 0) / group.length, y = group.reduce((n, i) => n + i.y, 0) / group.length,
      far = (i) => Math.hypot(i.x - x, i.y - y), middle = group.reduce((a, b) => (far(b) < far(a) ? b : a));
    out.push({ ...middle, id: `stops:${station}`, chosen: false,
      words: { head: `${agents.filter((a) => a.stopped && a.station === station).length} ${narrow ? '' : 'agents '}stopped`, text: '', tone: 'bad' } });
  }
  return out;
}

/** How many labels one can read at once on a page of this size. */
export const roomFor = (w, h) => Math.round(Math.min(26, Math.max(7, w * h / 44000)));

/**
 * spots: [{ id, x, y, r, big, seen, label?, rank?, side?, words? }], big: the size of the thing itself, also when its label hangs on an anchor;
 * about: { state, flows, finished };
 * marks: { hover, chosen, follow } ids, lit a Set of finished tasks, looking: finished work is lit, so the work at hand keeps quiet.
 * page: { narrow, fast: the replay runs and agents come and go too quickly to be read, close: the eye is much nearer than at the first sight }.
 */
export function labelItems(spots, about, { hover = null, chosen = null, follow = null, lit = new Set(), looking = false } = {},
  { narrow = false, fast = false, close = false } = {}) {
  const { state } = about, alarmed = new Set(state.alarms.map((a) => a.target)), people = new Map(state.agents.map((a) => [a.id, a])),
    crowds = close || fast ? new Map() : crowdsOf(state.agents), agents = new Map(), stopped = [], out = [];
  const taken = new Set(fast ? [] : state.agents.map((a) => `task:${a.task}`));               // the label of the agent names its task already
  const wants = (s, kind) => {
    if (looking) return kind === 'day' && s.label === true;
    if (kind === 'agent') return s.label !== false && !fast && !crowds.has(people.get(s.id)?.station) && (s.big ?? s.r) >= (narrow ? 4 : 8);
    if (kind === 'task') return s.label ?? (close && (s.big ?? s.r) > NEAR && !taken.has(s.id));
    return s.label ?? ALWAYS.has(kind);
  };
  for (const s of spots) {
    if (!s.seen) continue;
    const kind = kindOf(s.id), marked = s.id === hover || s.id === chosen, bad = alarmed.has(s.id);
    if (!marked && !bad && s.id !== follow && !lit.has(s.id) && !wants(s, kind)) continue;
    const words = s.words ?? labelWords(s.id, about, narrow); if (!words) continue;
    const empty = kind === 'station' && !(Number.parseInt(words.text, 10) > 0) ? 80 : 0;
    const rank = s.id === hover ? 1000 : s.id === chosen ? 990 : bad ? 900 : s.id === follow ? 860 : lit.has(s.id) ? 600
      : (s.rank ?? RANK[kind] ?? 100) - empty;
    const crowd = kind === 'station' && !s.words ? crowds.get(s.id.slice(8)) : 0;
    const item = { id: s.id, x: s.x, y: s.y, r: s.r, rank, must: bad || marked || kind === 'landing', side: s.side, chosen: marked,
      words: crowd ? { ...words, text: `${words.text} · ${crowd} agents` } : words, style: kind === 'landing' ? 'big' : PLAIN.has(kind) ? 'plain' : '' };
    if (kind !== 'agent') { out.push(item); continue; }
    if (bad && !marked) { stopped.push({ station: people.get(s.id)?.station, item }); continue; }
    const task = marked || words.head === 'A run' ? s.id : words.head;
    if (!agents.has(task)) agents.set(task, []);
    agents.get(task).push(item);
  }
  for (const o of out) if (o.chosen && agents.has(o.words.head)) {                             // the chosen task speaks for its agents
    const g = agents.get(o.words.head); if (!g.some((a) => a.chosen)) { o.words = together(g, narrow).words; agents.delete(o.words.head); }
  }
  const named = [...agents.values()].map((g) => together(g, narrow)).sort((a, b) => b.rank - a.rank);
  named.forEach((p, i) => { p.rank += (narrow && i < 2 ? 60 : 0) - Math.min(i, 30); });
  return [...out, ...alarmsTogether(stopped, state.agents, narrow), ...(narrow ? named.filter((p, i) => i < 4 || p.must) : named)];
}
