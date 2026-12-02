// hb watch: sleeps until something new waits for the coordinator, prints it and exits, so a host that wakes on a finished
// background command wakes the coordinator. Read only: it uses the brief's readers, never brief() or its snapshot.
import { activeRow, backlogOf, defaultArchon, elapsed, runList, toRecordOf } from './brief.mjs';
import { runRoute } from './archon.mjs';
import { laneWaiting } from './lane.mjs';

const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];
const FETCH_EVERY_MS = 5 * 60000;

// What waits for the coordinator now, by part: { items: [{ part, kind, id, stage, since, action }], unavailable: { part: reason } }.
// A part that cannot be read gives no items, so its items are never compared with a baseline that lacked them.
export function readWaiting(project, { fetch = false, now = new Date().toISOString() } = {}) {
  const items = [], unavailable = {};
  let listing = null, client = null;
  try { client = defaultArchon(project, 1000); listing = runList(client); } catch (e) { unavailable.decisions = `Archon runs: ${firstLine(e.message)}`; }
  for (const r of listing ?? []) {
    if (r.status !== 'paused') continue;
    const row = activeRow(r, now, client);
    if (row.decision) items.push({ part: 'decisions', kind: 'decision', id: row.id, stage: `${row.workflow} ${row.task ?? '-'}`, since: row.since, action: row.next });
  }
  try {
    if (!listing) throw new Error(unavailable.decisions);
    const route = runRoute(project);
    const backlog = backlogOf(project, { fetch, now });
    const read = toRecordOf({ project, listing, backlog, client, route });
    const entries = Array.isArray(read) ? read : read.entries;
    for (const e of entries) {
      if (e.kind === 'run' || e.kind === 'adjudication') {
        items.push({ part: 'runs', kind: e.kind, id: String(e.run).slice(0, 8), stage: `${e.status} ${e.workflow} ${e.task ?? '-'}`, since: e.since, action: e.action });
      }
    }
    if (!Array.isArray(read)) unavailable.runsPartly = read.unavailable.join('; ');
  } catch (e) { unavailable.runs = firstLine(e.message); }
  try {
    const { lane, refused } = laneWaiting(project);
    if (lane) items.push({ part: 'lane', kind: 'lane', id: lane.id, stage: lane.stage, since: lane.since, action: lane.next });
    for (const r of refused) items.push({ part: 'lane', kind: 'landing', id: r.task ?? '-', stage: `[${r.code ?? 'unknown'}] ${r.kind ?? 'unknown'}`, since: r.since, action: `journal ${r.file}` });
  } catch (e) { unavailable.lane = `lane: ${firstLine(e.message)}`; }
  return { items, unavailable };
}

// A lane's key holds its stage, so a stage change is a new item.
const keyOf = (i) => `${i.kind} ${i.id}${i.kind === 'lane' ? ` ${i.stage}` : ''}`;

// Reads a baseline, then polls every everySeconds until an item whose key the baseline lacks: prints each such item of
// that read as a NEEDS COORDINATOR line and returns 0. Returns 0 after maxMinutes with nothing new. The baseline read
// and one read every 5 minutes fetch the backlog's remote; the others read local state.
export async function watch(project, {
  actor = '<you>', maxMinutes = 30, everySeconds = 60, read = readWaiting, say = console.log,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = () => new Date().toISOString(),
} = {}) {
  const known = new Set(), said = new Set();
  // The parts the last read could not read: their items in this read were waiting before, so they join the baseline.
  let down = new Set();
  const take = (fetch) => {
    const { items, unavailable = {} } = read(project, { fetch, now: now() });
    for (const reason of Object.values(unavailable)) {
      if (!said.has(reason)) { said.add(reason); say(`unavailable: ${reason}`); }
    }
    const out = items.filter((i) => !down.has(i.part ?? i.kind) && !known.has(keyOf(i)));
    for (const i of items) known.add(keyOf(i));
    down = new Set(Object.keys(unavailable));
    return out;
  };
  take(true);
  // The time slept counts, and so does the clock, so slow reads never stretch the wait past maxMinutes.
  const limit = maxMinutes * 60000, step = everySeconds * 1000, started = Date.now();
  for (let waited = 0, sinceFetch = 0; waited < limit && Date.now() - started < limit;) {
    await sleep(Math.min(step, limit - waited));
    waited += step; sinceFetch += step;
    const fetch = sinceFetch >= FETCH_EVERY_MS;
    if (fetch) sinceFetch = 0;
    const found = take(fetch);
    if (found.length) {
      for (const i of found) say(`NEEDS COORDINATOR: ${i.kind} ${i.id} ${i.stage}, waiting ${elapsed(i.since, now()) ?? 'unknown'}: ${String(i.action).replaceAll('<you>', actor)}`);
      return 0;
    }
  }
  say(`hb watch: nothing new in ${maxMinutes} minutes`);
  return 0;
}
