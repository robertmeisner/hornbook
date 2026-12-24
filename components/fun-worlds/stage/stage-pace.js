// stage-pace.js: when the next picture is due and how fine it may be. Pure: the clock is handed in, so a test can set it.
//
// A browser asks once for each picture of the screen, 60 to 240 times a second. The stage draws at every one, every second, third or fourth of
// them, so that 30 to 60 evenly spaced pictures a second come out on every screen.
const STEPS = [1, 0.84, 0.68, 0.54];                                // shares of the full pixel ratio
const LEAST = 1000 / 60;                                            // milliseconds between two pictures: never fewer
const LATE = 1.3, GOOD = 1.06;                                      // times the chosen pace: too slow, good enough to try finer
const CALM = 80;                                                    // milliseconds between two pictures in reduced motion while nothing happens
const SEEN = 40;                                                    // so many of the last calls tell how fast the screen is

export class Pace {
  #still; #gaps = []; #n = 0; #asked = 0; #last = 0; #until = 0; #clock = 0; #mean = LEAST; #bad = 0; #good = 0; #wary = 600; #step = 0; #screen = LEAST;
  #full = 0; #floor = 0;                                            // the pace at full resolution before it got coarser; the pace that coarser pictures did not beat
  constructor(still = false) { this.#still = still; this.count = 0; this.changed = false; }
  /** Pictures a second, the share of the full pixel ratio, and the milliseconds the stage wants between two pictures. */
  get fps() { return 1000 / this.#mean; }
  get quality() { return STEPS[this.#step]; }
  get every() { return this.#screen * Math.max(1, Math.ceil(LEAST / this.#screen - 0.12)); }
  /** Something happened: in reduced motion too, pictures come smoothly for some seconds. */
  wake(seconds = 0.6) { this.#until = Math.max(this.#until, this.#clock + seconds * 1000); }

  /** Seconds since the last picture when the next one is due at `ms`, or 0 when none is. moving: a hand or a flight moves the eye. */
  next(ms, { moving = false, hidden = false } = {}) {
    this.changed = false; this.#clock = ms; if (hidden) { this.#last = this.#asked = 0; return 0; }
    if (this.#asked) this.#measure(ms - this.#asked); this.#asked = ms;
    const gap = ms - this.#last;
    if (!this.#last || gap > 1000) { this.#last = ms; this.count++; return LEAST / 1000; }          // the first one, or back from a hidden page
    const rests = this.#still && !moving && ms > this.#until, every = this.every;
    if (gap < (rests ? CALM : every - this.#screen / 2)) return 0;
    this.#last = ms; this.count++; if (gap < 200) this.#mean += (gap - this.#mean) * 0.05;
    if (!this.#still && this.count > 90) this.#judge(every);
    return Math.min(0.05, gap / 1000);
  }
  /** How long the screen shows one picture. Most of the last calls were late when drawing is slow, so the quicker ones tell. */
  #measure(gap) {
    if (gap > 200 || gap <= 0) return; this.#gaps[this.#n++ % SEEN] = gap; if (this.#n > 12 && this.#n % 10) return;
    this.#screen = Math.min(LEAST, [...this.#gaps].sort((a, b) => a - b)[Math.floor(this.#gaps.length * 0.3)]);
  }
  /**
   * Coarser after about a second of late pictures; finer only after a long good time, and more rarely each time that did not last. When even the coarsest
   * pictures are not 5 % quicker, drawing is not what takes the time: some browsers give 30 pictures a second and no more. Then all steps are taken back,
   * and only a pace that is slower still counts as late. Every step is tried first, because a screen may show a gain only with the second one.
   */
  #judge(every) {
    if (this.#mean > Math.max(every, this.#floor) * LATE) { this.#bad++; this.#good = 0; }
    else { this.#bad = 0; if (this.#mean < every * GOOD) { this.#good++; this.#floor = 0; } else this.#good = 0; }
    if (this.#step === STEPS.length - 1) {
      if (this.#bad > 70 && this.#mean > this.#full * 0.95) { this.#floor = this.#full; this.#set(0); }
    } else if (this.#bad > 50) {
      if (!this.#step) this.#full = this.#mean;
      this.#set(this.#step + 1); this.#wary = Math.min(20000, this.#wary * 2); this.#mean = every;
    }
    if (this.#good > this.#wary && this.#step > 0) this.#set(this.#step - 1);
  }
  #set(step) { this.#step = step; this.#bad = this.#good = 0; this.changed = true; }
}
