// How fast work starts and lands, from the ledger's receipts and the tasks' stages (DH-1757): hb brief's `flow` part.
// Pure counting in flowFacts and flowLines, so the pump, the next moves and hb ui reuse them (DH-1758-1760).

export const HISTORY = ['history', '--json', '--no-fetch'];
const LIST_ALL = ['list', '--all', '--json', '--no-fetch'];
const DAY = 24 * 3600 * 1000;
const DAYS = 3;
const OPEN = ['READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY'];

// Each task's first receipt of the given types (and that `keep` accepts), in ms.
function firsts(rows, types, keep = () => true) {
  const first = new Map();
  for (const r of rows) {
    const at = Date.parse(r.at);
    if (!types.includes(r.type) || !keep(r) || !Number.isFinite(at)) continue;
    if (!(first.get(r.task) <= at)) first.set(r.task, at);
  }
  return [...first.values()];
}

// The not-paused, non-parent tasks at VERIFY with the time each wait began, the longest wait first (DH-1933): a wait starts
// at the task's newest review, recheck or adjudication receipt, the approval that moves a built task to VERIFY; a task
// without one is left out, and so is one whose clone lacks the history that confirms its landing (historyFetch, DH-2740).
function verifyWaits(rows, tasks) {
  const waiting = new Set(tasks.filter((t) => t.stage === 'VERIFY' && t.condition !== 'PAUSED' && !t.children?.length && !t.historyFetch).map((t) => t.id));
  const newest = new Map();
  for (const r of rows) {
    const at = Date.parse(r.at);
    if (!waiting.has(r.task) || !['review', 'recheck', 'adjudication'].includes(r.type) || !Number.isFinite(at)) continue;
    if (!(newest.get(r.task) >= at)) newest.set(r.task, at);
  }
  return [...newest].sort((a, b) => a[1] - b[1]).map(([task, since]) => ({ task, since: new Date(since).toISOString() }));
}

// Counts per 24-hour window ending at now, newest first, with the 3-day total and the rounded rate per day.
function pace(times, end) {
  const windows = Array.from({ length: DAYS }, (_, i) => times.filter((t) => t <= end - i * DAY && t > end - (i + 1) * DAY).length);
  const total = windows.reduce((a, b) => a + b, 0);
  return { perDay: Math.round(total / DAYS), total, windows };
}

// Started: a task's first claim; landed: its first verify or direct receipt, so a task counts once.
export function flowFacts(historyRows, tasks, now) {
  const end = Date.parse(now);
  if (!Number.isFinite(end)) throw new Error(`flow: not a time: ${now}`);
  const started = pace(firsts(historyRows, ['claim']), end);
  const landed = pace(firsts(historyRows, ['verify', 'direct']), end);
  const stages = Object.fromEntries(OPEN.map((s) => [s, tasks.filter((t) => t.stage === s).length]));
  const open = OPEN.reduce((n, s) => n + stages[s], 0);
  const verify = stages.VERIFY;
  const behind = landed.windows[0] < started.windows[0];
  const bottleneck = behind && landed.windows[1] < started.windows[1] && verify > landed.perDay;
  const waits = verifyWaits(historyRows, tasks);
  const [which, rate] = landed.perDay <= started.perDay ? ['landed', landed] : ['started', started];
  const estimate = open === 0 ? { none: 'no open tasks' }
    : rate.perDay === 0 ? { none: rate.total === 0 ? `nothing ${which} in ${DAYS} days` : `${which} under 1/day` }
    : { days: Math.ceil(open / rate.perDay), ...(open < rate.perDay ? { hours: Math.ceil((open * 24) / rate.perDay) } : {}), open, perDay: rate.perDay, rate: which };
  return { days: DAYS, now, started, landed, stages, open, verify, behind, bottleneck, estimate, oldestVerify: waits[0] ?? null, verifyWaits: waits };
}

// DH-2196: the receipt that moves a task on from each in-flight stage; VERIFY's is flowFacts' landed.
const LEAVES = {
  REFINING: [['po-decision'], (r) => r.outcome === 'approve'],
  READY: [['claim']],
  IMPLEMENTING: [['run']],
  REVIEW: [['review', 'recheck'], (r) => r.type === 'review' || r.subject === 'code'],
  VERIFY: [['verify', 'direct']],
  ACCEPTANCE: [['owner-decision']],
};

// The stage where work piles up, `{ stage, note }`, or null: of the stages holding at least 3 waiting tasks (not paused,
// no children) and more than a day of them at the pace tasks left the stage in the last 3 days, VERIFY when flowFacts
// names landing the bottleneck, else the most days, then the most waiting, then the later stage.
export function pileUp(historyRows, tasks, now) {
  const facts = flowFacts(historyRows, tasks, now);
  const end = Date.parse(now);
  const piles = Object.entries(LEAVES).map(([stage, [types, keep]], order) => {
    const waiting = tasks.filter((t) => t.stage === stage && t.condition !== 'PAUSED' && !t.children?.length).length;
    const left = pace(firsts(historyRows, types, keep), end).total;
    return { stage, order, waiting, left, days: left ? (waiting * DAYS) / left : Infinity };
  }).filter((p) => p.waiting >= 3 && p.days > 1);
  const verify = facts.bottleneck && piles.find((p) => p.stage === 'VERIFY');
  const top = verify || piles.sort((a, b) => b.days - a.days || b.waiting - a.waiting || b.order - a.order)[0];
  if (!top) return null;
  return { stage: top.stage, note: `${top.waiting} waiting, ${top.left ? `about ${Math.ceil(top.days)} days at this pace` : `none moved on in ${DAYS} days`}` };
}

// The project's ledger history at the page's revision, the read hb ui makes.
export const ledgerHistory = (p) => ['history', '--ref', p.ledger, '--no-fetch'];

export function flowLines(f) {
  const [n, unit] = f.estimate.hours ? [f.estimate.hours, 'hour'] : [f.estimate.days, 'day'];
  const why = f.estimate.none === 'no open tasks' ? 'no tasks from READY through VERIFY' : f.estimate.none;
  const estimate = why ? `none (${why})`
    : `about ${n} ${unit}${n === 1 ? '' : 's'} for ${f.estimate.open} open task${f.estimate.open === 1 ? '' : 's'} at ${f.estimate.perDay}/day`;
  const warning = f.behind ? `; last 24 hours: ${f.landed.windows[0]} landed, ${f.started.windows[0]} started, landing is behind` : '';
  return [`flow (last ${f.days} days): started ${f.started.perDay}/day, landed ${f.landed.perDay}/day; VERIFY ${f.verify}${warning}; estimate: ${estimate}`,
    ...(f.bottleneck ? [`bottleneck: landing (fewer landed than started 2 days running, VERIFY ${f.verify}); land bigger batches (pump.lane in hornbook.json) or start fewer builds (hb pump --builds)`] : [])];
}

// The brief's part: both reads through the given reader, or why they cannot be read.
export function flowPart(read, now) {
  try {
    return flowFacts(read(HISTORY)?.history ?? [], read(LIST_ALL)?.tasks ?? [], now);
  } catch (e) {
    return { unavailable: String(e?.message ?? 'unknown error').split('\n')[0] };
  }
}
