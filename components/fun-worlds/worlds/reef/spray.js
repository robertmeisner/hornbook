// spray.js: water, bubbles and small lights that fly in the stories of the reef, and the flash where something breaks the surface. The kit has the same,
// but nobody can clear it: here a jump to another hour takes the old splash away at once.
import { Sparks } from '../../stage/kit/sparks.js';

export class Spray extends Sparks {
  constructor(kit) { super(kit, { most: 1200, order: 8 }); this.flashes = []; kit.scene.add(this.root); }
  /** A burst of light that opens once at a place. */
  flash(at, size, colour, seconds) { this.flashes.push({ at: { x: at.x, y: at.y, z: at.z }, size, colour, seconds, start: this.kit.now }); }
  clear() { this.flashes.length = 0; this.until = 0; const a = this.data.aFrom; a.array.fill(-1e4); this.dirty = [0, this.most - 1]; }
  frame() {
    const { flashes, kit } = this; super.frame();
    for (let i = flashes.length - 1; i >= 0; i--) {
      const f = flashes[i], p = (kit.now - f.start) / f.seconds; if (p >= 1) flashes.splice(i, 1); else kit.lights.glow(f.at, f.size, f.colour, 1, 'burst', p);
    }
  }
}
