// left-out.js: the sign of a world that has no room to draw every open task. It says how many are missing, so that nobody takes the picture for all of them.
export class LeftOut {
  /**
   * at: where the sign stands. text: why, in the words of the world. more: `side` or `anchor` of the thing.
   * A phone reads only the number: a label is one line, and with the reason it is wider than the page and never shown.
   */
  constructor(kit, at, text, more = {}) {
    this.text = kit.tall ? '' : text; this.thing = { id: 'extra:left-out', at, size: 1, label: true, rank: 540, side: 'below', ...more, words: null };
  }
  /** Puts the sign among the things when `n` open tasks were not drawn in the last picture. */
  things(out, n) {
    if (!n) return;
    this.thing.words = { head: `${n.toLocaleString('en-GB')} open ${n === 1 ? 'task' : 'tasks'} not drawn`, text: this.text };
    out.push(this.thing);
  }
}
