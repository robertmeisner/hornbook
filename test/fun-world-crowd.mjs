// More open tasks than a 3D world draws (DH-2953): the facts of such an hour, and what the world must say then. The test file of each world with a limit asks it.
import assert from 'node:assert/strict';
import { Scene } from './fun-world-scene.mjs';
import { moments } from '../components/fun-worlds/sample.js';

/** The same moment with `n` things that wait for the person, one alarm for each, and nothing that failed or stopped, here or in another project. */
export function waiting({ state, ...sample }, n) {
  const things = Array.from({ length: n }, (_, i) => state.tasks[i % state.tasks.length]).map((t) => ({ kind: 'needs', target: 'needs', words: `${t.key} waits for a person`, task: t.key, title: t.title, action: 'Accept' }));
  return { ...sample, state: { ...state, project: { ...state.project, needsYou: n }, alarms: things, trouble: false, others: state.others.filter((p) => !p.failed && !p.stopped) } };
}
/** The busy sample with exactly `n` open tasks, all of them at one station and none with an agent; no other project stands beside it. */
export function crowded(n, station) {
  const { state, flows, finished } = moments.busy, like = state.tasks.find((t) => t.station === station);
  const tasks = Array.from({ length: n }, (_, i) => ({ ...like, id: `task:MANY-${i}`, key: `MANY-${i}`, agent: null, stopped: false })), keys = tasks.map((t) => t.key);
  const stations = state.stations.map((s) => (s.key === 'done' || s.key === 'version' ? s : { ...s, agents: [], count: s.key === station ? n : 0, tasks: s.key === station ? keys : [] }));
  return { flows, finished, state: { ...state, tasks, stations, agents: [], others: [], landing: station === 'landing' ? { ...state.landing, tasks: keys } : null } };
}
const said = (scene) => [...scene.things().values()].filter((t) => t.words && /not drawn/.test(`${t.words.head} ${t.words.text}`));

/** A world that draws at most `most` tasks at this station says once how many it leaves out, and nothing while all of them are drawn. asks: so many
 * things wait for the person meanwhile. */
export function saysWhatItLeavesOut(def, { station = 'ready', most, asks = 0 }) {
  for (const tall of [false, true]) {
    const when = `${tall ? 'on a phone' : 'on a wide page'}, ${station}, ${asks} waiting`, told = (n) => waiting(crowded(n, station), asks), scene = new Scene(def, told(most), { tall });
    try {
      const tell = (n) => { scene.show(told(n), { seconds: 1 }); return said(scene); };
      assert.deepEqual(tell(most), [], `${when}: ${most} tasks are all drawn, so there is no sign`);
      const signs = tell(most + 37); assert.equal(signs.length, 1, `${when}: one sign for the tasks that are not drawn`);
      assert.match(signs[0].words.head, /^37 /, when); assert.equal(signs[0].label, true, `${when}: it is read without pointing at it`);
      if (tall) assert.ok(`${signs[0].words.head} ${signs[0].words.text}`.length < 36, `${when}: a label is one line, and a longer one finds no place on a phone`);
      assert.equal([...scene.things().keys()].filter((id) => id.startsWith('task:')).length, most + 37, `${when}: the others can still be found in the list`);
      assert.match(tell(most + 1)[0].words.head, /^1 open task /, when);
      assert.deepEqual(tell(20 < most ? 20 : 3), [], `${when}: the sign goes with the crowd`);
    } finally { scene.end(); }
  }
}
