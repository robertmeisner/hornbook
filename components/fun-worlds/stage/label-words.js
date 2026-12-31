// label-words.js: the short words of a label, the same in every world. Pure. The long words about a thing are the page's.
import { number } from './words.js';

const minutes = (m) => (Number.isFinite(m) ? (m < 60 ? `${Math.round(m)} min` : `${Math.floor(m / 60)} h${m % 60 >= 1 ? ` ${Math.round(m % 60)}` : ''}`)
  : '');
const list = (...parts) => parts.filter(Boolean).join(', ');
const DOING = { draft: 'Writing', question: 'Questions', settle: 'Settling', build: 'Build', repair: 'Repair', review: 'Review', check: 'Check',
  merge: 'Merge' };

function agent(a, narrow) {
  const step = a.stepName ?? DOING[a.kind] ?? 'At work', head = a.task ?? 'A run';
  if (a.stopped) return { head, text: narrow ? 'stopped' : `stopped at ${step}`, tone: 'bad' };
  return { head, text: narrow ? step : list(step, minutes(a.stepMinutes ?? a.minutes)), brief: step,
    tone: a.life !== null && a.life < 0.35 ? 'still' : null };
}

function landing(l, narrow) {
  if (!l) return null;
  const tasks = `${l.tasks.length} ${l.tasks.length === 1 ? 'task' : 'tasks'}`;
  if (l.failed.length) return { head: l.failed.length === 1 ? 'A test failed' : `${l.failed.length} tests failed`,
    text: narrow ? '' : `in a landing of ${tasks}`, tone: 'bad' };
  const left = Number.isFinite(l.minutesLeft) ? `${minutes(l.minutesLeft)} left` : '';
  if (l.share === null || !l.tests) return { head: 'Landing', text: list(tasks, left) };
  return { head: `Landing ${Math.floor(l.share * 100)} %`,
    text: narrow ? left : list(`${number(l.tests.done)} of ${number(l.tests.total)} test files`, left), share: l.share };
}

function station(s, narrow) {
  if (!s) return null;
  if (s.key === 'version') return { head: 'Versions', text: '' };
  return { head: narrow && s.key === 'waiting' ? 'To land' : s.name, text: s.known ? number(s.count ?? 0) : '' };
}

const LONG = 40, SIGNS = new Intl.Segmenter();                        // signs of a name that a label still has room for: a sign can be several letters
/** A long name ends after a word, or where the room ends when that would leave less than half of it. */
function short(name) {
  const room = Array.from(SIGNS.segment(name), (s) => s.segment); if (room.length <= LONG) return name;
  room.length = LONG; const end = room.findLastIndex((s) => /\s/.test(s));
  return `${room.slice(0, end < LONG / 2 ? LONG : end).join('').replace(/[\s\p{P}]+$/u, '')}…`;
}
/** One thing that waits says what to do with it; several say how many they are. */
function needs({ project: { needsYou: n }, alarms = [] }, narrow) {
  if (!n) return null; const [it, more] = alarms.filter((a) => a.kind === 'needs' && a.task), one = n === 1 && it && !more;
  return { head: `${number(n)} for you`, tone: 'wait',
    text: !one ? '' : narrow || !it.title ? `· ${it.action} ${it.task}` : `· ${it.action}: ${short(it.title)}` };
}

/** What went wrong and what waits elsewhere, in plain words: "1 agent stopped, 2 for you". Empty when nothing does. A landing can fail without naming a
 * test, so it speaks of checks. */
const wishOf = ({ failed = 0, stopped = 0, needsYou = 0 }) => list(failed && `${number(failed)} ${failed === 1 ? 'check' : 'checks'} failed`,
  stopped && `${number(stopped)} ${stopped === 1 ? 'agent' : 'agents'} stopped`, needsYou && `${number(needsYou)} for you`);

/** { head, text, tone, share?, brief? } or null when there is nothing to say. tone: 'bad' failed, 'wait' for the person, 'still' long quiet, null. */
export function labelWords(id, { state, finished, flows = [] }, narrow = false) {
  const [kind, key] = [id.slice(0, (id.indexOf(':') + 1 || id.length + 1) - 1), id.slice(id.indexOf(':') + 1)];
  if (kind === 'agent') { const a = state.agents.find((x) => x.id === id); return a ? agent(a, narrow) : null; }
  if (kind === 'landing') return landing(state.landing, narrow);
  if (kind === 'station') return station(state.stations.find((x) => x.id === id), narrow);
  if (kind === 'needs') return needs(state, narrow);
  if (kind === 'task') {
    const open = state.tasks.find((t) => t.id === id), done = finished?.get(key);
    if (open) return { head: key, text: '', tone: open.stopped ? 'bad' : null };
    return done ? { head: key, text: 'done' } : null;
  }
  if (kind === 'way') { const w = flows.find((x) => x.id === id);
    return { head: w ? number(w.count) : '0', text: 'in the last hour', tone: w?.back ? 'still' : null }; }
  if (kind === 'day') { const d = finished?.days.find((x) => x.id === id);
    return d ? { head: d.name.replace(/^\w+day /, ''), text: `${number(d.count)} done` } : null; }
  if (kind === 'version') return { head: `Version ${key}`, text: '' };
  if (kind === 'done') return { head: number(state.done.count), text: 'done' };
  if (kind === 'project') {
    const p = state.others.find((x) => x.key === key);
    if (!p) return null;
    const bad = p.failed + p.stopped, wish = wishOf(p), rest = p.agents ? `${p.agents} at work` : bad ? '' : 'quiet';
    // two projects side by side have no room for more on a phone
    return { head: p.name, text: narrow ? wish : list(wish, rest), tone: bad ? 'bad' : p.needsYou ? 'wait' : null };
  }
  return null;
}
