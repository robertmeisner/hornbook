// hb watch: sleeps until something new waits for the coordinator, prints it and exits, so a host that wakes on a finished
// background command wakes the coordinator. Read only: it uses the brief's readers, never brief() or its snapshot.
import { activeRow, defaultArchon, elapsed, finishedRunsLine, runList, toRecordOf, watchBacklog } from './brief.mjs';
import os from 'node:os';
import path from 'node:path';
import { currentWorkflow } from './names.mjs';
import { readJson } from './util.mjs';
import { INTEGRATE, REFUSALS, journalFiles } from './integrate.mjs';
import { runRoute } from './task-branch.mjs';
import { recordLockHolder } from './verdict-recording.mjs';
import { laneWaiting } from './lane.mjs';
import { classifyPump, probePump, readStatusFile } from './pump-monitor.mjs';
import { parkSuffix, readParks } from './run-park.mjs';

const firstLine = (message) => String(message ?? 'unknown error').split('\n')[0];
const FETCH_EVERY_MS = 5 * 60000;
const IN_FLIGHT = new Set(['running', 'pending', 'paused', 'paused at a decision']);
const pendingHost = 'completion pending (ownership unconfirmed)';
const hostStates = new Set([pendingHost, 'recording', 'verifying']);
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
// `leftOut` is the toRecordOf entry that counts the ended runs of DONE or CLOSED tasks, which wait for nobody and give no
// item (DH-2964); undefined when there are none.
// A part that cannot be read gives no items, so its items are never compared with a baseline that lacked them.
export function readWaiting(project, { fetch = false, tracked, now = new Date().toISOString(), client } = {}) {
  const decisions = [], unavailable = {};
  let listing = null, entries = [], ready = [], leftOut;
  try { client ??= defaultArchon(project, 1000); listing = runList(client); } catch (e) { unavailable.decisions = `Archon runs: ${firstLine(e.message)}`; }
  for (const r of listing ?? []) {
    if (r.status !== 'paused') continue;
    const row = activeRow(r, now, client);
    if (row.decision) decisions.push({ r, row });
  }
  try {
    if (!listing) throw new Error(unavailable.decisions);
    const route = runRoute(project);
    const { backlog, finished } = watchBacklog(project, { fetch, now });
    ready = backlog.plan?.parallel ?? [];
    const read = toRecordOf({ project, listing, backlog, client, route, finished });
    entries = Array.isArray(read) ? read : read.entries;
    leftOut = entries.find((e) => e.kind === 'finished-task-runs');
    if (!Array.isArray(read)) unavailable.runsPartly = read.unavailable.join('; ');
  } catch (e) { unavailable.runs = firstLine(e.message); }
  const items = waitingItemsOf({ decisions, entries });
  const index = tracked && new Map();
  items.push(...readLane(project, unavailable, index));
  const integrations = tracked && listing ? integrationRows(project, listing, index, tracked, now) : [];
  return { items, unavailable, ready, leftOut, ...(tracked && { integrations }) };
}

// The lane's stage and its refused landings as waiting items; an unreadable lane sets unavailable.lane and gives none.
function readLane(project, unavailable, index) {
  const items = [];
  try {
    const files = index && journalFiles(project);
    const { lane, refused } = laneWaiting(project, files?.filter(x => x.j));
    if (files) {
      const open = new Set(refused.map(r => r.file));
      for (const { file, j } of files) {
        const superseded = j?.phase === 'refused' && !open.has(file);
        index.set(path.basename(file, '.json'), { file, j, superseded });
      }
    }
    if (lane) items.push({ part: 'lane', kind: 'lane', id: lane.id, stage: lane.stage, since: lane.since, action: lane.next });
    for (const r of refused) items.push({ part: 'lane', kind: 'landing', id: r.task ?? '-', stage: `[${r.code ?? 'unknown'}] ${r.kind ?? 'unknown'}`, since: r.since, action: `journal ${r.file}` });
  } catch (e) { unavailable.lane = `lane: ${firstLine(e.message)}`; return []; }
  return items;
}

// Reuse the lane scan. A terminal engine can precede both the record lock and host verification.
function integrationRows(project, listing, index, tracked, now, recording = id => recordLockHolder(project, id, { unknown: {} })) {
  const rows = [];
  const candidates = new Map();
  for (const r of listing) {
    if (currentWorkflow(r.workflow_name) === INTEGRATE && (index.has(r.id) || tracked.get(r.id)?.integration)) candidates.set(r.id, r);
  }
  for (const [id, old] of tracked) {
    if (old.integration && old.state !== 'done' && !candidates.has(id)) {
      candidates.set(id, { id, workflow_name: old.workflow, status: old.engine });
    }
  }
  for (const [id, r] of candidates) {
    const old = tracked.get(id);
    const row = activeRow(r, now);
    const task = row.task ?? old?.task;
    const entry = index.get(id);
    const matches = j => j?.v === 1 && j.run === id && j.task && (!task || task === j.task)
      && (!j.workflow || currentWorkflow(j.workflow) === INTEGRATE);
    let j = matches(entry?.j) ? entry.j : null;
    const base = { id, workflow: row.workflow, task: task ?? j?.task, integration: true, engine: r.status };
    const brief = 'hb brief --as <you>';
    const check = `hb run --check ${id} --as <you>`;
    const follow = row.stale || hostStates.has(old?.state) || old?.needsCoordinator || ['completed', 'failed', 'cancelled'].includes(r.status);
    let holder;
    if (follow && j && !['done', 'refused'].includes(j.phase)) {
      try { holder = recording(id); } catch { holder = {}; }
      // A waiter can finish between the lane scan and the lock probe.
      if (old?.confirmed && holder === null) {
        try {
          const latest = readJson(entry.file, null);
          j = matches(latest) ? latest : null;
        } catch { j = null; }
      }
    }
    if (j?.phase === 'done') {
      rows.push({ ...base, state: 'done', next: brief });
    } else if (j?.phase === 'refused') {
      const code = j.refusal?.code ?? 'unknown';
      if (code === 'closed' || entry.superseded) {
        rows.push({ ...base, state: code === 'closed' ? 'closed' : 'superseded', next: brief });
        continue;
      }
      const kind = j.refusal?.kind ?? REFUSALS[code];
      const next = kind === 'final' ? `when the task is at VERIFY with current facts, launch again with hb run ${INTEGRATE} --task ${j.task} --as <you>`
        : kind === 'retry' ? check : brief;
      rows.push({ ...base, state: `refused [${code}]`, next, needsCoordinator: true });
    } else if (holder?.host === os.hostname() && Number.isInteger(holder.pid) && holder.pid > 0 && holder.pid <= 0x7fffffff) {
      rows.push({ ...base, state: j.phase === 'prepared' ? 'verifying' : 'recording', confirmed: true, next: 'hb watch --all --as <you>' });
    } else if (row.stale && !holder && !old?.confirmed) {
      rows.push({ ...base, state: 'stale', why: row.why, next: row.next });
    } else if (j && old?.confirmed && holder === null) {
      rows.push({ ...base, state: 'interrupted', confirmed: true, needsCoordinator: true, next: row.stale ? row.next : check });
    } else if (follow) {
      rows.push({ ...base, state: pendingHost, confirmed: !!old?.confirmed, next: brief });
    } else if (j && r.status === 'running') {
      rows.push({ ...base, state: 'running', next: 'hb watch --all --as <you>' });
    }
  }
  return rows;
}

// Every run of the project with its state (its Archon status, `paused at a decision` at a hornbook-task decision wait,
// or `stale` for a running run whose process is gone, with `why`) and next command, and the lane's items:
// { runs: [{ id, workflow, task, state, next, why? }], lane, unavailable }.
export function readInFlight(project, { now = new Date().toISOString(), client, tracked = new Map(), recording } = {}) {
  const runs = new Map(), unavailable = {}, index = new Map();
  let listing;
  try {
    const archon = client ?? defaultArchon(project, 1000);
    listing = runList(archon);
    for (const r of listing) {
      const row = activeRow(r, now, archon);
      const dead = r.status === 'running' && row.stale;
      const state = row.decision ? 'paused at a decision' : dead ? 'stale' : r.status;
      const next = row.decision || dead ? row.next : ['completed', 'failed', 'cancelled'].includes(state) ? `hb run --check ${r.id} --as <you>`
        : state === 'running' || state === 'pending' ? 'hb watch --all --as <you>' : 'hb brief --as <you>';
      runs.set(r.id, { id: String(r.id), workflow: row.workflow, task: row.task, state, next, ...(dead && { why: row.why }) });
    }
  } catch (e) { unavailable.runs = `Archon runs: ${firstLine(e.message)}`; }
  const lane = readLane(project, unavailable, index);
  if (listing) {
    for (const r of integrationRows(project, listing, index, tracked, now, recording)) runs.set(r.id, r);
  }
  return { runs: [...runs.values()], lane, unavailable };
}

// Says once per watch how many ended runs of finished tasks it leaves out, at the first read that has any.
const leftOutSayer = (say) => {
  let told = false;
  return (leftOut) => { if (leftOut && !told) { told = true; say(finishedRunsLine(leftOut)); } };
};

// A lane's key holds its stage, so a stage change is a new item.
const keyOf = (i) => `${i.kind} ${i.id}${i.kind === 'lane' ? ` ${i.stage}` : ''}`;

// Reads a baseline, then polls every everySeconds until an item whose key the baseline lacks: prints each such item of
// that read as a NEEDS COORDINATOR line and returns 0. Returns 0 after maxMinutes with nothing new. The baseline read
// and one read every 5 minutes fetch the backlog's remote; the others read local state.
export async function watch(project, {
  actor = '<you>', maxMinutes = 30, everySeconds = 60, read = readWaiting, say = console.log,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = () => new Date().toISOString(),
} = {}) {
  const known = new Set(), said = new Set(), sayLeftOut = leftOutSayer(say);
  // The parts the last read could not read: their items in this read were waiting before, so they join the baseline.
  let down = new Set();
  const take = (fetch) => {
    const { items, unavailable = {}, leftOut } = read(project, { fetch, now: now() });
    for (const reason of Object.values(unavailable)) {
      if (!said.has(reason)) { said.add(reason); say(`unavailable: ${reason}`); }
    }
    sayLeftOut(leftOut);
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

// Whether a pump starts the waiting tasks itself: one holds the lock, or one hands over to a new release.
async function pumpRuns(project) {
  const holder = await probePump(project);
  if (holder instanceof Error) throw holder;
  return !!holder || classifyPump(readStatusFile(project), null, null).state === 'working';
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
  parks: readPark = readParks, pump = pumpRuns,
  say = console.log, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = () => new Date().toISOString(),
} = {}) {
  const states = new Map(), knownLane = new Set(), said = new Set(), info = new Map(), knownParks = new Set();
  const sayLeftOut = leftOutSayer(say);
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
  const waits = (id, s) => hostStates.has(s) || IN_FLIGHT.has(s) && !(s === 'paused' && parkOf(id));
  const going = () => runsDown || [...states].some(([id, s]) => waits(id, s));
  const observe = runs => {
    for (const r of runs) {
      const old = states.get(r.id) ?? (first ? null : 'new');
      const label = `run ${r.id} ${r.workflow ?? '-'} ${r.task ?? '-'}`;
      if (old !== null && old !== r.state) say(`CHANGED: ${label}: ${old} -> ${r.state}: ${forYou(r.next)}`);
      if (old === null && (hostStates.has(r.state) || r.needsCoordinator)) say(`PENDING: ${label} ${r.state}: ${forYou(r.next)}`);
      states.set(r.id, r.state);
      info.set(r.id, r);
    }
  };
  const take = () => {
    const { runs = [], lane = [], unavailable = {} } = read(project, { now: now(), tracked: info });
    unread(unavailable);
    runsDown = 'runs' in unavailable;
    if (!runsDown) observe(runs);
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
    return going();
  };
  // A waiting read's runs and decisions items, its unavailable reasons said once.
  const pending = () => {
    const { items = [], unavailable = {}, integrations = [], ready = [], leftOut } = waiting(project, { now: now(), tracked: info });
    observe(integrations);
    unread(unavailable);
    return { items: items.filter((i) => i.part === 'runs' || i.part === 'decisions'), unavailable, ready, leftOut };
  };
  // The last line: unreadable, then needs-coordinator, then active (only at --max), then waiting (approved
  // tasks that could start while no pump runs), then settled; both name parked runs.
  const result = async ({ items, unavailable, ready }) => {
    const inFlight = [...states].filter(([id, s]) => waits(id, s)).map(([id]) => id);
    const parked = [...states.keys()].filter((id) => parkOf(id)).length;
    const need = new Set([...items.map((i) => i.run), ...[...states].filter(([id, s]) => s === 'stale' || info.get(id).needsCoordinator).map(([id]) => id)]);
    if (runsDown || ['runs', 'runsPartly', 'decisions'].some((p) => p in unavailable)) say('RESULT: unreadable');
    else if (need.size) say(`RESULT: needs-coordinator ${[...need].join(' ')}`);
    else if (inFlight.length) say(`RESULT: active ${inFlight.join(' ')}`);
    else if (ready.length && !(await pump(project).catch((e) => unread({ pump: `pump: ${firstLine(e.message)}` })))) {
      const one = ready.length === 1;
      say(`RESULT: waiting ${ready.length} approved task${one ? '' : 's'}, and nothing builds ${one ? 'it' : 'them'}${parked ? `; ${parked} parked` : ''}; next: hb task next --parallel ${ready.length}`);
    } else say(parked ? `RESULT: settled ${parked} parked` : 'RESULT: settled');
    return 0;
  };
  take();
  for (const [id, r] of info) if (r.state === 'stale') say(`PENDING: run ${id} ${r.workflow ?? '-'} ${r.task ?? '-'} stale: ${r.why}; next: ${forYou(r.next)}`);
  const attach = pending();
  for (const i of attach.items) {
    const park = parkOf(i.run);
    say(`PENDING: ${i.kind} ${i.run} ${i.stage}, waiting ${elapsed(i.since, now()) ?? 'unknown'}: ${forYou(i.action)}${park ? ` (${parkSuffix(park)})` : ''}`);
  }
  sayLeftOut(attach.leftOut);
  if (!going()) { say('hb watch --all: nothing in flight'); return result(attach); }
  const limit = maxMinutes * 60000, step = everySeconds * 1000, started = Date.now();
  for (let waited = 0; waited < limit && Date.now() - started < limit;) {
    await sleep(Math.min(step, limit - waited));
    waited += step;
    if (!take()) {
      const final = pending();
      if (!going()) { say('hb watch --all: nothing in flight'); return result(final); }
    }
  }
  const final = pending();
  say(runsDown ? `hb watch --all: run list unavailable after ${maxMinutes} minutes`
    : going() ? `hb watch --all: still in flight after ${maxMinutes} minutes` : 'hb watch --all: nothing in flight');
  return result(final);
}
