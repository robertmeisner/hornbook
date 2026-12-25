// eye.js: from where the viewer looks at the machine, at one of its parts, or at one task.

/** world: the machine; id: what is looked at, or null for the whole. */
export function viewOf(world, id) {
  const { plan: p, tall, tasks, stages, kit } = world,
    K = p.column,
    D = p.drum;
  if (id === null) return whole(world);
  if (id === 'landing' || id === 'station:landing')
    return {
      az: 0.22,
      el: 0.2,
      holds: [
        [D.x0 - 0.3, 0.4, D.z + 2],
        [D.x1 + 0.3, 0.4, D.z + 2],
        [D.x0, p.wagonY + 0.9, D.z],
        [D.x1, p.wagonY + 0.9, D.z],
      ],
      room: 1.06,
    };
  if (id === 'done' || id === 'station:done')
    return {
      az: 0.3,
      el: 0.1,
      holds: [
        [K.x, 0.3, K.z, K.r],
        [K.x, p.crown.y + 1.2, K.z, K.r],
      ],
      room: 1.1,
    };
  if (id === 'station:version') return { az: 0.1, el: 0.12, at: [K.x, p.crown.y, K.z], dist: tall ? 9 : 11 };
  if (id === 'needs') return { az: 0.1, el: 0.35, at: [p.tray.x, 0.4, p.tray.z], dist: 8.5 };
  if (id.startsWith('agent:')) {
    const t = stages.get(id);
    if (!t) return null;
    const { x, y, z, k } = t.at;
    return { az: 0.12, el: 0.06, holds: [[x, y + 1.1 * k, z, (tall ? 1.95 : 1.75) * k]] };
  }
  if (id === 'station:build' || id === 'station:review')
    return { az: 0.1, el: 0.05, at: [p.mids[id.slice(8)], p.shelves[0].y + 1.2, 0], dist: tall ? 12 : 13 };
  if (id.startsWith('station:')) {
    const s = world.fixed[id];
    return s ? { az: 0.12, el: 0.14, at: s.at.toArray(), dist: tall ? 9 : 10 } : null;
  }
  if (!id.startsWith('task:')) return null;
  const a = tasks.where(id);
  if (a) return { az: 0.12, el: 0.16, at: [a.x, a.y, a.z], dist: 6.5 };
  return tall && kit.finished.get(id.slice(5)) ? marble(world, id.slice(5)) : null;
}

/** A finished marble and those around it, where the column turns it to: the front. */
function marble({ plan: { column: K }, kit, state, done }, key) {
  const f = kit.finished.get(key);
  return f.n > state.done.listed ? null : { az: 0.06, el: 0.08, holds: [[K.x, done.heights[f.n - 1], K.z + K.r, 0.95]] };
}

/** The first sight holds the whole machine, as high as it is now, and leaves room for what the page has to say in its corners. */
function whole({ plan: p, tall, state, others, failed, works }) {
  const right = p.column.x + p.column.r,
    { past } = state,
    said = failed ? (others.held.length ? 5 : 2.4) : 0, // the messages of a failure stand at the left
    left = tall ? -4.25 : -11.6 - said,
    front = tall ? 3.9 : 4.1,
    holds = [
      // the big clock of the past and its news stand in the lower right corner, on a phone below the machine
      [left, 0, front],
      [right + (past && !tall ? 4.6 : 0.2), 0, front],
      [left, 4, 1],
      [right + 0.3, p.crown.y + (tall ? 1.1 : 1.3), 0],
      [p.top.x0, p.height, p.top.z1 - 0.8],
      [p.top.x1, p.height, p.top.z1 - 0.8],
    ];
  if (tall) holds.push([-1.5, past ? -2.3 : state.landing ? -1.6 : -0.75, front]); // or the words of the landing under the bench
  else if (works.hourSaid) holds.push([0, -0.5, p.bench.z1]); // the words on the edge of the bench
  return { az: tall ? 0.06 : 0.1, el: tall ? 0.1 : 0.095, holds: holds.concat(others.held), room: 1.02 };
}
