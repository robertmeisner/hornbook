// prints.js: everything that is printed on paper: the spread under the scene, the spread of an opened day, the edge of the pages, the
// wheel of the hours, the desk.
import * as THREE from 'three';
import { clamp, smooth } from '../../stage/kit/ease.js';
import { steady } from './chance.js';

const TAU = Math.PI * 2,
  SERIF = 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  PAPER = '#f9f1e4';
export const canvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = Math.round(w);
  c.height = Math.round(h);
  return c;
};
/** White paper without a print. */
export function plain() {
  const c = canvas(4, 4),
    g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 4, 4);
  return c;
}
export function texture(c, { repeat = 0, smooth: soft = true } = {}) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  if (!soft) {
    t.generateMipmaps = false;
    t.minFilter = THREE.LinearFilter;
  }
  if (repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repeat, repeat);
  }
  return t;
}
/** The colour of a day, from the first (0) to the newest (1): the same on the trees of the forest and on the edge of the book. */
export const dayHue = (k) => 0.9 - 0.4 * k;

/** Fibres and grain of good paper, tileable and almost white: it multiplies the colour of the sheet. */
export function fibre(dice) {
  const S = 512,
    c = canvas(S, S),
    g = c.getContext('2d'),
    d = g.createImageData(S, S);
  for (let i = 0; i < d.data.length; i += 4) {
    d.data[i] = d.data[i + 1] = d.data[i + 2] = 238 + ((dice() * 17) | 0);
    d.data[i + 3] = 255;
  }
  g.putImageData(d, 0, 0);
  g.lineCap = 'round';
  for (let i = 0; i < 420; i++) {
    const x = dice() * S,
      y = dice() * S,
      a = dice() * TAU,
      l = 6 + dice() * 26,
      b = a + (dice() - 0.5) * 1.6;
    g.lineWidth = 0.6 + dice() * 1.1;
    g.strokeStyle = dice() < 0.5 ? 'rgba(255,255,255,.55)' : 'rgba(150,140,160,.16)';
    for (const [ox, oy] of [
      [0, 0],
      [S, 0],
      [0, S],
      [-S, 0],
      [0, -S],
    ]) {
      g.beginPath();
      g.moveTo(x + ox, y + oy);
      g.quadraticCurveTo(
        x + ox + Math.cos(a) * l,
        y + oy + Math.sin(a) * l,
        x + ox + Math.cos(b) * l * 1.6,
        y + oy + Math.sin(b) * l * 1.6,
      );
      g.stroke();
    }
  }
  const t = texture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(0.28, 0.28);
  return t;
}

/** A pen on a spread that writes in the units of the book: x, z as they stand on the page. */
class Pen {
  constructor(c, { W, D }) {
    this.g = c.getContext('2d');
    this.c = c;
    this.k = c.width / (W * 2);
    this.W = W;
    this.D = D;
    this.g.setTransform(1, 0, 0, 1, 0, 0);
    this.g.globalAlpha = 1;
  }
  x(x) {
    return (x + this.W) * this.k;
  }
  y(z) {
    return (z + this.D) * this.k;
  }
  line(points, close = false) {
    const { g } = this;
    g.beginPath();
    points.forEach(([x, z], i) => (i ? g.lineTo(this.x(x), this.y(z)) : g.moveTo(this.x(x), this.y(z))));
    if (close) g.closePath();
  }
  sheet(dice) {
    const { g, c } = this;
    g.fillStyle = PAPER;
    g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 1500; i++) {
      g.strokeStyle = dice() < 0.5 ? 'rgba(255,255,255,.35)' : 'rgba(130,105,120,.07)';
      g.lineWidth = 0.7 + dice();
      g.beginPath();
      const x = dice() * c.width,
        y = dice() * c.height,
        a = dice() * TAU,
        l = 8 + dice() * 30;
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
  }
  wash(x, z, r, colour, a) {
    const { g, k } = this,
      q = g.createRadialGradient(this.x(x), this.y(z), 0, this.x(x), this.y(z), r * k);
    q.addColorStop(0, colour);
    q.addColorStop(1, `${colour}00`);
    g.globalAlpha = a;
    g.fillStyle = q;
    g.fillRect(this.x(x - r), this.y(z - r), 2 * r * k, 2 * r * k);
    g.globalAlpha = 1;
  }
  font(size, style = '') {
    this.g.font = `${style} ${size * this.k}px ${SERIF}`;
  }
  /** The hollow of the fold. */
  fold() {
    const { g, c } = this,
      f = g.createLinearGradient(this.x(-1.5), 0, this.x(1.5), 0);
    for (const [at, a] of [
      [0, 0],
      [0.44, 0.17],
      [0.5, 0.55],
      [0.56, 0.17],
      [1, 0],
    ])
      f.addColorStop(at, `rgba(50,28,75,${a})`);
    g.fillStyle = f;
    g.fillRect(this.x(-1.5), 0, 3 * this.k, c.height);
  }
  footer(name, right, tall) {
    const { g, W, D } = this,
      y = this.y(D - 0.5);
    g.fillStyle = 'rgba(66,52,96,.62)';
    g.textBaseline = 'middle';
    this.font(0.42, 'italic');
    g.textAlign = 'left';
    g.fillText(this.fit(name, 4), this.x(-W + 0.55), y);
    g.textAlign = 'right';
    g.fillText(right, this.x(W - 0.55), y);
    if (tall) return;
    // the alphabet of the old hornbooks
    this.font(0.42);
    g.textAlign = 'center';
    const abc = 'A a b c d e f g h i j k l m n o p q r s t u v w x y z'.split(' '),
      half = Math.ceil(abc.length / 2);
    abc.forEach((s, i) => {
      const left = i < half,
        n = left ? half : abc.length - half;
      g.fillText(s, this.x((left ? -W + 3.4 : 1.1) + ((W - 4.7) * ((left ? i : i - half) + 0.5)) / n), y);
    });
  }
  fit(text, wide) {
    let t = String(text ?? '');
    if (this.g.measureText(t).width <= wide * this.k) return t;
    while (t.length > 2 && this.g.measureText(`${t}…`).width > wide * this.k) t = t.slice(0, -1).trimEnd();
    return `${t}…`;
  }
}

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

const NAMED = 6, // up to so many finished tasks the stage writes the numbers beside the trees; for more of them the page has to do it
  WORDS = 4; // so many words of a title tell it from the others; all of it stands in the list
/** The spread of one finished day: a heading, and under each tree its number and the first words of its title where there is room. */
export function printDay(c, layout, { heading, sub, items, spread, name, dice }) {
  const p = new Pen(c, layout),
    { g, W, D } = { g: p.g, W: layout.W, D: layout.D },
    { spots, cell, size, title } = spread;
  p.sheet(dice);
  for (let i = 0; i < 12; i++)
    p.wash(-W + dice() * 2 * W, -D + dice() * 2 * D, 3 + dice() * 3, ['#c9f3dd', '#d8e4ff', '#ffdcec', '#e9dcff'][i % 4], 0.5);
  g.fillStyle = '#2b1c4c';
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  let big = layout.tall ? 0.78 : 1.02;
  do p.font(big, 'bold');
  while (g.measureText(heading).width > (W - 1.8) * p.k && (big *= 0.94) > 0.3);
  g.fillText(heading, p.x(title.x), p.y(title.z));
  g.fillStyle = '#5a478c';
  p.font(layout.tall ? 0.46 : 0.56, 'italic');
  g.fillText(sub, p.x(title.x), p.y(title.z + (layout.tall ? 0.72 : 0.95)));
  g.textAlign = 'center';
  const many = items.length > NAMED,
    longest = Math.max(...items.map((t) => String(t.key).length)),
    number = many ? clamp((cell[0] - 0.06) / longest / 0.8, 0.12, 0.44) : 0,
    small = 0.38,
    wide = Math.min(cell[0] - 0.3, 4.6);
  items.forEach((t, i) => {
    const { x, z } = spots[i],
      below = z + 0.14 + number;
    g.fillStyle = 'rgba(40,110,96,.22)';
    g.beginPath();
    g.ellipse(p.x(x), p.y(z), size * 0.34 * p.k, size * 0.1 * p.k, 0, 0, 7);
    g.fill();
    if (many) {
      g.fillStyle = '#2b1c4c';
      p.font(number, 'bold');
      g.fillText(p.fit(t.key, cell[0] - 0.06), p.x(x), p.y(below));
    }
    const lines = Math.min(2, Math.floor((cell[1] - size - number) / (small * 1.2)));
    if (cell[0] < 2.8 || lines < 1 || !t.title) return;
    g.fillStyle = '#5a478c';
    p.font(small, 'italic');
    wrap(p, firstWords(t.title), wide, lines).forEach((l, j) => g.fillText(l, p.x(x), p.y(below + (j + 1) * small * 1.22)));
  });
  p.footer(name, '', layout.tall);
  p.fold();
}
function firstWords(title) {
  const words = String(title).split(/\s+/);
  return words.length > WORDS + 1 ? `${words.slice(0, WORDS).join(' ').replace(/[,:;.–-]+$/, '')}…` : title;
}
/** The text in lines; what finds no room is left out by whole words, as long as one of them is left. */
function wrap(p, text, wide, most) {
  const out = [''];
  for (const w of String(text).split(/\s+/)) {
    const next = out.at(-1) ? `${out.at(-1)} ${w}` : w;
    if (p.g.measureText(next).width <= wide * p.k || !out.at(-1)) out[out.length - 1] = next;
    else if (out.length === most) {
      out[most - 1] = p.g.measureText(`${out.at(-1)}…`).width <= wide * p.k ? `${out.at(-1)}…` : p.fit(next, wide);
      break;
    } else out.push(w);
  }
  return out.map((l) => p.fit(l, wide));
}

/** The edge of the pages: one layer for each day, as thick as the work that was finished on it, with a golden line at every 500th sheet. */
export function printEdge(days, count, dice, gold = '') {
  const c = canvas(1024, 256),
    g = c.getContext('2d');
  g.fillStyle = '#efe4d2';
  g.fillRect(0, 0, 1024, 256);
  let y = 256;
  const list = days.length ? days : count ? [{ count }] : [],
    total = Math.max(
      1,
      list.reduce((n, d) => n + d.count, 0),
    );
  list.forEach((d, i) => {
    const high = (d.count / total) * 256,
      k = i / Math.max(1, list.length - 1);
    g.fillStyle = `hsl(${dayHue(k) * 360} ${66 + 16 * k}% ${i % 2 ? 82 : 70}%)`;
    g.fillRect(0, y - high, 1024, high + 0.5);
    y -= high;
  });
  for (let n = 500; n <= count; n += 500) {
    g.fillStyle = gold;
    g.fillRect(0, 256 - (n / total) * 256 - 2.5, 1024, 5);
  }
  for (let i = 0; i < 260; i++) {
    g.fillStyle = i % 2 ? 'rgba(255,255,255,.2)' : 'rgba(70,40,90,.1)';
    g.fillRect(dice() * 1024, dice() * 256, 40 + dice() * 400, 1);
  }
  return texture(c);
}

/** The wheel behind the hills: the sun is at its top at noon, the moon at midnight. */
export function printSky(dice) {
  const S = 1024,
    c = canvas(S, S),
    g = c.getContext('2d'),
    m = S / 2;
  g.translate(m, m);
  const q = g.createConicGradient(-Math.PI / 2, 0, 0);
  for (const [at, colour] of [
    [0, '#7fd4ff'],
    [0.13, '#a9c9ff'],
    [0.22, '#ff9cc2'],
    [0.28, '#a45ad6'],
    [0.36, '#34216f'],
    [0.5, '#1c1450'],
    [0.64, '#34216f'],
    [0.72, '#7f6be8'],
    [0.79, '#ffb3cf'],
    [0.88, '#b9dcff'],
    [1, '#7fd4ff'],
  ])
    q.addColorStop(at, colour);
  g.fillStyle = q;
  g.beginPath();
  g.arc(0, 0, m, 0, 7);
  g.fill();
  for (let i = 0; i < 24; i++) {
    g.save();
    g.rotate((i * Math.PI) / 12);
    g.fillStyle = i % 2 ? 'rgba(255,255,255,.10)' : 'rgba(40,10,80,.06)';
    g.beginPath();
    g.moveTo(0, 0);
    g.arc(0, 0, m, -Math.PI / 24, Math.PI / 24);
    g.fill();
    g.fillStyle = 'rgba(255,255,255,.8)';
    g.fillRect(-1.5, -m + 6, 3, i % 6 ? 14 : 26);
    g.restore();
  }
  const r = m * 0.8,
    disc = (x, y, R, fill) => {
      g.fillStyle = fill;
      g.beginPath();
      g.arc(x, y, R, 0, 7);
      g.fill();
    };
  g.fillStyle = '#fffbea';
  g.beginPath();
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * TAU,
      R = i % 2 ? 96 : 70;
    g.lineTo(Math.cos(a) * R, -r + Math.sin(a) * R);
  }
  g.fill();
  disc(0, -r, 62, '#fff0a8');
  disc(0, r, 72, '#fdf6ff');
  disc(-29, r - 12, 63, '#2a1c66');
  for (let i = 0; i < 90; i++) {
    const a = Math.PI / 2 + (dice() - 0.5) * 2.3,
      d = m * (0.25 + dice() * 0.72),
      s = 1.5 + dice() * 4;
    g.fillStyle = 'rgba(255,250,235,.9)';
    g.beginPath();
    for (let j = 0; j < 8; j++) {
      const b = (j / 8) * TAU,
        R = j % 2 ? s * 0.4 : s;
      g.lineTo(Math.cos(a) * d + Math.cos(b) * R, Math.sin(a) * d + Math.sin(b) * R);
    }
    g.fill();
  }
  return texture(c);
}

/** The cutting mat on which the book lies. */
export function printDesk(dice) {
  const c = canvas(512, 512),
    g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 900; i++) {
    g.fillStyle = `rgba(20,0,60,${dice() * 0.035})`;
    g.fillRect(dice() * 512, dice() * 512, 60 + dice() * 260, 1 + dice());
  }
  g.strokeStyle = 'rgba(40,10,90,.10)';
  for (let i = 0; i <= 8; i++) {
    g.lineWidth = i % 4 ? 0.8 : 1.8;
    g.beginPath();
    g.moveTo(i * 64, 0);
    g.lineTo(i * 64, 512);
    g.moveTo(0, i * 64);
    g.lineTo(512, i * 64);
    g.stroke();
  }
  return texture(c, { repeat: 9 });
}
/** How bright the inside of a window is at this hour: lamps are lit at night. */
export const lampLight = (hour) => 1 - smooth(Math.sin(((hour - 6) / 12) * Math.PI), -0.2, 0.4);
export const jitter = (key, a, b) => a + (b - a) * steady(key);
