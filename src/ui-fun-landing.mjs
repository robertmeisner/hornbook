// The open landing of one project for Fun mode, and the landings that ended lately (DH-2888). The lane is read again when
// its file changes, the closed lanes when another landing is open, and the lists of finished test files when they grow.
import fs from 'node:fs';
import path from 'node:path';
import { statePath } from './names.mjs';
import { resultsList } from './rerun-alone.mjs';
import { minutesSince } from './ui-fun-runs.mjs';
import { KEPT_MS, LATELY_MS, byStamp, stampOf, statOf } from './ui-fun-watch.mjs';
import { STEPS, closedLandings, landingStep, openLane } from './ui-landing.mjs';
import { readJson } from './util.mjs';

export const OUTCOME = { landed: 'landed', 'landed in part': 'landed in part', dropped: 'given up' };
export const tasksOf = (lane) => [...(lane.steps ?? []), ...(lane.contained ?? [])].map((s) => s.task);
const wholeRun = (tier, whole) => whole || tier === undefined || tier === 'full';

export function landingReader(project, { now }) {
  const { dir } = project, current = statePath(dir, 'integration/lane/current.json');
  const files = byStamp();
  const checksOf = (id) => statePath(dir, `integration/host-checks/${id}`);
  let open = null, closed = null;

  function lane() {
    const stamp = stampOf(current), at = now();
    if (open?.stamp !== stamp || Math.abs(at - open.at) >= KEPT_MS) {
      let raw = null;
      try { raw = readJson(current, null); } catch { /* openLane names the problem */ }
      open = { stamp, at, raw, state: openLane(project, at) };
    }
    return open;
  }
  function ended(id) {
    const key = id ?? stampOf(path.dirname(current)) ?? '';
    if (closed?.key !== key) { try { closed = { key, list: closedLandings(project) }; } catch { closed = { key, list: [] }; } }
    return closed.list;
  }

  // The test files the check that runs now has finished, from the lists it writes as it goes. A file run again alone has
  // a later list of its own, whose result stands. How many there are in all, and how long the check takes, is what the
  // same check of the last landing recorded.
  function tests({ state, raw }) {
    const none = { done: null, all: null, left: null, failures: state.checks === 'failed' && state.failedTest?.file ? [state.failedTest.file] : [] };
    if (state.checks !== 'checking') return none;
    const folder = checksOf(state.lane), command = raw?.checking?.commands?.at(-1), since = Date.parse(command?.at ?? raw?.checking?.at);
    let names = [];
    try { names = fs.readdirSync(folder); } catch { /* no list yet */ }
    const lists = names.filter((name) => name.endsWith('.json.live')).flatMap((name) => {
      const file = path.join(folder, name), at = statOf(file)?.mtimeMs;
      return at >= since ? [{ name, at, list: files(file, resultsList) ?? [] }] : [];
    }).sort((a, b) => a.at - b.at);
    const status = new Map(lists.flatMap(({ list }) => list.map((x) => [x.id, x.status])));
    const whole = lists.some(({ name }) => names.includes(name.replace(/^results-(.*)\.json\.live$/, 'whole-suite-$1')));
    const last = command && command.line === undefined ? ended(state.lane).filter((l) => l.outcome === 'landed').flatMap((l) => (l.lane.result?.records ?? []).map((r) => ({ ...r, landing: l.landing })))
      .find((r) => r.name === command.name && !r.sourceRun && (wholeRun(command.tier, whole) ? wholeRun(r.timing?.tier, r.timing?.wholeSuite) : r.timing?.tier === command.tier)) : null;
    const results = wholeRun(command?.tier, whole) && last?.timing?.results;
    const all = lists.length && results ? files(path.join(checksOf(last.landing), path.basename(results)), resultsList)?.length ?? null : null;
    return {
      done: lists.length ? status.size : null, all: all >= status.size ? all : null,
      left: Number.isFinite(last?.durationMs) ? Math.max(0, Math.ceil((last.durationMs - (now() - Date.parse(command.at))) / 60000)) : null,
      failures: [...status].filter(([, s]) => s === 'failed').map(([id]) => id),
    };
  }

  return () => {
    const { state, raw } = lane(), at = now(), recent = (time) => at - Date.parse(time) <= LATELY_MS;
    const lately = ended(state.lane).filter((l) => recent(l.at) && OUTCOME[l.outcome]).map((l) => ({ kind: 'landing', id: l.landing, tasks: l.tasks, outcome: OUTCOME[l.outcome], at: l.at }));
    if (state.problem) return { landing: null, lately, unknown: 'its landing is not known, as its record cannot be read' };
    if (!state.lane) return { landing: null, lately };
    const { name, label } = landingStep(state), tasks = tasksOf(state), failed = state.checks === 'failed';
    if (failed && raw?.result?.at && recent(raw.result.at)) lately.push({ kind: 'landing', id: state.lane, tasks, outcome: 'failed', at: raw.result.at });
    return { landing: { id: state.lane, tasks, steps: STEPS, step: name, doing: label, failed, minutes: minutesSince(state.at ?? NaN, at), ...tests({ state, raw }) }, lately };
  };
}
