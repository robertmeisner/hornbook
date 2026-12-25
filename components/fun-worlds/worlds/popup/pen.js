// pen.js: the pen that writes on a spread.
import { TAU } from '../../stage/kit/ease.js';
import { SERIF, PAPER } from './sheets.js';

/** A pen on a spread that writes in the units of the book: x, z as they stand on the page. */
export class Pen {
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
    const called = this.fit(name, 4),
      from = Math.max(3.4, 0.9 + g.measureText(called).width / this.k); // here the alphabet begins, behind a long name
    g.fillText(called, this.x(-W + 0.55), y);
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
      g.fillText(s, this.x((left ? -W + from : 1.1) + ((W - (left ? from + 1.3 : 4.7)) * ((left ? i : i - half) + 0.5)) / n), y);
    });
  }
  fit(text, wide) {
    let t = String(text ?? '');
    if (this.g.measureText(t).width <= wide * this.k) return t;
    while (t.length > 2 && this.g.measureText(`${t}…`).width > wide * this.k) t = t.slice(0, -1).trimEnd();
    return `${t}…`;
  }
}
