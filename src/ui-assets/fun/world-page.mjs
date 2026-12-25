// The page's side of a 3D world of Fun mode (DH-2895): it opens the frame once everything a world must know is known,
// tells it what the page shows, and keeps what was chosen, lit up and opened the same in both. A world that fails is
// closed and named, and the plain page stands again. Without the document: page.mjs gives the frame, tests a stand-in.
import { cardTeller } from './card-name.mjs';
import { aboutThing } from './world-card.mjs';
import { drawOver } from './world-draw.mjs';
import { inProject, newlyDone, worldFacts, worldMoments } from './world-facts.mjs';

// A state holds what happened in its last ten minutes, so between two states further apart something would be left out.
const LATELY = 600000;
const WHY = {
  threw: 'has a mistake and was closed', silent: 'no longer answers and was closed', empty: 'draws nothing and was closed', left: 'tried to leave its place and was closed',
  lost: 'was closed, because the 3D graphics of this computer have stopped', without: 'cannot be shown, because this browser cannot draw in 3D', missing: 'could not be loaded',
};
export const closedWords = (name, reason) => `The world “${name}” ${WHY[reason]}. This page shows the same facts without it.`;

/**
 * `world` is { id, name, about, file } and `project` the key of the one it shows, null for all; `makeDoor` and `finishedWork` are those
 * of the stage, `frame()` puts an empty frame into the page and `door` holds more options of makeDoor. `sound` is the switch of
 * sound-switch.mjs, null for a page that is never heard. `changed` is
 * called when the page must be drawn again, `closed(words)` when the world is gone, before that. `agent` is how the browser names itself.
 */
export function worldPage({ world, project, makeDoor, finishedWork, frame, door: options = {}, sound = null, changed, closed, agent = navigator.userAgent, clock = () => performance.now() }) {
  let door = null, gone = false, view = null, off = null;
  let book = null, early = new Set(), done = null;                     // the finished work; those only a moment has told
  let input = null, facts = null, fast = false;                        // what was told last, and whether the last day was played
  let chosen = null, words = null, went = false, open = null, folded = false, lit = 'null';
  const card = cardTeller(agent);

  function end(reason) {
    if (gone) return;
    gone = true;
    off?.abort();
    door?.dispose();
    door = null;
    sound?.close();
    closed(closedWords(world.name, reason));
    changed();
  }
  const on = {
    choose: (hit) => choose(hit?.id ?? null, { words: hit?.words }), taken: () => { went = false; },
    failed: ({ reason }) => end(reason), lost: () => end('lost'), sound: (name) => sound?.heard([name], fast),
  };
  function start() {
    const place = frame();
    view = place.ownerDocument.defaultView;
    off = new AbortController();
    view.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.defaultPrevented && back()) e.preventDefault(); }, { signal: off.signal });
    door = makeDoor({ ...options, frame: place, worlds: [world], finished: book, on });
  }

  // Can the finished work be told? That of all projects waits only while one is still being read; what cannot be read the page names.
  const ready = ({ problems }) => (project === null ? !problems.some((p) => p.problem === 'reading') : !problems.length);

  // The finished tasks of the project as the page has them. One that is gone again, or came in between, makes a new list.
  function keep(tasks, open) {
    const ids = new Set(tasks.map((t) => t.id)), stays = (x) => ids.has(x.key) || (early.has(x.key) && !open.has(x.key)), last = book?.list.at(-1)?.at ?? '';
    const fresh = tasks.filter((t) => !book?.get(t.id));
    early = new Set([...early].filter((id) => !ids.has(id) && !open.has(id)));
    if (book && book.list.every(stays) && fresh.every((t) => (t.at ?? '') >= last)) { for (const t of fresh.sort((a, b) => (a.at < b.at ? -1 : 1))) book.add(t); return; }
    const told = (book?.list ?? []).filter((x) => early.has(x.key)).map(({ key, title, priority, at }) => ({ id: key, title, priority, at }));
    book = finishedWork([...tasks, ...told]);
  }

  // Tells the world what the page shows, if anything of it is new. While something is not known it keeps the last.
  function tell({ now, state, view: { history, at, playing } }) {
    const next = [now, history, at, done];
    if (gone || !history || !done || next.every((x, i) => x === input?.[i])) return;
    input = next;
    const past = at !== null, answer = { now: past ? state : now, history, key: project, past };
    const shown = answer.now.projects.filter((p) => p.tasks && [null, p.key].includes(project));
    if (shown.length && ready(done)) keep(done.tasks, new Set(past ? [] : shown.flatMap((p) => p.tasks.map((t) => (project === null ? inProject(p.key, t.id) : t.id)))));
    let is = worldFacts({ ...answer, finished: book });
    if (!is) return;
    const on = is.state.time - (facts?.state.time ?? 0), moments = facts && on > 0 && on < LATELY ? worldMoments(facts, is) : [];
    // The finished work is told before the moment that speaks of it.
    const added = facts ? newlyDone(facts, moments).filter((t) => book.add(t)) : [];
    if (added.length) { for (const t of added) early.add(t.id); is = worldFacts({ ...answer, finished: book }); }
    facts = is;
    fast = playing;
    const first = !door;
    try {
      if (first) start();
      door.show(is.state, { flows: is.flows, moments, fast: playing, finished: book });
      if (first) door.world(world.id);
    } catch (error) { console.error(error); end('missing'); return; }
    if (moments.length) sound?.heard(moments.map((m) => m.kind), playing);
    if (chosen && !about()) choose(null, { quiet: true });
  }

  const told = () => ({ ...facts, project, finished: book, world: world.id });
  const about = () => chosen && aboutThing(chosen, told(), words);
  // `go`: chosen beside the picture, so the eye goes there; it stays with an agent, and returns when the card closes.
  function choose(id, { words: own = null, go = false, quiet = false } = {}) {
    if (!door) return;
    if (id?.startsWith('stops:')) id = `station:${id.slice(6)}`;
    if (id === 'done' || id === 'station:done') { open = 'done'; folded = false; id = null; }
    chosen = id;
    words = own;
    if (!about()) chosen = words = null;
    door.choose(chosen);
    if (go && chosen) door[chosen.startsWith('agent:') ? 'follow' : 'go'](chosen);
    else if (went && !chosen) door.go(null);
    went = go && Boolean(chosen);
    if (!quiet) changed();
  }
  // One step back: the card, then the open list. Answers whether there was one.
  function back() {
    if (chosen) choose(null); else if (open && !folded) show(open); else return false;
    return true;
  }
  function show(name) {
    if (name === 'fold') folded = !folded; else { open = open === name ? null : name; if (chosen) choose(null, { quiet: true }); }
    changed();
  }
  // What the search found, or else the day that is open, shines; the eye goes there.
  function light({ found, day }) {
    const items = found ?? day?.tasks ?? null, ids = items?.filter((t) => book?.get(t.id)).map((t) => `task:${t.id}`) ?? null, now = JSON.stringify(ids);
    if (!door || now === lit) return;
    lit = now;
    door.finished(ids);
    door.go(!ids?.length ? null : ids.length === 1 ? ids[0] : found ? 'done' : `day:${day.day}`);
  }

  return {
    tell, choose, back, show,
    /** Does the world stand behind the page? */
    get shown() { return Boolean(door); },
    get chosen() { return chosen; },
    /** The finished work as done-page.mjs has it: { tasks, problems, found, day }. */
    finished(next) {
      const own = (tasks) => (project === null ? tasks?.map((t) => ({ ...t, id: inProject(t.project, t.id) })) : tasks?.filter((t) => t.project === project)) ?? null;
      if (next.tasks !== done?.all) done = { all: next.tasks, tasks: own([...next.tasks.values()]), problems: next.problems };
      light({ found: own(next.found), day: next.day && { day: next.day.day, tasks: own(next.day.tasks) } });
    },
    point: (id) => door?.point(id),
    look: (look) => door?.setLook(look),
    get folded() { return Boolean(door) && folded; },
    /** The page over the world, as HTML. */
    draw: (state, shown) => drawOver(state, shown, { told: told(), about: about(), open, folded, sound: sound?.state ?? null, legend: door?.current?.legend ?? [], card: door ? card(door.info(), clock()) : [] }),
    end,
  };
}
