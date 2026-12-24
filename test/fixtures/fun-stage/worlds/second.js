// A second small world for the drawn test: other shapes, a picture of its own, letters and own shaders, so that each kind of thing must be cleaned up.
import * as THREE from 'three';

const KEYS = ['idea', 'refine', 'ready', 'build', 'review', 'waiting', 'landing', 'accept', 'done', 'version'];
const spot = (key) => new THREE.Vector3((KEYS.indexOf(key) - 4.5) * 4, 0, 0);

export default {
  legend: [{ sign: '▲', means: 'A cone is a station.' }],
  create({ scene, kit }) {
    const dots = new THREE.DataTexture(new Uint8Array([255, 90, 200, 255, 90, 200, 255, 255]), 2, 1); dots.needsUpdate = true;
    const spots = Object.fromEntries(KEYS.map((key) => [key, spot(key)])), paths = { 'idea>version': kit.path([spots.idea, [0, 5, -4], spots.version]) };
    const cones = kit.crowd(new THREE.ConeGeometry(1, 2, 24), new THREE.MeshBasicMaterial({ map: dots }), 10), streams = kit.streams(paths);
    const box = kit.melt([{ shape: new THREE.BoxGeometry(3, 2, 2), colour: '#8b5cff', at: [0, 1, -8] }]);
    const house = new THREE.Mesh(box, new THREE.MeshBasicMaterial({ vertexColors: true }));
    scene.add(house); kit.screen('void main() { gl_FragColor = vec4(uBg, 1.); }'); let state = null;
    return {
      show(next, { flows, instant }) {
        state = next; streams.set(flows, instant); kit.letters.set('done', state.done.count, new THREE.Matrix4().setPosition(0, 3, -6.9), { size: 0.8 });
      },
      frame(dt) {
        streams.frame(dt); cones.begin(); for (const key of KEYS) cones.add(spots[key]); cones.end(); kit.lights.glow(house.position, 2, kit.ink.gold, 0.5);
      },
      things: () => KEYS.map((key) => ({ id: `station:${key}`, at: spots[key], size: 1 })),
      view: (id) => (id === null ? { el: 0.3, holds: KEYS.map((key) => [...spots[key].toArray(), 2]) } : null),
    };
  },
};
