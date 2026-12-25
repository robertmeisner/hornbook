// A world that takes notes, for the drawn test: what was on show when it was made, and what it is told.
import * as THREE from 'three';

const { fun } = window;

export default {
  legend: [],
  create({ scene, kit }) {
    fun.notes = { made: { behind: fun.stage.current?.id ?? null, opacity: document.querySelector('canvas').style.opacity, pictures: fun.stage.info().pictures },
      told: [] };
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: kit.ink.violet })));
    return {
      show(state, { since, moments, instant }) { fun.notes.told.push({ since, instant, nth: moments.map((m) => m.nth) }); },
      frame() {}, things: () => [], view: () => ({ dist: 5 }),
    };
  },
};
