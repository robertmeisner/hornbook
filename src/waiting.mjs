// hb watch: sleeps until something new waits for the coordinator, prints it and exits, so a host that wakes on a finished
// background command wakes the coordinator. Read only: it uses the brief's readers, never brief() or its snapshot.
import { activeRow, backlogOf, defaultArchon, elapsed, runList, toRecordOf } from './brief.mjs';
import { runRoute } from './archon.mjs';
import { laneWaiting } from './lane.mjs';
import { parkSuffix, readParks } from './run-park.mjs';

const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];
const FETCH_EVERY_MS = 5 * 60000;
const IN_FLIGHT = new Set(['running', 'pending', 'paused', 'paused at a decision']);
const PAUSED = new Set(['paused', 'paused at a decision']);

// The decision and runs items of a waiting read: one per paused run at a decision wait ({ r, row }: its Archon row and
// activeRow result) and per toRecordOf entry of kind run or adjudication. `id` is the short ID, `run` the full one.
export function waitingItemsOf({ decisions = [], entries = [] }) {
  const items = decisions.map(({ r, row }) => ({ part: 'decisions', kind: 'decision', id: row.id, run: String(r.id), stage: `${row.workflow} ${row.task ?? '-'}`, since: row.since, action: row.next }));
  for (const e of entries) {
    if (e.kind === 'run' || e.kind === 'adjudication') {
      items.push({ part: 'runs', kind: e.kind, id: String(e.run).slice(0, 8), run: String(e.run), stage: `${e.status} ${e.workflow} ${e.task ?? '-'}`, since: e.since, action: e.action });
    }
  }
  return items;
}

// What waits for the coordinator now, by part: { items: [{ part, kind, id, run, stage, since, action }], unavailable: { part: reason } }.
// A part that cannot be read gives no items, so its items are never compared with a baseline that lacked them.
export function readWaiting(project, { fetch = false, now = new Date().toISOString() } = {}) {
  const decisions = [], unavailable = {};
  let listing = null, client = null, entries = [];
  try { client = defaultArchon(project, 1000); listing = runList(client); } catch (e) { unavailable.decisions = `Archon runs: ${firstLine(e.message)}`; }
  for (const r of listing ?? []) {
    if (r.status !== 'paused') continue;
    const row = activeRow(r, now, client);
    if (row.decision) decisions.push({ r, row });
  }
  try {
    if (!listing) throw new Error(unavailable.decisions);
    const route = runRoute(project);
    const backlog = backlogOf(project, { fetch, now });
    const read = toRecordOf({ project, listing, backlog, client, route });
    entries = Array.isArray(read) ? read : read.entries;
    if (!Array.isArray(read)) unavailable.runsPartly = read.unavailable.join('; ');
  } catch (e) { unavailable.runs = firstLine(e.message); }
  const items = waitingItemsOf({ decisions, entries });
  items.push(...readLane(project, unavailable));
  return { items, unavailable };
}

// The lane's stage and its refused landings as waiting items; an unreadable lane sets unavailable.lane and gives none.
function readLane(project, unavailable) {
  const items = [];
  try {
    const { lane, refused } = laneWaiting(project);
    if (lane) items.push({ part: 'lane', kind: 'lane', id: lane.id, stage: lane.stage, since: lane.since, action: lane.next });
    for (const r of refused) items.push({ part: 'lane', kind: 'landing', id: r.task ?? '-', stage: `[${r.code ?? 'unknown'}] ${r.kind ?? 'unknown'}`, since: r.since, action: `journal ${r.file}` });
  } catch (e) { unavailable.lane = `lane: ${firstLine(e.message)}`; return []; }
  return items;
}

// Every run of the project with its state (its Archon status, `paused at a decision` at a hornbook-task decision wait,
// or `stale` for a running run whose process is gone, with `why`) and next command, and the lane's items:
// { runs: [{ id, workflow, task, state, next, why? }], lane, unavailable }.
export function readInFlight(project, { now = new Date().toISOString(), client } = {}) {
  const runs = [], unavailable = {};
  try {
    const archon = client ?? defaultArchon(project, 1000);
    for (const r of runList(archon)) {
      const row = activeRow(r, now, archon);
      const dead = r.status === 'running' && row.stale;
      const state = row.decision ? 'paused at a decision' : dead ? 'stale' : r.status;
      const next = row.decision || dead ? row.next : ['completed', 'failed', 'cancelled'].includes(state) ? `hb run --check ${r.id} --as <you>`
        : state === 'running' || state === 'pending' ? 'hb watch --all --as <you>' : 'hb brief --as <you>';
      runs.push({ id: String(r.id), workflow: row.workflow, task: row.task, state, next, ...(dead && { why: row.why }) });
    }
  } catch (e) { unavailable.runs = `Archon runs: ${firstLine(e.message)}`; }
  return { runs, lane: readLane(project, unavailable), unavailable };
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

// Reads a baseline, then polls every everySeconds: says one CHANGED: line per run whose state changed since its last
// known state (a run first seen after the baseline was `new`) and lane items as plain watch's NEEDS COORDINATOR lines.
// At the first read it also says one PENDING: line per runs or decisions item of a waiting read (what already waits) and
// per run read as `stale` (shown as running, its process gone), which is not waited on and is named in the RESULT: line.
// Returns 0 after the first read, the baseline included, whose run list holds no run in flight, or after maxMinutes,
// and always ends with one RESULT: line from a final waiting read (the first one when the watch ends at once).
// An unreadable run list keeps the last known states and never counts as ended. Reads only local state and Archon.
// A parked run (DH-1588) gets one PARKED: line per park the first time it is read while the run is paused; a parked plain
// paused run is no longer in flight, and a parked decision wait keeps its PENDING line with the park named.
export async function watchAll(project, {
  actor = '<you>', maxMinutes = 30, everySeconds = 60, read = readInFlight, waiting = (p, o) => readWaiting(p, { ...o, fetch: false }),
  parks: readPark = readParks,
  say = console.log, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = () => new Date().toISOString(),
} = {}) {
  const states = new Map(), knownLane = new Set(), said = new Set(), info = new Map(), knownParks = new Set();
  let parks = new Map();
  let first = true, runsDown = false, laneDown = new Set();
  const unread = (unavailable) => {
    for (const reason of Object.values(unavailable)) {
      if (!said.has(reason)) { said.add(reason); say(`unavailable: ${reason}`); }
    }
  };
  const forYou = (action) => String(action).replaceAll('<you>', actor);
  // The current park of a run: its newest park line, while the run's last known state is paused.
  const parkOf = (id) => (PAUSED.has(states.get(id)) ? parks.get(id) : undefined);
  const waits = (id, s) => IN_FLIGHT.has(s) && !(s === 'paused' && parkOf(id));
  const take = () => {
    const { runs = [], lane = [], unavailable = {} } = read(project, { now: now() });
    unread(unavailable);
    runsDown = 'runs' in unavailable;
    if (!runsDown) {
      for (const r of runs) {
        const old = states.get(r.id) ?? (first ? null : 'new');
        if (old !== null && old !== r.state) say(`CHANGED: run ${r.id} ${r.workflow ?? '-'} ${r.task ?? '-'}: ${old} -> ${r.state}: ${forYou(r.next)}`);
        states.set(r.id, r.state);
        info.set(r.id, r);
      }
    }
    // Unparseable park lines are skipped and named once; the parks read keep the last known ones while it cannot be read.
    try {
      const got = readPark(project);
      for (const reason of got.unavailable ?? []) unread({ parks: reason });
      parks = got.parks;
    } catch (e) { unread({ parks: `run parks: ${String(e.message).split('\n')[0]}` }); }
    for (const [id, p] of parks) {
      const key = `${id} ${p.by} ${p.at}`;
      if (!parkOf(id) || knownParks.has(key)) continue;
      knownParks.add(key);
      const r = info.get(id) ?? {};
      say(`PARKED: run ${id} ${r.workflow ?? '-'} ${r.task ?? '-'} by ${p.by} since ${p.at}: ${p.reason}`);
    }
    // A lane read again after being unavailable joins the baseline, as in plain watch.
    for (const i of lane) {
      if (!first && !laneDown.has('lane') && !knownLane.has(keyOf(i))) say(`NEEDS COORDINATOR: ${i.kind} ${i.id} ${i.stage}, waiting ${elapsed(i.since, now()) ?? 'unknown'}: ${forYou(i.action)}`);
      knownLane.add(keyOf(i));
    }
    laneDown = new Set(Object.keys(unavailable));
    first = false;
    return runsDown || [...states].some(([id, s]) => waits(id, s));
  };
  // A waiting read's runs and decisions items, its unavailable reasons said once.
  const pending = () => {
    const { items = [], unavailable = {} } = waiting(project, { now: now() });
    unread(unavailable);
    return { items: items.filter((i) => i.part === 'runs' || i.part === 'decisions'), unavailable };
  };
  // The last line: unreadable, then needs-coordinator, then active (only at --max), then settled, naming parked runs.
  const result = ({ items, unavailable }, atMax) => {
    const inFlight = [...states].filter(([id, s]) => waits(id, s)).map(([id]) => id);
    const parked = [...states.keys()].filter((id) => parkOf(id)).length;
    const need = new Set([...items.map((i) => i.run), ...[...states].filter(([, s]) => s === 'stale').map(([id]) => id)]);
    if (runsDown || ['runs', 'runsPartly', 'decisions'].some((p) => p in unavailable)) say('RESULT: unreadable');
    else if (need.size) say(`RESULT: needs-coordinator ${[...need].join(' ')}`);
    else if (atMax && inFlight.length) say(`RESULT: active ${inFlight.join(' ')}`);
    else say(parked ? `RESULT: settled ${parked} parked` : 'RESULT: settled');
    return 0;
  };
  const going = take();
  for (const [id, r] of info) if (r.state === 'stale') say(`PENDING: run ${id} ${r.workflow ?? '-'} ${r.task ?? '-'} stale: ${r.why}; next: ${forYou(r.next)}`);
  const attach = pending();
  for (const i of attach.items) {
    const park = parkOf(i.run);
    say(`PENDING: ${i.kind} ${i.run} ${i.stage}, waiting ${elapsed(i.since, now()) ?? 'unknown'}: ${forYou(i.action)}${park ? ` (${parkSuffix(park)})` : ''}`);
  }
  if (!going) { say('hb watch --all: nothing in flight'); return result(attach, false); }
  const limit = maxMinutes * 60000, step = everySeconds * 1000, started = Date.now();
  for (let waited = 0; waited < limit && Date.now() - started < limit;) {
    await sleep(Math.min(step, limit - waited));
    waited += step;
    if (!take()) { say('hb watch --all: nothing in flight'); return result(pending(), false); }
  }
  say(runsDown ? `hb watch --all: run list unavailable after ${maxMinutes} minutes` : `hb watch --all: still in flight after ${maxMinutes} minutes`);
  return result(pending(), true);
}
