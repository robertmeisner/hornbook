// ways.js: where the marbles roll. One way for each usual move of a task, as points. Pure numbers.

/** Points of a spiral: `a0` where it begins (0 = at the back, π = in front), `dir` 1 to the right. */
function spiral({ x, r }, z, from, to, turns, a0, dir) {
  const n = Math.round(turns * 12),
    out = [];
  for (let i = 0; i <= n; i++) {
    const a = a0 + (i / n) * turns * Math.PI * 2;
    out.push([x + dir * r * Math.sin(a), from + ((to - from) * i) / n, z - r * Math.cos(a)]);
  }
  return out;
}

/** One way for each usual move, as points; and which of them have rails of their own (the others run on rails that are there already). */
export function waysOf(p) {
  const { top, shelves, bowl, bins, mids, drum: D, lift: F, column: K, out: O, tall } = p,
    low = shelves[0],
    u = tall ? 0.7 : 1;
  const lipT = top.z1 + 0.3 * u,
    lipL = low.z1 + 0.3 * u,
    yT = top.y + 0.06,
    yL = low.y + 0.06,
    wy = p.wagonY + 0.12;
  const back = [bowl.x + 0.1, bowl.y - bowl.r * 1.02, bowl.z + 0.2],
    turnsR = Math.max(1, Math.round((yT - yL) / (tall ? 1.1 : 1.35))) + 0.5;
  const zR = (lipT + lipL) / 2 + 0.1,
    zL = lipL + p.left.r,
    W = bins.waiting,
    A = bins.accept,
    zW = W.z + 0.35 * u;
  const refineTo = [mids.refine, yT, lipT],
    buildAt = [mids.build, yL, lipL],
    reviewAt = [mids.review, yL, lipL];
  // the rail of the repairs leaves and comes back beside the plates of both parts, not in front of them
  const beside = ({ x, wide }, side) => Math.min(low.x1 - 0.12, Math.max(low.x0 + 0.12, x + side * Math.max(1.35 * u, wide / 2)));
  const loopL = beside(p.parts.review, -1),
    loopR = beside(p.parts.build, 1),
    loopZ = tall ? low.z1 - 0.3 : lipL + 0.22; // on the narrow shelf there is no room beside the plates: the rail goes through the wood behind them
  const readyIn = [(bins.ready.x0 + bins.ready.x1) / 2, yT, lipT],
    readyOut = [bins.ready.x1 + 0.05, yT - 0.05, lipT];
  const down = [readyOut, ...spiral(p.right, zR, yT - 0.12, yL + 0.1, turnsR, 0, 1), [low.x1 - 0.3, yL, lipL]];
  const intoWaiting = [
    [low.x0 + 0.2, yL, lipL],
    ...spiral(p.left, zL, yL - 0.05, W.y + 0.5, 1.5, 0, -1),
    [W.x0 + 0.75 * u, W.y + 0.36, zW],
    [(W.x0 + W.x1) / 2, W.y + 0.3, zW],
  ];
  const under = low.y - low.thick - 0.36 * u;
  const xb = p.right.x + p.right.r + (tall ? -0.05 : 0.28),
    backZ = low.z0 + 0.5;
  const ways = {
    'idea>refine': { points: [back, [bowl.x + 0.55 * u, yT + 0.15, lipT], refineTo], rail: true },
    'refine>ready': { points: [refineTo, readyIn], rail: true },
    'idea>ready': { points: [back, [bowl.x + 0.55 * u, yT + 0.15, lipT], readyIn] },
    'ready>build': { points: [readyIn, ...down, buildAt], rail: true },
    'build>review': { points: [buildAt, reviewAt], rail: true },
    'review>build': {
      points: [
        [loopL + 0.45 * u, yL, lipL],
        [loopL, low.y - 0.25, loopZ],
        [loopL + 0.45 * u, under, lipL - 0.1],
        [loopR - 0.7 * u, under, lipL - 0.1],
        [loopR, low.y - 0.25, loopZ],
        [loopR - 0.45 * u, yL, lipL],
      ],
      rail: true,
      back: true,
    },
    'review>waiting': { points: [reviewAt, ...intoWaiting], rail: true },
    'build>waiting': { points: [buildAt, reviewAt, ...intoWaiting] },
    'waiting>landing': {
      points: tall
        ? [
            [W.x1 - 0.3, W.y + 0.3, zW],
            [W.x1 + 0.16, W.y + 0.3, zW],
            [W.x1 + 0.2, W.y - 0.3, D.z],
            [D.x0 + 1.15, wy + 0.3, D.z],
            [D.x0 + 0.7, wy, D.z],
          ]
        : [
            [W.x1 - 0.3, W.y + 0.3, zW],
            [W.x1 + 0.15, W.y + 0.32, zW - 0.1],
            [D.x0 + 0.1, wy + 0.1, D.z + 0.1],
            [D.x0 + 0.7, wy, D.z],
          ],
    },
    'landing>waiting': {
      points: tall
        ? [
            [D.x0 + 2.1, wy + 0.3, D.z - 0.3],
            [W.x1 + 0.75, W.y + 0.25, W.z],
            [W.x1 + 0.35, W.y + 1.0, W.z - 0.2],
            [W.x1 - 0.55, W.y + 0.8, W.z - 0.25],
          ]
        : [
            [D.x0 + 1.1, wy + 0.2, D.z - 0.2],
            [D.x0 + 0.4, wy + 0.7, D.z - 0.3],
            [W.x1 - 0.2, W.y + 1.35, W.z - 0.35],
            [(W.x0 + W.x1) / 2, W.y + 0.85, W.z - 0.2],
          ],
      rail: true,
      back: true,
    },
    'landing>accept': {
      points: [
        [D.x1 - 0.1, wy - 0.05, D.z],
        [D.x1 + 0.4 * u, wy - 0.25, D.z],
        ...spiral(O, D.z + O.r, wy - 0.4, tall ? 0.62 : A.y + 0.75, O.turns, 0, 1),
        ...(tall
          ? [
              [A.x1 - 0.1, 0.55, D.z + 1.1],
              [A.x1 - 0.1, A.y + 0.4, A.z - 0.2],
            ]
          : [
              [A.x0 + 0.2, A.y + 0.42, A.z - 0.12],
              [(A.x0 + A.x1) / 2, A.y + 0.34, A.z],
            ]),
      ],
      rail: true,
    },
    'accept>done': {
      points: [
        ...(tall
          ? [
              [A.x1 - 0.1, A.y + 0.3, A.z - 0.2],
              [F.x, A.y + 0.25, F.z + 0.9],
            ]
          : [
              [A.x1 - 0.2, A.y + 0.3, A.z],
              [F.x - 0.6, A.y + 0.15, F.z + 0.15],
            ]),
        [F.x, A.y + 0.2, F.z],
        [F.x, A.y + 0.7, F.z],
        [F.x, F.y1 - 0.4, F.z],
        [F.x + 0.12, F.y1, F.z - 0.05],
        [K.x - K.r * 0.7, K.y + K.h + 0.42 * u, K.z + 0.45],
        [K.x - 0.15, K.y + K.h + 0.1, K.z + 0.2],
      ],
      lift: true,
    },
    'done>version': {
      points: [
        [K.x + 0.1, K.y + K.h - 0.1, K.z + 0.1],
        [K.x + 0.1, K.y + K.h + 0.3, K.z + 0.1],
        [p.crown.x, p.crown.y, p.crown.z],
      ],
    },
    'build>ready': {
      points: [
        [low.x1 - 0.02, yL + 0.1, lipL - 0.1],
        [xb, low.y + 0.9, backZ],
        [xb, top.y - 0.4, backZ],
        [bins.ready.x1 + 0.1, top.y + (tall ? 1.4 : 1.75), top.z1 - 0.6],
        [bins.ready.x1 - 0.6 * u, top.y + (tall ? 1.1 : 1.4), top.z1 - 0.55],
      ],
      rail: true,
      back: true,
    },
  };
  return ways;
}

/** Is a move from one station to another one a way back? */
const ORDER = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'landing', 'accept', 'done', 'version'];
export const goesBack = (from, to) => ORDER.indexOf(to) < ORDER.indexOf(from);
