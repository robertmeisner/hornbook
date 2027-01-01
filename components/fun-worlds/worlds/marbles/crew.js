// crew.js: who stands where. The work shelves have up to three parts, on every row the same: at the left the agents whose tasks are through the review
// (merging, a second look), then the review, then building at the right. So the place says the station. Pure numbers.

/** The part of the shelves that belongs to the station of an agent. */
export const partOf = ({ station }) => (station === 'build' || station === 'review' ? station : 'after');

/** How many agents stand in each part, and how many refine. */
export function crowdOf(agents) {
  const n = { after: 0, review: 0, build: 0, refine: 0 };
  for (const a of agents) n[a.station === 'refine' ? 'refine' : partOf(a)]++;
  return n;
}

/** Columns 0 to after, after to cut, cut to columns: the three parts of a layout. */
export const rangeOf = (part, { columns, after, cut }) => ({ after: [0, after], review: [after, cut], build: [cut, columns] })[part];
const fits = (l, n) => ['after', 'review', 'build'].every((part) => n[part] <= (rangeOf(part, l)[1] - rangeOf(part, l)[0]) * l.rows);

/**
 * The rows, and where the parts are divided. s: { columns, cut, mostRows, own } of the machine; now: the layout until now, whose cut stays as long as it can.
 * A part without agents keeps a column for its name when that costs no row. own: refining has a shelf of its own (on a phone, from three agents on).
 */
export function layoutFor(n, s, now = null) {
  const own = Boolean(s.own) && (n.refine > 2 || Boolean(now?.own));
  if (now && fits(now, n)) return now.own === own ? now : { ...now, own };
  for (let rows = 1; ; rows++) {
    const [a, r, b] = [n.after, n.review, n.build].map((x) => Math.ceil(x / rows)),
      columns = rows < s.mostRows ? s.columns : Math.max(s.columns, a + r + b);
    if (a + r + b > columns) continue;
    const review = r || (a + b < columns ? 1 : 0),
      build = b || (a + review < columns ? 1 : 0);
    return { rows, columns, after: a, cut: Math.min(columns - build, Math.max(a + review, now?.cut ?? s.cut)), own };
  }
}

/** Is there a layout that is worth the change: fewer rows with a place to spare, or a part that nobody needs any more? */
export function smallerFor(n, s, now) {
  const next = layoutFor(n, s),
    spare = layoutFor({ ...n, build: n.build + 1 }, s);
  const less = spare.rows < now.rows || (now.after > 0 && !n.after) || now.columns > next.columns || (now.own && !next.own);
  return less ? next : null;
}

/** The first sight: agents of one task side by side, the biggest groups first, from the lowest row on. */
function packed(list, part, layout, out) {
  const [from, to] = rangeOf(part, layout),
    rows = Array.from({ length: layout.rows }, () => []),
    groups = new Map();
  for (const a of list) {
    const task = a.task ?? a.id;
    if (!groups.has(task)) groups.set(task, []);
    groups.get(task).push(a);
  }
  for (const group of [...groups.values()].sort((a, b) => b.length - a.length)) {
    const whole = rows.find((row) => row.length + group.length <= to - from);
    for (const a of group) (whole ?? rows.find((row) => row.length < to - from))?.push(a);
  }
  rows.forEach((row, i) => row.forEach((a, j) => out.set(a.id, { row: i, column: from + Math.floor((to - from - row.length) / 2) + j, part })));
}

/**
 * Who stands where. list: [{ id, part, task }]; before: the seats until now, a Map id -> { row, column, part }.
 * Everybody keeps the place he has as long as he does the same work; who is new goes beside those who work on the same task, else to the middle of his part.
 */
export function seats(list, before, layout) {
  const out = new Map();
  if (!before.size) {
    for (const part of ['after', 'review', 'build']) packed(list.filter((a) => a.part === part), part, layout, out);
    return out;
  }
  const taken = new Set(),
    tasks = new Map(list.map((a) => [a.id, a.task])),
    key = (row, column) => row * layout.columns + column,
    sit = (id, seat) => {
      out.set(id, seat);
      taken.add(key(seat.row, seat.column));
    };
  for (const a of list) {
    const old = before.get(a.id),
      [from, to] = rangeOf(a.part, layout);
    if (!old || old.part !== a.part || old.row >= layout.rows || old.column < from || old.column >= to || taken.has(key(old.row, old.column))) continue;
    sit(a.id, old);
  }
  for (const a of list) {
    if (out.has(a.id)) continue;
    const [from, to] = rangeOf(a.part, layout),
      mates = [...out].filter(([id, s]) => a.task && tasks.get(id) === a.task && s.part === a.part).map(([, s]) => s);
    let best = null,
      least = Infinity;
    for (let row = 0; row < layout.rows; row++)
      for (let column = from; column < to; column++) {
        if (taken.has(key(row, column))) continue;
        const near = Math.min(...mates.map((m) => Math.abs(m.column - column) + 1.5 * Math.abs(m.row - row))),
          cost = mates.length ? near : row * 10 + Math.abs(column - (from + to - 1) / 2);
        if (cost < least) [best, least] = [{ row, column, part: a.part }, cost];
      }
    if (best) sit(a.id, best);
  }
  return out;
}

/** Where a stage stands: the middle of its floor and its size. */
export function stageAt(plan, seat, out = {}) {
  const s = plan.shelves[seat.row];
  out.x = plan.xOf(seat.column);
  out.y = s.y;
  out.z = s.z1 - 0.56 * plan.k;
  out.k = plan.k;
  return out;
}
/** Agents who refine stand between the ideas and what is ready, or on a shelf of their own. */
export function refineAt(plan, i, n, out = {}) {
  const shelf = plan.own ?? plan.top,
    { x0, x1, pitch } = plan.own ? { x0: shelf.x0 + 0.05, x1: shelf.x1 - 0.05, pitch: plan.pitch } : plan.refineStages,
    step = Math.min(pitch, (x1 - x0) / Math.max(n, 1)),
    k = Math.min(plan.k, step / 1.42);
  out.x = (x0 + x1) / 2 + (i - (n - 1) / 2) * step;
  out.y = shelf.y + 0.3 * (plan.k - k); // a smaller stage stands higher, so that the rail in front does not cut its plate
  out.z = shelf.z1 - 0.56 * k;
  out.k = k;
  return out;
}

/** How many tasks stand at a station, or null where that is not on record. */
export const countIn = (state) => (key) => {
  const s = state.stations.find((x) => x.key === key);
  return s && s.known !== false ? s.count : null;
};
/** The numbers for the plates of the shelves. */
export function countsOf(state) {
  const count = countIn(state),
    after = state.agents.filter((a) => a.station !== 'refine' && partOf(a) === 'after');
  return {
    ...Object.fromEntries(['idea', 'refine', 'ready', 'build', 'review'].map((key) => [key, count(key)])),
    names: Object.fromEntries(state.stations.map((s) => [s.key, s.name])),
    after: new Set(after.map((a) => a.task ?? a.id)).size,
    merging: after.every((a) => a.kind === 'merge'),
    agents: crowdOf(state.agents),
  };
}

/** What the plate of a part says. tasks: how many stand there, null when that is not on record; agents: how many work on them. */
export function plateOf(name, tasks, agents) {
  if (tasks === null) return { text: `${name}: not on record`, brief: `${name} ?`, more: agents > 0 ? `${agents} ${agents === 1 ? 'agent' : 'agents'}` : '' };
  return { text: `${name} ${tasks}`, brief: `${name} ${tasks}`, more: agents > 0 && agents !== tasks ? `${agents} ${agents === 1 ? 'agent' : 'agents'}` : '' };
}
