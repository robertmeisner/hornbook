// stage-pace.js: when the next picture is due and how fine it may be. Pure apart from the clock that is handed in.
const STEPS = [1, 0.84, 0.68, 0.54];                                // shares of the full pixel ratio
const SLOW = 22, GOOD = 17.5, CALM = 80;                            // milliseconds per picture: too slow, good enough to try finer, reduced motion

export class Pace {
  constructor(still = false) { this.still = still; this.step = 0; this.fps = 60; this.count = 0; this.changed = false; this.last = 0; this.until = 0;
    this.clock = 0; this.mean = 16; this.bad = this.good = 0; this.wary = 600; }
  get quality() { return STEPS[this.step]; }
  /** Something happened: in reduced motion too, pictures come smoothly for some seconds. */
  wake(seconds = 0.6) { this.until = Math.max(this.until, this.clock + seconds * 1000); }

  /** Seconds for the next picture, or 0 when none is due. */
  next(ms, moving = false) {
    const gap = ms - this.last; this.clock = ms; this.changed = false;
    if (!this.last || gap > 1000) { this.last = ms; this.count++; return 1 / 60; }                      // the first one, or back from a hidden tab
    if (gap < (this.still && !moving && ms > this.until ? CALM : 12)) return 0;                        // no more than about 60 a second on fast screens
    this.last = ms; this.count++; if (gap < 200) { this.mean += (gap - this.mean) * 0.05; this.fps = 1000 / this.mean; }
    if (!this.still && this.count > 90) this.#judge();
    return Math.min(0.05, gap / 1000);
  }
  /** Coarser after about a second of slow pictures; finer only after a long good time, and more rarely each time that did not last. */
  #judge() {
    if (this.mean > SLOW) { this.bad++; this.good = 0; } else { this.bad = 0; this.good = this.mean < GOOD ? this.good + 1 : 0; }
    if (this.bad > 50 && this.step < STEPS.length - 1) { this.step++; this.bad = 0; this.wary = Math.min(20000, this.wary * 2); this.changed = true;
      this.mean = 17; }
    else if (this.good > this.wary && this.step > 0) { this.step--; this.good = 0; this.changed = true; }
  }
}
