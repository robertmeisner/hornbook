// A world that breaks, for the drawn test. The address says when: ?when=made, ?when=told, ?when=drawn, or ?when=again: only when it is made a second time.
import * as THREE from 'three';

const when = new URL(import.meta.url).searchParams.get('when');
let made = 0;
const breaks = (now) => { if (when === now) throw new Error(`broke while it was ${now}`); };

export default {
  legend: [],
  create({ scene, kit }) {
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial({ color: kit.ink.violet })));  // half a world is cleaned up too
    breaks('made'); if (made++) breaks('again'); let pictures = 0;
    return {
      show(state, { instant }) { if (!instant) breaks('told'); },
      frame() { if (++pictures > 2) breaks('drawn'); },
      things: () => [], view: () => ({ dist: 5 }),
    };
  },
};
