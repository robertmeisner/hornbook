// A world made from a class whose guard reads a field of its own, for the drawn test. It looks along the ground at height 0, and its guard lifts the eye.
export const eye = {};

class Harbour {
  lowest = 7;
  constructor(camera) { this.camera = camera; }
  show() {}
  frame() { eye.height = this.camera.position.y; }
  things() { return []; }
  view() { return { at: [0, 0, 0], el: 0, dist: 20 }; }
  guard(pose) { pose.at[1] = Math.max(pose.at[1], this.lowest); }
}

export default { legend: [], create: ({ camera }) => new Harbour(camera) };
