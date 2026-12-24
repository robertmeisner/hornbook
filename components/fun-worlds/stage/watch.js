// watch.js: does the picture in the frame still live? The frame gives a sign of life again and again and counts the pictures it has drawn. Pure: the
// clock is handed in, and so is how long the page has patience.
export class Watch {
  #last; #sign; #picture; #drawn = -1; #patience; #nap;
  /** patience: milliseconds without a sign or without a new picture; nap: when two looks lie further apart than this, the page itself was away. */
  constructor(now, { patience, nap }) { this.#patience = patience; this.#nap = nap; this.#last = now; this.begin(now); }
  /** The frame has said that it lives. drawn: how many pictures it has drawn, or null while they do not count. */
  alive(now, drawn = null) { this.#sign = now; if (drawn !== null && drawn !== this.#drawn) { this.#drawn = drawn; this.#picture = now; } }
  /** It has all the time again: another world was asked for, or nobody could look. */
  begin(now) { this.#sign = this.#picture = now; }
  /**
   * Asked again and again. 'silent': the frame gives no sign; 'empty': it does but draws nothing; null: all is well.
   * seen: somebody can see the page; draws: there is something to draw.
   */
  check(now, { seen, draws }) {
    if (!seen || now - this.#last > this.#nap) this.begin(now); if (!draws) this.#picture = now; this.#last = now;
    if (now - this.#sign > this.#patience) return 'silent';
    return now - this.#picture > this.#patience && now - this.#sign <= this.#nap ? 'empty' : null;     // without a fresh sign it may be silent: wait
  }
}
