// signs.js: what an agent's stage says: a lamp for each step of the run, one on top for the last sign of life, the task on the box and the work over the arch.
import * as THREE from 'three';

const LAMPS = 9,
  WORDS = 24, // with more stages than this only the task and "Stopped" are written: the letters of one world are limited, and the figure shows the work
  AT = new THREE.Matrix4(),
  P = new THREE.Vector3(),
  WORK = {
    draft: 'Writing',
    question: 'Questions',
    settle: 'Settling',
    build: 'Build',
    repair: 'Repair',
    review: 'Review',
    check: 'Check',
    merge: 'Merge',
  };

export class Signs {
  constructor(kit, beads, ink) {
    Object.assign(this, { kit, beads, ink: new THREE.Color(ink) });
  }
  drop(key) {
    this.kit.letters.drop(`id ${key}`);
    this.kit.letters.drop(`sign ${key}`);
  }
  /** The lamp on top is mint, amber after a long silence, red when the agent stopped, and out when nobody knows. */
  lamps(t, time) {
    const { kit, beads } = this,
      { ink, lights } = kit,
      a = t.agent,
      k = t.size,
      { x, y, z } = t.at,
      n = Math.min(LAMPS, a.steps.length),
      known = a.stopped || a.life !== null,
      alive = a.stopped ? ink.red : !known ? ink.pale : a.life < 0.5 ? ink.amber : ink.mint,
      beat = kit.still ? 0.8 : 0.6 + 0.3 * Math.sin(time * (1 + t.life * 2.6) + t.phase);
    P.set(x, y + 2.12 * k, z - 0.44 * k);
    beads.add(P.x, P.y, P.z, 0.055 * k, alive, known ? 0.75 + 0.25 * beat : 0, known ? 1 : 0.4);
    if (known) lights.glow(P, 0.42 * k, alive, 0.5 * beat);
    P.set(x, y + 1.35 * k, z - 0.3 * k);
    if (!a.stopped) lights.glow(P, 1.15 * k, ink.kind(a.kind), (0.12 + 0.2 * t.life) * t.pop);
    for (let j = 0; j < n; j++) {
      const now = j === a.step,
        past = j < a.step,
        colour = now ? (ink.agent(a)) : past ? ink.mint : ink.violet;
      P.set(x + (j - (n - 1) / 2) * Math.min(0.15, 1.1 / n) * k, y + 0.53 * k, z + 0.545 * k);
      beads.add(P.x, P.y, P.z, (now ? 0.046 : 0.032) * k, colour, now ? 1 : past ? 0.7 : 0, now || past ? 1 : 0.45);
      if (now) lights.glow(P, 0.2 * k, colour, 0.7 * beat);
    }
  }
  /** many: how many stages there are. On a phone only the number of the task has room; the labels of the page say the rest. */
  words(t, many) {
    const { kit, ink } = this,
      a = t.agent,
      { x, y, z } = t.at,
      k = t.size,
      { tall } = kit;
    if (t.pop < 0.6) return this.drop(t.key);
    const task = (tall ? a.task?.split('-').at(-1) : a.task) ?? 'No task';
    kit.letters.set(`id ${t.key}`, task, AT.makeTranslation(x, y + 0.285 * k, z + 0.54 * k), {
      size: (tall ? 0.36 : 0.27) * k,
      colour: ink,
      width: 1.08 * k,
    });
    if (many > WORDS && !a.stopped) return kit.letters.drop(`sign ${t.key}`);
    const word = a.stopped ? 'Stopped' : (WORK[a.kind] ?? 'At work') + (a.round > 1 ? ` ${a.round}` : '');
    kit.letters.set(`sign ${t.key}`, word, AT.makeTranslation(x, y + 1.815 * k, z - 0.29 * k), {
      size: (tall ? 0.25 : 0.2) * k,
      colour: ink,
      width: 0.94 * k,
    });
  }
}
