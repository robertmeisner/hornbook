// spread.js: the spread under the scene: the river, the places of the desks, the names.
import { Pen } from './pen.js';

/** The band of the river as one closed outline; more: how much wider than the water. */
function banks(river, wide, more) {
  const l = [],
    r = [];
  river.forEach(([x, z], i) => {
    const a = river[Math.max(0, i - 1)],
      b = river[Math.min(river.length - 1, i + 1)],
      dx = b[0] - a[0],
      dz = b[1] - a[1],
      n = Math.hypot(dx, dz) || 1,
      w = wide + more + Math.sin(i * 0.9) * 0.07;
    l.push([x + (dz / n) * w, z - (dx / n) * w]);
    r.push([x - (dz / n) * w, z + (dx / n) * w]);
  });
  return l.concat(r.reverse());
}
/** The spread under the scene. river: many points of its middle line; seats: places where an agent can sit; blank: a new project, only sketched. */
export function printSpread(c, layout, { name, blank, river, seats, dice }) {
  const p = new Pen(c, layout),
    { g, k } = p,
    { W, D, tall, hills } = layout;
  p.sheet(dice);
  if (!blank) {
    const front = tall ? 4.9 : 3.1,
      m = g.createLinearGradient(0, 0, 0, p.y(front)),
      q = g.createLinearGradient(0, 0, c.width, 0);
    for (const [at, a] of [
      [0, 'rgba(96,140,205,.7)'],
      [0.35, 'rgba(98,206,188,.72)'],
      [0.8, 'rgba(158,232,184,.66)'],
      [1, 'rgba(190,240,190,0)'],
    ])
      m.addColorStop(at, a);
    g.fillStyle = m;
    g.fillRect(0, 0, c.width, p.y(front));
    for (let i = 0; i < 11; i++)
      p.wash(-W + 1 + (i * W) / 5, D - 2 + Math.sin(i * 2) * 1.2, 3.6, ['#ffc4dc', '#d8c8ff', '#bfe9ff'][i % 3], 0.42);
    q.addColorStop(0, '#7ed6fb');
    q.addColorStop(0.5, '#7fb4ff');
    q.addColorStop(1, '#74e2f0');
    g.lineJoin = 'round';
    for (const [more, alpha, fill] of [
      [0.42, 0.75, '#fdf3d8'],
      [0.2, 0.6, '#ffffff'],
      [0, 1, q],
      [-0.35, 0.18, '#3c6fe0'],
    ]) {
      g.globalAlpha = alpha;
      g.fillStyle = fill;
      p.line(banks(river, layout.wide, more), true);
      g.fill();
    }
    g.globalAlpha = 1;
    g.lineWidth = 0.024 * k;
    g.lineCap = 'round';
    for (let i = 0; i < (tall ? 150 : 240); i++) {
      // tufts and flowers on the meadow, none in the water
      const x = -W + 0.4 + dice() * (2 * W - 0.8),
        z = hills.front + 0.2 + dice() * (front - hills.front);
      if (river.some(([a, b]) => Math.hypot(a - x, b - z) < layout.wide + 0.5)) continue;
      const s = (0.07 + dice() * 0.1) * k;
      g.strokeStyle = 'rgba(30,130,112,.5)';
      g.beginPath();
      for (const a of [-0.5, 0, 0.45]) {
        g.moveTo(p.x(x), p.y(z));
        g.quadraticCurveTo(p.x(x) + a * s * 0.3, p.y(z) - s * 0.6, p.x(x) + a * s, p.y(z) - s);
      }
      g.stroke();
      if (i % 5 === 0) {
        g.fillStyle = ['#ff7fb8', '#ffffff', '#a98bff'][i % 3];
        g.beginPath();
        g.arc(p.x(x), p.y(z) - s, 0.05 * k, 0, 7);
        g.fill();
      }
    }
  } else {
    // the river and the hills of what may come, in pencil
    g.strokeStyle = 'rgba(80,66,110,.45)';
    g.lineWidth = 0.03 * k;
    g.setLineDash([0.22 * k, 0.14 * k]);
    p.line(banks(river, layout.wide, 0), true);
    g.stroke();
    g.setLineDash([]);
    for (const r of [0, 1, 2]) {
      const y = hills.front + 0.4 - r * 1.1,
        line = [];
      for (let x = -W + 0.8; x <= W - 0.8; x += 0.25) line.push([x, y - Math.sin(x * 0.42 + r * 2.1) * 0.5 - Math.sin(x * 1.05 + r) * 0.2]);
      p.line(line);
      g.stroke();
    }
  }
  // where nobody works the page shows the printed place that can fold up: a desk and two ears
  g.strokeStyle = 'rgba(96,70,150,.34)';
  g.lineWidth = 0.026 * k;
  for (const { x, z, s } of seats) {
    g.setLineDash([0.12 * k, 0.09 * k]);
    g.strokeRect(p.x(x - 1.42 * s), p.y(z + 0.3), 2.84 * s * k, 0.95 * s * k);
    g.setLineDash([]);
    p.line(
      [
        [-0.85, 0],
        [-0.8, -0.75],
        [-0.72, -1.4],
        [-0.3, -1.08],
        [0.3, -1.08],
        [0.72, -1.4],
        [0.8, -0.75],
        [0.85, 0],
      ].map(([a, b]) => [x + a * s, z + 0.3 + b * s]),
    );
    g.stroke();
    for (const e of [-0.3, 0.3]) {
      g.beginPath();
      g.arc(p.x(x + e * s), p.y(z + 0.3 - 0.55 * s), 0.045 * k, 0, 7);
      g.stroke();
    }
  }
  p.footer(name, '', tall);
  p.fold();
}
