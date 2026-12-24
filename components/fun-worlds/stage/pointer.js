// pointer.js: mouse, finger and wheel on the canvas, told as intentions: point, tap, turn, slide, zoom; and which two taps are one double tap.
const SLIP = { mouse: 4, touch: 9 };                                // pixels a tap may move before it is a drag
const TWICE = 320;                                                  // milliseconds between two taps that mean one

/** Two quick taps on the same thing are a double tap. On two things they are two taps, however quick. Pure: the time is handed in. */
export class Taps {
  #id = null; #time = -Infinity;
  twice(id, time) {
    const yes = id !== null && id === this.#id && time - this.#time < TWICE; this.#id = yes ? null : id; this.#time = time; return yes;
  }
}

export class Pointer {
  #down = new Map(); #moved = false; #gap = 0; #middle = null; #off = new AbortController();

  constructor(canvas, on) {
    this.canvas = canvas; this.on = on; canvas.style.touchAction = 'none';
    const to = (type, f, o = {}) => canvas.addEventListener(type, f, { signal: this.#off.signal, ...o });
    to('pointerdown', this.#press); to('pointermove', this.#move); to('pointerup', this.#release); to('pointercancel', this.#cancel);
    to('pointerleave', (e) => { if (e.pointerType === 'mouse' && !this.#down.size) on.leave(); });
    to('wheel', this.#wheel, { passive: false }); to('contextmenu', (e) => e.preventDefault());
  }
  /** Is a hand on the picture? */
  get busy() { return this.#down.size > 0; }
  #at(e) { const b = this.canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }

  #press = (e) => {
    this.canvas.setPointerCapture?.(e.pointerId); const [x, y] = this.#at(e);
    if (!this.#down.size) this.#moved = false; else this.#moved = true;                    // a second finger never taps
    this.#down.set(e.pointerId, { x, y, x0: x, y0: y, slide: e.button > 0 || e.shiftKey || e.ctrlKey || e.metaKey }); this.#gap = 0; this.on.wake();
  };
  #move = (e) => {
    const [x, y] = this.#at(e), p = this.#down.get(e.pointerId); this.on.wake();
    if (!p) { if (e.pointerType === 'mouse') this.on.move(x, y); return; }
    if (!this.#moved && Math.hypot(x - p.x0, y - p.y0) < (SLIP[e.pointerType] ?? 6)) return;
    if (!this.#moved) { this.#moved = true; p.x = x; p.y = y; return; }                    // the slip itself does not jerk the picture
    const dx = x - p.x, dy = y - p.y; p.x = x; p.y = y;
    if (this.#down.size === 1) (p.slide ? this.on.slide : this.on.turn)(dx, dy); else if (this.#down.size === 2) this.#pinch();
  };
  #pinch() {
    const [a, b] = [...this.#down.values()], gap = Math.hypot(a.x - b.x, a.y - b.y), mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (this.#gap > 0) { this.on.zoom(this.#gap / Math.max(1, gap), mx, my); this.on.slide(mx - this.#middle[0], my - this.#middle[1]); }
    this.#gap = gap; this.#middle = [mx, my];
  }
  #release = (e) => {
    const p = this.#down.get(e.pointerId); this.#down.delete(e.pointerId); this.#gap = 0; if (!p || this.#moved || p.slide) return;
    this.on.tap(p.x0, p.y0, e.pointerType !== 'mouse', e.timeStamp);
  };
  #cancel = (e) => { this.#down.delete(e.pointerId); this.#gap = 0; };
  #wheel = (e) => {
    e.preventDefault(); this.on.wake(); const lines = e.deltaMode === 1 ? 16 : 1, d = Math.max(-120, Math.min(120, e.deltaY * lines));
    this.on.zoom(Math.exp(d * (e.ctrlKey ? 0.009 : 0.0016)), ...this.#at(e));              // ctrl: the pinch of a touchpad
  };
  dispose() { this.#off.abort(); this.#down.clear(); }
}
