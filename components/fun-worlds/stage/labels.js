// labels.js: the one layer of labels for all worlds. labels-place.js decides where they stand; here they are made, measured, moved and faded.
//
// Calm comes from three habits: a label hangs on a loose lead, so small movements of its thing do not move it; one that loses its place fades out
// and comes back at a new one instead of jumping; and one that just went waits a moment before it returns. When the eye rests, labels that had to take
// a second-best place glide to the one they wish for, one at a time. A failure is never faded in: it is there at once.
import { clamp } from './kit/ease.js';
import { doorOf, placeAll, stands, wishedPlace } from './labels-place.js';

const LEAD = 9, LOOK_AGAIN = 0.14, WAIT = 0.7;
const REST = 1.2;                                                   // seconds without a move of the eye, after which labels may go to better places
const STYLE = `
.fun-labels { position: absolute; inset: 0; overflow: hidden; pointer-events: none; contain: strict;
  font: 500 12px/1.25 "Inter Tight", Inter, "Segoe UI", system-ui, sans-serif; }
.fun-label { position: absolute; left: 0; top: 0; padding: 5px 10px 6px; border-radius: 10px; white-space: nowrap; opacity: 0;
  will-change: transform, opacity;
  color: #cfc6ea; background: rgb(17 13 34 / .8); box-shadow: 0 0 0 1px rgb(190 170 255 / .16); }
.fun-label b { font-weight: 680; color: #f6f2ff; font-variant-numeric: tabular-nums; } .fun-label span { font-variant-numeric: tabular-nums;
  } .fun-label span:not(:empty) { margin-left: .4em; }
.fun-label i { display: block; height: 3px; margin: 5px 0 1px; border-radius: 2px; background: linear-gradient(90deg, #ff4fa3, #8b5cff, #36c9ff);
  transform-origin: 0 50%; } .fun-label i[hidden] { display: none; }
.fun-label.plain { padding: 3px 7px 4px; background: rgb(12 9 26 / .5); box-shadow: none; }
.fun-label.big { font-size: 13px; } .fun-label.big b { font-size: 16px; letter-spacing: -.01em; }
.fun-label.still { color: #a79fc0; } .fun-label.still b { color: #cfc8e2; }
.fun-label.wait { background: #ffb547; color: #3a2200; box-shadow: none; } .fun-label.wait b { color: #241400; }
.fun-label.bad { background: #d8203a; color: #ffe9ec; box-shadow: 0 0 0 1px rgb(255 190 200 / .5); } .fun-label.bad b { color: #fff; }
.fun-label.chosen { box-shadow: 0 0 0 1.5px currentColor; }
[data-look="light"] .fun-label { color: #554a78; background: rgb(253 251 255 / .88); box-shadow: 0 0 0 1px rgb(80 50 150 / .14);
  } [data-look="light"] .fun-label b { color: #1b1236; }
[data-look="light"] .fun-label.plain { background: rgb(250 247 255 / .62); box-shadow: none; } [data-look="light"] .fun-label.still { color: #7d7499;
  } [data-look="light"] .fun-label.still b { color: #5b5278; }
[data-look="light"] .fun-label.wait { background: #ffb02e; color: #3a2200; } [data-look="light"] .fun-label.bad { background: #cc1430; color: #fff;
  } [data-look="light"] .fun-label.bad b { color: #fff; }
[data-look="light"] .fun-label.chosen { box-shadow: 0 0 0 1.5px currentColor; }
.fun-labels[data-narrow] { font-size: 11.5px; } .fun-labels[data-narrow] .fun-label { padding: 4px 8px 5px;
  } .fun-labels[data-narrow] .fun-label.plain { padding: 2px 5px 3px; }
`;

export class Labels {
  /** still: people asked for less motion, so a label is at its place at once and never glides there. */
  constructor(host, still = false) {
    this.host = host; this.still = still; this.all = new Map(); this.clock = 0; this.again = 0; this.rested = 0;
    // the same facts stand in the list
    this.layer = document.createElement('div'); this.layer.className = 'fun-labels'; this.layer.setAttribute('aria-hidden', 'true');
    this.style = document.createElement('style'); this.style.textContent = STYLE; host.append(this.style, this.layer);
  }
  look(name) { this.layer.dataset.look = name; this.host.dataset.look = name; }
  narrow(on) { this.layer.toggleAttribute('data-narrow', on); for (const l of this.all.values()) l.sign = null; }
  clear() { for (const l of this.all.values()) l.box.remove(); this.all.clear(); }

  #make(id) {
    const box = document.createElement('div'), head = document.createElement('b'), text = document.createElement('span'), bar = document.createElement('i');
    box.append(head, text, bar); this.layer.append(box);
    const l = { id, box, head, text, bar, x: 0, y: 0, dx: 0, dy: 0, alpha: 0, on: false, glides: false, free: 0, sign: null, w: 60, h: 24 };
    this.all.set(id, l); return l;
  }
  /** New words are written for all labels first and measured after that, so that the page is laid out once. */
  #write(items) {
    const fresh = [];
    for (const it of items) {
      const l = this.all.get(it.id) ?? this.#make(it.id), w = it.words, share = w.share === undefined ? -1 : Math.round(w.share * 100);
      l.item = it; l.seen = this.clock;
      const sign = `${it.style}|${w.head}|${w.text}|${w.tone ?? ''}|${share}|${it.chosen ? 1 : 0}`;
      if (l.sign === sign) continue;
      l.sign = sign; l.head.textContent = w.head; l.text.textContent = w.text; l.bar.hidden = share < 0;
      if (share >= 0) l.bar.style.transform = `scaleX(${share / 100})`;
      l.box.className = `fun-label ${it.style} ${w.tone ?? ''} ${it.chosen ? 'chosen' : ''}`; fresh.push(l);
    }
    for (const l of fresh) { l.w = l.box.offsetWidth; l.h = l.box.offsetHeight; }
  }

  /**
   * One picture. items: [{ id, x, y, r, rank, must, side, style, chosen, words }] in pixels, the page's free frame and walls as rectangles,
   * `things` circles that had better stay visible. `quiet`: a flight is under way, only what must be seen stays; `moves`: the eye is not at rest.
   */
  frame(dt, items, { walls, frame, things, most, reach, quiet = false, moves = false }) {
    this.clock += dt; this.rested = moves ? this.clock : this.rested; this.#write(items);
    const live = [];
    for (const [id, l] of this.all) {
      if (l.seen !== this.clock) { l.on = false; if (l.alpha < 0.03) { l.box.remove(); this.all.delete(id); continue; } }
      else if (quiet && !l.item.must) l.on = false; else live.push(l);
      this.#hang(l, dt);
    }
    if (this.again < this.clock || this.#clash(live, walls, frame)) { this.again = this.clock + LOOK_AGAIN;
      this.#settle(live, { walls, frame, things, most, reach }); if (this.clock - this.rested > REST) this.#improve(live, { walls, frame, things }); }
    for (const l of this.all.values()) {
      const goal = l.on ? 1 : 0; if (l.on && l.item.words.tone === 'bad') l.alpha = 1;
      l.alpha = clamp(l.alpha + Math.sign(goal - l.alpha) * dt / (goal ? 0.26 : 0.14));
      if (!l.on && l.alpha < 0.03 && l.stood) { l.stood = false; l.free = this.clock + (l.item.chosen ? 0 : WAIT); }
      l.box.style.opacity = l.alpha.toFixed(2); if (l.alpha > 0) l.box.style.transform = `translate3d(${Math.round(l.x)}px, ${Math.round(l.y)}px, 0)`;
    }
  }
  #rect(l) { return [l.x, l.y, l.x + l.w, l.y + l.h]; }

  /** The label follows its thing on a loose lead. */
  #hang(l, dt) {
    if (!l.on && !l.stood) return;
    const x = l.item.x + l.dx, y = l.item.y + l.dy, ex = x - l.x, ey = y - l.y; if (this.still) { l.x = x; l.y = y; l.glides = false; return; }
    const far = Math.hypot(ex, ey), lead = l.glides ? 0 : LEAD;
    if (far > lead) { const k = (1 - lead / far) * (1 - Math.exp(-dt * (l.glides ? 6 : 12))); l.x += ex * k; l.y += ey * k; }
    if (far < 1) l.glides = false;
  }
  #clash(live, walls, frame) {
    const taken = [...walls];
    for (const l of live) if (l.on) { const b = this.#rect(l); if (!stands(b, taken, frame)) return true; taken.push(b); }
    return false;
  }
  #settle(live, { walls, frame, things, most, reach }) {
    // one that fades out keeps its place until it is gone
    const going = []; for (const l of this.all.values()) if (!l.on && l.alpha > 0.06) going.push(this.#rect(l));
    const ask = live.filter((l) => l.on || (l.alpha < 0.03 && l.free <= this.clock))
      .map((l) => ({ ...l.item, w: l.w, h: l.h, box: l.on ? this.#rect(l) : null, rank: l.item.rank + (l.on ? 2 : 0) }));
    const got = placeAll(ask, { walls: [...walls, ...going], frame, things, most, reach });
    for (const a of ask) {
      const l = this.all.get(a.id), box = got.get(a.id);
      if (l.on) { if (box !== a.box) l.on = false; continue; }         // lost its place: fade out, and come back somewhere else
      if (!box) { l.free = this.clock + WAIT * 0.6; continue; }
      l.on = l.stood = true; l.x = box[0]; l.y = box[1]; l.dx = box[0] - a.x; l.dy = box[1] - a.y;
    }
  }

  /** One label that does not stand where it wishes to goes there, if that place is free. */
  #improve(live, { walls, frame, things }) {
    for (const l of live) {
      if (!l.on || l.glides || !l.item.side) continue;
      const taken = [...walls, ...live.filter((o) => o.on && o !== l).map((o) => this.#rect(o))],
        box = wishedPlace({ ...l.item, w: l.w, h: l.h, box: this.#rect(l) }, { taken, things, frame });
      if (!box || Math.hypot(box[0] - l.x, box[1] - l.y) < LEAD * 2) continue;
      l.dx = box[0] - l.item.x; l.dy = box[1] - l.item.y; l.glides = true; return;
    }
  }

  /** The leads that help: only where a label does not stand right beside its thing. */
  leads(overlay, tone) {
    for (const l of this.all.values()) {
      const it = l.item; if (l.alpha < 0.05 || !it) continue;
      const [ex, ey] = doorOf(this.#rect(l), it.x, it.y), far = Math.hypot(ex - it.x, ey - it.y); if (far < it.r + 13) continue;
      const k = Math.min(1, Math.max(0, (it.r + 3) / far)), t = it.words.tone === 'bad' ? tone.bad : it.words.tone === 'wait' ? tone.wait : tone.plain;
      const x = it.x + (ex - it.x) * k, y = it.y + (ey - it.y) * k; overlay.line(ex, ey, x, y, t, l.alpha * 0.75); overlay.dot(x, y, 2, t, l.alpha * 0.9);
    }
  }
  /** The id of the thing whose label is at this point of the page, or null: who touches a label means its thing. */
  at(x, y) {
    for (const l of this.all.values()) if (l.on && x >= l.x && x <= l.x + l.w && y >= l.y && y <= l.y + l.h) return l.id;
    return null;
  }
  /** For tests and looks: where every label stands that can be read. */
  standing() { return [...this.all.values()].filter((l) => l.alpha > 0.5).map((l) => ({ id: l.id, text: l.box.textContent,
    box: this.#rect(l).map(Math.round) })); }
  dispose() { this.clear(); this.layer.remove(); this.style.remove(); }
}
