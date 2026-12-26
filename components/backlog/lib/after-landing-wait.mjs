// DH-2359: an unticked after-landing line whose check sets a time after the landing ("after 24 hours", "two days later",
// "the first seven-day window") holds a task's accept step until that time has passed since the task reached ACCEPTANCE.
// Any other length of time in the check ("two minutes shorter", "in under an hour") is no wait (DH-2848), and neither is
// one in the words before the line's own `Check:` (DH-2990). Pure: it reads only the items and times it is given
// (task.mjs passes the counted verify receipt's time and model.now).

const WORDS = ['a', 'an', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen'];
const UNIT_MS = { minute: 60e3, hour: 3600e3, day: 86400e3, week: 7 * 86400e3 };
const NUM = `(\\d+|${WORDS.join('|')})`;
const UNIT = '(minute|hour|day|week)s?\\b';
// The wordings that set a time after the landing, each giving a number and a unit.
const WAITS = [
  `\\bafter (?:at least )?${NUM}[ -]${UNIT}`,
  // "the first week" and "the next day" give no number and mean one. "A task of the first week" names data (DH-2937).
  `(?<!\\btask of the )\\b(?:first|next) (?:${NUM}[ -])?${UNIT}`,
  // Not the "5 hours" of "1.5 hours later", and not a limit such as "within 4 minutes after the landing".
  `(?<!\\d[.,/]|\\bwithin )\\b${NUM}[ -]${UNIT} (?:later|after (?:the |its )?landing)\\b`,
].map((source) => new RegExp(source, 'gi'));
const count = (n) => (/^\d+$/.test(n) ? Number(n) : Math.max(1, WORDS.indexOf(n) - 1));

// The longest wait a text names, as { period, ms }, or null.
export function periodOf(text) {
  let best = null;
  for (const [, num = 'one', unit] of WAITS.flatMap((wait) => [...String(text).matchAll(wait)])) {
    const n = count(num.toLowerCase());
    const u = unit.toLowerCase();
    const ms = n * UNIT_MS[u];
    if (ms > 0 && (!best || ms > best.ms)) best = { period: `${num.toLowerCase()} ${u}${n === 1 ? '' : 's'}`, ms };
  }
  return best;
}

const MARK = 'after-landing:';
const CHECK = 'Check:';

// DH-2984: the text of a line's check after the landing, or null when the line has none. The marker counts where it opens
// the line or directly follows the line's own `Check:`, its first one outside quoted code; anywhere else it is prose.
export function markedCheck(text) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim();
  const own = line.replace(/`[^`]*`/g, (code) => ' '.repeat(code.length)).indexOf(CHECK);
  const rest = line.startsWith(MARK) || own < 0 ? line : line.slice(own + CHECK.length).trim();
  return rest.startsWith(MARK) ? rest.slice(MARK.length).trim() : null;
}

// The marked lines not ticked yet, each { line: '#n' | 'DoD #n', text: its check, period: what periodOf reads in that check }.
const marked = ({ acceptance = [], dod = [] }) => [['#', acceptance], ['DoD #', dod]].flatMap(([prefix, items]) => items.flatMap((item, i) => {
  const text = item.checked ? null : markedCheck(item.text);
  return text === null ? [] : [{ line: `${prefix}${i + 1}`, text, period: periodOf(text) }];
}));

// The after-landing line still waiting at `now`, the one whose wait ends last: { line: '#n' | 'DoD #n', period, until },
// or null when no unticked after-landing line names a period still running or the start time is unknown.
export function afterLandingWait(sections, since, now) {
  const start = Date.parse(since ?? '');
  const at = Date.parse(now ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(at)) return null;
  let wait = null;
  for (const { line, period } of marked(sections)) {
    const end = period && start + period.ms;
    if (end > at && (!wait || end > wait.end)) wait = { line, period: period.period, end };
  }
  return wait && { line: wait.line, period: wait.period, until: new Date(wait.end).toISOString() };
}

// DH-2984: the check a delivered task waits for: the wait above while it runs, else the first marked line that names no
// time, as { line, text }, because hb cannot know whether that one can be made already. Null: an ordinary acceptance.
export function openCheck(sections, since, now) {
  const wait = afterLandingWait(sections, since, now);
  if (wait) return wait;
  const { line, text } = marked(sections).find((m) => !m.period) ?? {};
  return line ? { line, text } : null;
}

// The words hb's next step and brief use for a wait.
export const waitText = (w) => `after-landing ${w.line} names ${w.period}; it can be made after ${w.until}`;

// The words the reports and the panel use for what openCheck gives; `when` writes a time for people, in UTC.
export const checkText = ({ line, text, until }, when = (iso) => iso.slice(0, 16).replace('T', ' ')) => (until
  ? `waits until ${when(until)} UTC for its check after landing (${line})`
  : `waits for its check after landing (${line})${text ? `: ${text}` : ''}`);
