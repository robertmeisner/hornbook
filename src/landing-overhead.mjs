// DH-2970: what landing costs each task, from the landing records: tasks per landing and check minutes per landed task.
// hb brief compares the last 24 hours with the 7 days before, hb metrics gives both per week.
import fs from 'node:fs';
import path from 'node:path';
import { landedTasks } from './metrics-landings.mjs';
import { statePath } from './names.mjs';
import { LANE } from './pump-gather.mjs';

const MINUTE = 60000;
const DAY = 24 * 60 * MINUTE;
// A period with fewer landings than this says too little about how work lands.
const ENOUGH = 5;
const ms = (at) => (typeof at === 'string' ? Date.parse(at) || 0 : 0);
const span = (from, to) => (ms(from) && ms(to) > ms(from) ? ms(to) - ms(from) : 0);
const ownCheck = (l) => span(l.result?.timing?.runningAt, l.result?.timing?.finishedAt);

// What some closed landings carried and cost. The time holds failed and dropped landings too: an interrupted check counts
// until its landing was closed, and a landing that reused a build's checks costs nothing. No landing has no average, and
// no landed task no cost of its own: null, never 0.
export function landingFigures(lanes) {
  const landed = lanes.filter((l) => l.outcome === 'landed');
  const tasks = landed.reduce((n, l) => n + landedTasks(l).length, 0);
  const checkMs = lanes.reduce((n, l) => n + ownCheck(l) + span(l.checking?.timing?.runningAt, l.closed), 0);
  return { landings: landed.length, tasks, checkMs, perLanding: landed.length ? tasks / landed.length : null, perTask: tasks ? checkMs / MINUTE / tasks : null };
}

// Every closed landing a checkout has records of, and why a record cannot be read. A folder without a record is a landing
// still open.
function readLandings(checkout) {
  const folder = statePath(checkout, 'integration/lane');
  const lanes = [], unread = [];
  let entries = [];
  try { entries = fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory()); } catch (e) { if (e.code !== 'ENOENT') unread.push(`its folder: ${e.code}`); }
  for (const { name } of entries) {
    try {
      const l = JSON.parse(fs.readFileSync(path.join(folder, name, 'lane.json'), 'utf8'));
      if (!ms(l?.closed)) throw new Error('it has no closing time');
      if ([l.steps, l.contained, l.givenUp, l.result?.records].some((list) => list != null && !Array.isArray(list))) throw new Error('one of its lists is no list');
      lanes.push(l);
    } catch (e) { if (e.code !== 'ENOENT') unread.push(`${name}: ${e.code ?? e.message.split('\n')[0]}`); }
  }
  return { lanes, unread };
}

// The first cause that holds for the last 24 hours, with what helps against it.
function causeOf(lanes, size, byHand) {
  const landed = lanes.filter((l) => l.outcome === 'landed');
  const full = landed.filter((l) => landedTasks(l).length >= size).length;
  const checked = lanes.filter(ownCheck);
  const failed = checked.filter((l) => (l.result.records ?? []).some((r) => r.exitCode !== 0)).length;
  if (byHand) return 'this project lands by hand: name several tasks in one hb lane prep <task>...';
  if (!landed.some((l) => l.preparedBy === 'pump')) return 'no landing of these 24 hours was made by the pump: hb pump --as <you> --land lands ready tasks together';
  if (full * 2 >= landed.length) return `${full} of ${landed.length} landings were full at ${size} task${size === 1 ? '' : 's'}: raise pump.lane in hornbook.json`;
  if (failed && failed * 4 >= checked.length) return `the last check failed in ${failed} of ${checked.length} checked landings: hb lane status names the check`;
  return 'few tasks finish close together: hb task next --parallel <n> names tasks to run at once';
}

// The brief's one line, or null while landing costs each task about what it did. Multiplied out, so a figure right at a
// limit counts whatever its decimals are. `checkout` is the main one, which holds the
// records; `lane` is pump.lane, `byHand` a project whose pump cannot land.
export function overheadLine(checkout, { now, lane, byHand = false }) {
  const read = readLandings(checkout);
  if (read.unread.length) return `landing overhead: unknown (cannot read ${read.unread.length === 1 ? 'a landing record' : `${read.unread.length} landing records`}: ${read.unread[0]})`;
  const between = (from, to) => read.lanes.filter((l) => ms(l.closed) > from && ms(l.closed) <= to);
  const last = between(now - DAY, now);
  const [day, week] = [landingFigures(last), landingFigures(between(now - 8 * DAY, now - DAY))];
  if (day.landings < ENOUGH || week.landings < ENOUGH || !day.tasks || !week.tasks) return null;
  const fewer = 2 * day.tasks * week.landings <= week.tasks * day.landings;
  const dearer = day.checkMs > 0 && 2 * day.checkMs * week.tasks >= 3 * week.checkMs * day.tasks;
  if (!fewer && !dearer) return null;
  return `landing overhead: ${day.perLanding.toFixed(1)} tasks per landing and ${day.perTask.toFixed(1)} check minutes per landed task in the last 24 hours, against ${week.perLanding.toFixed(1)} and ${week.perTask.toFixed(1)} in the 7 days before; `
    + `${causeOf(last, Number.isInteger(lane) && lane > 0 ? lane : LANE, byHand)}; hb guide landing-together`;
}

export const landingCatalogue = {
  'landing.tasks_per_landing': {
    name: 'Tasks per landing',
    definition: 'Tasks that arrived on the integration branch divided by the landings that brought them, for landings closed in the window; the sample size is the number of landings',
    unit: 'tasks',
    source: 'closed landing records of hb lane and hb pump --land',
  },
  'landing.check_minutes_per_task': {
    name: 'Check minutes per landed task',
    definition: 'Minutes the checks of landings ran divided by the tasks that landed, for landings closed in the window; failed and dropped landings count, an interrupted check counts until its landing was closed, and a landing that reused the checks of a build counts 0; the sample size is the number of landings',
    unit: 'minutes',
    source: 'closed landing records of hb lane and hb pump --land',
  },
};

// Both figures of a window as rows of hb metrics, for the whole window and for each day or week in it; a project that
// never landed has none. `timestamp`, `bucketKey` and `dimensionsOf` are the report's own.
export function landingRows({ lane }, [since, until], by, { timestamp, bucketKey, dimensionsOf }) {
  const closed = new Map((lane?.lanes ?? []).map((l) => [l.id, { l, at: timestamp(l.closed) }]).filter(([, { at }]) => at !== null));
  const partial = lane?.coverage.invalid > 0;
  if (!closed.size && !partial) return [];
  const found = [...closed.values()].filter(({ at }) => since <= at && at < until);
  const buckets = by === 'day' || by === 'week' ? Map.groupBy(found, ({ at }) => bucketKey(at, by)) : new Map();
  const groups = [[{}, found], ...[...buckets].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, list]) => [dimensionsOf(key), list])]
    .map(([dimensions, list]) => [dimensions, landingFigures(list.map(({ l }) => l))]);
  return [['landing.tasks_per_landing', 'perLanding'], ['landing.check_minutes_per_task', 'perTask']].flatMap(([measureId, figure]) => groups.map(([dimensions, f]) => ({
    measureId, dimensions, value: f[figure], sampleSize: f.landings, eligibleCount: partial ? null : f.landings, sourceCoverage: partial ? 'partial' : 'complete' })));
}
