// A world with two labels, for the test of the frame: its legend tells how high the bar of progress is that stands in each of them.
import * as THREE from 'three';

const NAMES = ['landing', 'station:build'], legend = [];

export default {
  legend,
  create({ scene }) {
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()));
    return {
      show() {},
      frame() {
        const labels = [...document.querySelectorAll('.fun-label')]; if (legend.length || labels.length < NAMES.length) return;
        const bars = labels.map((l) => ({ sign: '-', means: `${l.querySelector('b').textContent}: ${l.querySelector('i').offsetHeight}` }));
        legend.push(...bars.sort((a) => (a.means.startsWith('Landing') ? -1 : 1)));
      },
      things: () => NAMES.map((id, i) => ({ id, at: { x: i * 8 - 4, y: 0, z: 0 }, size: 1, label: true })), view: () => ({ dist: 24 }),
    };
  },
};
