// prints.js: what is printed around the pages: their edge, the wheel of the hours, the desk.
import { TAU } from '../../stage/kit/ease.js';
import { canvas, texture, dayHue } from './sheets.js';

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
