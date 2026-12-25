// sheets.js: the paper itself: empty sheets, their grain, and how a drawing becomes a picture on them.
import * as THREE from 'three';
import { TAU, smooth } from '../../stage/kit/ease.js';
import { steady } from './chance.js';

export const SERIF = 'Georgia, "Iowan Old Style", "Times New Roman", serif';
export const PAPER = '#f9f1e4';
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
/** How bright the inside of a window is at this hour: lamps are lit at night. */
export const lampLight = (hour) => 1 - smooth(Math.sin(((hour - 6) / 12) * Math.PI), -0.2, 0.4);
export const jitter = (key, a, b) => a + (b - a) * steady(key);
