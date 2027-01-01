// DH-2978: the paused and held tasks that have waited a week without anybody checking that the reason still holds. A
// reason can end unseen, so hb brief asks for a check; hb itself never judges a reason and lifts nothing.
import { pausesOf } from './stage-since.mjs';
import { CLOSED, countedReceipts, ended } from './state.mjs';

const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const KINDS = { pause: 'paused', 'groom-hold': 'held from grooming', 'start-hold': 'held from starting' };
const time = (r) => Date.parse(r.at);
export const ageText = (days) => `${days} day${days === 1 ? '' : 's'}`;

// When a finished task ended, a parent with the last of its children; null while it is open or when no receipt shows it.
function endOf(model, id) {
  const children = model.children.get(id);
  if (children) {
    const ends = children.map((c) => endOf(model, c));
    return ends.includes(null) ? null : Math.max(...ends);
  }
  if (!model.tasks.has(id)) return null;
  const { stage, stageSince } = model.derived(id);
  // The store of finished tasks (brief-ended.mjs) keeps no closure, so its time comes from the receipts.
  const at = stage === CLOSED ? countedReceipts(model, id).closed?.at : stage === 'DONE' ? stageSince : null;
  return at ? Date.parse(at) : null;
}

// The holds of one type that make up the hold in force, oldest first. A hold ends when it is cleared, or with the task it
// was to last until.
function holdsOf(model, valid, type) {
  let holds = [];
  for (const r of valid.filter((x) => x.type === type)) {
    const until = holds.at(-1)?.until;
    const end = until ? endOf(model, until) : null;
    if (r.cleared || (end !== null && end <= time(r))) holds = [];
    if (!r.cleared) holds.push(r);
  }
  return holds;
}

// The list, the longest wait first: { task, title, days, since, check, waits: [{ kind, since, days, reason, until?, ended }] }.
// `reason` is the newest one written, null when none is; `ended` says what to do when it no longer holds, for a pause
// resumeText(id). The week counts from the start of the wait, a newer reason or the last recorded check.
export function longWaits(model, tasks, resumeText) {
  const now = Date.parse(model.now);
  return tasks.flatMap(({ id, meta }) => {
    const d = model.derived(id);
    if (ended(d.stage) || !(d.paused || d.groomHold || d.startHold)) return [];
    const { valid } = countedReceipts(model, id);
    let looked = Math.max(0, ...valid.filter((r) => r.type === 'still-waits').map(time));
    const wait = (kind, records, end) => {
      const written = records.findLast((r) => typeof r.reason === 'string' && r.reason.trim());
      looked = Math.max(looked, time(records[0]), written ? time(written) : 0);
      return { kind, since: records[0].at, days: Math.floor((now - time(records[0])) / DAY), reason: written?.reason ?? null, ...(records.at(-1).until && { until: records.at(-1).until }), ended: end };
    };
    // A hold is neither set nor cleared while the task is paused.
    const clear = (type) => `clear the hold${d.paused ? ' once the task is resumed' : ''}: hb task ${type} ${id} --clear --reason "<why it may go on>" --as <coordinator or PO>`;
    const waits = [
      ...(d.paused ? [wait('pause', pausesOf(valid), resumeText(id))] : []),
      ...(d.groomHold ? [wait('groom-hold', holdsOf(model, valid, 'groom-hold'), clear('groom-hold'))] : []),
      ...(d.startHold ? [wait('start-hold', holdsOf(model, valid, 'start-hold'), clear('start-hold'))] : []),
    ];
    if (now - looked < WEEK) return [];
    const { since, days } = waits.reduce((a, b) => (time({ at: b.since }) < time({ at: a.since }) ? b : a));
    return [{ task: id, title: meta.title, days, since, check: `hb task still-waits ${id} --reason "<one sentence>" --as <coordinator or PO>`, waits }];
  }).sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
}

// One entry of the list as the brief prints it.
export const longWaitLines = (w) => [
  `${w.task} ${w.title}: ${w.waits.map((x) => `${KINDS[x.kind]}${x.until ? ` until ${x.until} is DONE` : ''} for ${ageText(x.days)}, since ${x.since.slice(0, 10)}: ${x.reason?.replace(/\s+/g, ' ').trim() ?? 'no reason is written down'}`).join('; ')}`,
  `  does it still hold? If so: ${w.check}`,
  ...w.waits.map((x) => `  if not, ${x.ended}`),
];
