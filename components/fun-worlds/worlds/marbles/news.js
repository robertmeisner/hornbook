// news.js: what is shown of an event: a small light where it happened, and what the machine does then.
import * as THREE from 'three';

const SPOT = new THREE.Vector3();

export class News {
  constructor(world) {
    Object.assign(this, { world, loud: 0 });
  }
  /** Where those stood who go now: asked before the new state is drawn. */
  before(moments) {
    return new Map(moments.filter((m) => m.kind === 'agent-end').map((m) => [m, this.world.at(m.target)?.clone()]));
  }
  /** Each event at its place. */
  play(m, left) {
    const { world } = this,
      { kit, drum, works, done, cat, plan } = world,
      { ink, lights, sparks } = kit,
      at = m.kind.startsWith('agent-') ? (left ?? world.at(m.target)) : (world.at(m.target) ?? world.at(m.place));
    if (m.task) {
      const roll = world.tasks.where(`task:${m.task}`);
      if (roll) cat.watch(roll);
    }
    const film = kit.pace > 1; // fifteen shows a second: each a small one, and only one big one at a time
    if (m.kind === 'new' && at) lights.stamp(at, film ? 1 : 1.6, ink.cyan, 'burst', 1.2);
    else if (m.kind === 'move' && m.back) lights.stamp(at ?? SPOT, film ? 1 : 1.4, ink.amber);
    else if (m.kind === 'done') {
      SPOT.set(plan.column.x, done.level, plan.column.z + plan.column.r * 0.6);
      lights.stamp(SPOT, film ? 1.2 : 2.2, ink.mint, 'ring', 1.6);
    } else if (m.kind === 'agent-start' && at) lights.stamp(at, film ? 1 : 1.9, ink.pale, 'ring', 1);
    else if (m.kind === 'agent-step' && at) {
      lights.stamp(at, 1.5, ink.pale, 'burst', 0.9);
      const t = world.stages.get(m.agent);
      if (t) t.speed += 2.2;
    } else if (m.kind === 'agent-end' && at) {
      lights.stamp(at, film ? 0.7 : 2, ink.mint, 'burst', 1.2);
      if (!film) sparks.burst(at, ink.mint, 14, 1.4, { size: 0.08 });
    } else if (m.kind === 'agent-stop' && at) {
      lights.stamp(at, film ? 1.8 : 3, ink.red, 'burst', 1.6);
      lights.stamp(at, film ? 2 : 3.4, ink.red, 'ring', 1.8);
    } else if (m.kind === 'landing') drum.play('landing');
    else if (m.kind === 'landed') {
      drum.play('landed');
      works.clock?.call();
      if (this.#mayShine(1.8)) lights.stamp(drum.front, film ? 5 : 7, ink.mint, 'ring', 1.8);
    } else if (m.kind === 'dropped') {
      drum.play('dropped');
      if (this.#mayShine(1.6)) lights.stamp(drum.front, film ? 4 : 6, ink.amber, 'ring', 1.6);
    } else if (m.kind === 'test-failed') {
      lights.stamp(drum.hurt, 5, ink.red, 'burst', 1.8);
      lights.stamp(drum.hurt, 6, ink.red, 'ring', 2);
    } else if (m.kind === 'needs') lights.stamp(works.tray.thing.at, 3, ink.amber, 'ring', 2);
    else if (m.kind === 'release') this.version();
  }
  /** In the replay one big light has to be over before the next one begins. */
  #mayShine(seconds) {
    const { kit } = this.world;
    if (kit.pace > 1 && kit.now < this.loud) return false;
    this.loud = kit.now + seconds;
    return true;
  }
  /** A new version: the bell over the column rings, a wave of light runs down through everything that is done. */
  version() {
    const { kit, works, done } = this.world,
      { ink } = kit,
      B = works.bell.position,
      film = kit.pace > 1;
    if (works.halo > 0.5) return;
    works.ring();
    done.ring();
    SPOT.set(B.x, B.y - 0.3, B.z - 0.6); // behind the bell, which stays dark against its light
    if (this.#mayShine(1.6)) kit.lights.stamp(SPOT, film ? 4 : 6, ink.gold, 'ring', 1.8);
    kit.sparks.burst(SPOT, ink.gold, film ? 16 : 46, 3.4, { size: 0.1, seconds: 1.9, up: 0.6 });
  }
}
