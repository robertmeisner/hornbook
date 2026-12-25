// DH-2359: an unticked after-landing line that sets a time after the landing ("after 24 hours", "two days later", "the
// first seven-day window") holds a task's accept step until that time has passed since the task reached ACCEPTANCE. Any
// other length of time in the line ("two minutes shorter", "in under an hour") is no wait (DH-2848). Pure: it reads only
// the items and times it is given (stepView in task.mjs passes the counted verify receipt's time and model.now).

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

// The longest wait one line names, as { period, ms }, or null.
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

// The after-landing line still waiting at `now`, the one whose wait ends last: { line: '#n' | 'DoD #n', period, until },
// or null when no unticked after-landing line names a period still running or the start time is unknown.
export function afterLandingWait({ acceptance = [], dod = [] }, since, now) {
  const start = Date.parse(since ?? '');
  const at = Date.parse(now ?? '');
  if (!Number.isFinite(start) || !Number.isFinite(at)) return null;
  let wait = null;
  for (const [prefix, items] of [['#', acceptance], ['DoD #', dod]]) {
    items.forEach((item, i) => {
      if (item.checked || !String(item.text).trim().startsWith('after-landing:')) return;
      const p = periodOf(item.text);
      const end = p && start + p.ms;
      if (end > at && (!wait || end > wait.end)) wait = { line: `${prefix}${i + 1}`, period: p.period, end };
    });
  }
  return wait && { line: wait.line, period: wait.period, until: new Date(wait.end).toISOString() };
}

// The words hb's next step and brief use for a wait.
export const waitText = (w) => `after-landing ${w.line} names ${w.period}; it can be made after ${w.until}`;
