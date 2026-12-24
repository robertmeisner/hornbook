// echo.js: which of many equal events at one place in one breath this one is. In a replay eight builds can stop in one second: a world shows the first
// one loud (`nth` is 1) and the others small, or its picture is one white blot. Pure apart from the clock that is handed in.
const BREATH = 1.2;                                                 // seconds

export class Echo {
  #heard = new Map();
  /** The same moments, each with `nth`: its number among those of its kind and place since the first one, for as long as a breath lasts. */
  number(moments, now) {
    return moments.map((m) => {
      const key = `${m.kind} ${m.place}`; let h = this.#heard.get(key);
      if (!h || now - h.since > BREATH) this.#heard.set(key, h = { since: now, n: 0 });
      return { ...m, nth: ++h.n };
    });
  }
}
