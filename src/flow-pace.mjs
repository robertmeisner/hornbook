// How fast work starts and lands, from the ledger's receipts and the tasks' stages (DH-1757): hb brief's `flow` part.
// Pure counting in flowFacts and flowLines, so the pump, the next moves and the overview reuse them (DH-1758-1760).

export const HISTORY = ['history', '--json', '--no-fetch'];
const LIST_ALL = ['list', '--all', '--json', '--no-fetch'];
const DAY = 24 * 3600 * 1000;
const DAYS = 3;
const OPEN = ['READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY'];

// Each task's first receipt of the given types, in ms.
function firsts(rows, types) {
  const first = new Map();
  for (const r of rows) {
    const at = Date.parse(r.at);
    if (!types.includes(r.type) || !Number.isFinite(at)) continue;
    if (!(first.get(r.task) <= at)) first.set(r.task, at);
  }
  return [...first.values()];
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
  const [which, rate] = landed.perDay <= started.perDay ? ['landed', landed] : ['started', started];
  const estimate = open === 0 ? { none: 'no open tasks' }
    : rate.perDay === 0 ? { none: rate.total === 0 ? `nothing ${which} in ${DAYS} days` : `${which} under 1/day` }
    : { days: Math.ceil(open / rate.perDay), ...(open < rate.perDay ? { hours: Math.ceil((open * 24) / rate.perDay) } : {}), open, perDay: rate.perDay, rate: which };
  return { days: DAYS, now, started, landed, stages, open, verify, behind, bottleneck, estimate };
}

export function flowLines(f) {
  const [n, unit] = f.estimate.hours ? [f.estimate.hours, 'hour'] : [f.estimate.days, 'day'];
  const estimate = f.estimate.none ? `none (${f.estimate.none})`
    : `about ${n} ${unit}${n === 1 ? '' : 's'} for ${f.estimate.open} open task${f.estimate.open === 1 ? '' : 's'} at ${f.estimate.perDay}/day`;
  return [`flow (last ${f.days} days): started ${f.started.perDay}/day, landed ${f.landed.perDay}/day; VERIFY ${f.verify}${f.behind ? ', landing behind starts' : ''}; estimate: ${estimate}`,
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
