// DH-2953: the pop-up book has one pile of paper for everything in it. When there are more tasks than paper it says how many boats are missing.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene } from './fun-world-scene.mjs';
import { crowded } from './fun-world-crowd.mjs';

const { default: popup } = await import('../components/fun-worlds/worlds/popup/index.js'); // after the scene, which says what `three` is

test('with more open tasks than paper a sign says how many are not drawn, and with fewer there is none', () => {
  for (const tall of [false, true]) {
    const when = tall ? 'on a phone' : 'on a wide page', scene = new Scene(popup, crowded(300, 'ready'), { tall });
    const said = () => [...scene.things().values()].filter((t) => t.words && /not drawn/.test(`${t.words.head} ${t.words.text}`));
    const boats = () => [...scene.live.bits.pools].filter(([kind]) => kind.startsWith('boat.')).reduce((n, [, p]) => n + p.shown, 0);
    try {
      scene.run(8); assert.equal(boats(), 300, when); assert.deepEqual(said(), [], `${when}: all are drawn`);
      scene.show(crowded(1700, 'ready'), { seconds: 1 }); const left = 1700 - boats(), signs = said(); assert.ok(left > 200, `${when}: ${left} are left out`);
      assert.equal(signs.length, 1, `${when}: one sign for the tasks that are not drawn`);
      assert.equal(signs[0].words.head.replace(',', '').split(' ')[0], String(left), when); assert.equal(signs[0].label, true, when);
      scene.show(crowded(300, 'ready'), { seconds: 1 }); assert.deepEqual(said(), [], `${when}: the sign goes with the crowd`);
    } finally { scene.end(); }
  }
});
