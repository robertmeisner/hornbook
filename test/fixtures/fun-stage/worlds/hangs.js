// A world that ends in an endless loop with its first picture, for the test of the frame.
export default {
  legend: [],
  create({ THREE, scene }) {
    scene.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial())); let turns = 0;
    return { show() {}, frame() { for (;;) turns++; }, things: () => [], view: () => ({ dist: 5 }) };
  },
};
