// day-print.js: the spread of one finished day.
import { clamp } from '../../stage/kit/ease.js';
import { Pen } from './pen.js';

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
