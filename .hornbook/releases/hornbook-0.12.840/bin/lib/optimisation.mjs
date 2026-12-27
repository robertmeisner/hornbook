// The optimisation log's rules: folding its events into entries, the date rule, the weight and the flag. No I/O.
// The log is optimisation.jsonl at the ledger root, one JSON event per line, appended by hb task optimise.
export const LOG_FILE = 'optimisation.jsonl';
export const LOG_STATUSES = ['works', 'fails', 'unclear'];
export const DEFAULT_HALF_LIFE_DAYS = 7;
const FLAG_BELOW = 0.25;
const DAY_MS = 86400000;

const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);

export function isDay(text) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text ?? '')) return false;
  const t = dayMs(text);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === text;
}

// The UTC calendar day of a day (YYYY-MM-DD) or of an ISO time; throws when it is neither.
export function utcDay(text) {
  if (isDay(text)) return text;
  const t = Date.parse(text);
  if (!Number.isFinite(t)) throw new Error(`not a date or time: ${text}`);
  return new Date(t).toISOString().slice(0, 10);
}

export const validHalfLife = (value) => Number.isFinite(value) && value > 0;

// Duplicate check: case and runs of spaces do not count.
export const optionKey = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();

// The evidence line of an hb optimise review that could compare nothing (DH-3017). hb wrote such a line as a confirmation until
// it learned to say not measured, so those already in a log count as no review.
export const emptyReview = (text) => /^review \d{4}-\d{2}-\d{2}: first-pass rate n\/a; cycle time n\/a \(\d+ days each side\)$/.test(text);

// Folds the log's lines, in file order, into a Map of entries by id. Archived entries stay in the map with their reason.
export function replay(text) {
  const entries = new Map();
  for (const line of text.split('\n')) {
    if (!line) continue;
    const ev = JSON.parse(line);
    if (ev.event === 'add') {
      entries.set(ev.id, {
        id: ev.id, option: ev.option, effect: ev.effect, status: ev.status, rule: ev.rule ?? null,
        firstSeen: ev.date, lastConfirmed: ev.date, archived: null, evidence: [{ date: ev.date, actor: ev.actor, text: ev.evidence }],
      });
      continue;
    }
    const e = entries.get(ev.id);
    if (ev.event === 'confirm') {
      e.evidence.push({ date: ev.date, actor: ev.actor, text: ev.evidence });
      // A confirmation on or after the last one replaces the fields it gives; an earlier one, or a review
      // that measured nothing, stays as evidence and changes nothing else.
      if (ev.date >= e.lastConfirmed && !emptyReview(ev.evidence)) {
        e.lastConfirmed = ev.date;
        for (const k of ['status', 'effect', 'rule']) if (ev[k] !== undefined) e[k] = ev[k];
      }
    } else if (ev.event === 'archive') {
      e.archived = { date: ev.date, actor: ev.actor, reason: ev.reason };
    }
  }
  return entries;
}

// One more than the highest number any entry ever had, archived ones included, so an id is never reused.
export const nextId = (ids) => `O${Math.max(0, ...[...ids].map((id) => Number(id.slice(1)))) + 1}`;

// 0.5 ^ (days since the last confirmation / half-life), with the days counted in whole UTC days and never below 0.
export function weight(entry, now, halfLifeDays) {
  const days = Math.max(0, (dayMs(utcDay(now)) - dayMs(entry.lastConfirmed)) / DAY_MS);
  return 0.5 ** (days / halfLifeDays);
}

export const flagged = (w) => w < FLAG_BELOW;
