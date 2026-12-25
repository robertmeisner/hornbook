// mirror.js: the polished bench, in which the machine is seen again upside down.
import * as THREE from 'three';
import { forMirror } from './glassy.js';
import { rbox } from './shapes.js';
import { polished } from './stuff.js';

const DIR = new THREE.Vector3(),
  AIM = new THREE.Vector3();

export class Mirror {
  /** The bench is polished: a second, small picture of the machine from below is laid into it (draw). */
  constructor({ scene, kit, plan, S }) {
    Object.assign(this, { scene, kit, seen: 0 });
    const { bench: b, tall } = plan,
      x0 = tall ? -20 : -34,
      x1 = tall ? 20 : 42;
    this.uniforms = { uMirror: { value: null }, uSize: { value: new THREE.Vector2(1, 1) }, uShine: { value: kit.dark ? 0.62 : 0.4 } };
    this.target = kit.own(new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType }));
    this.uniforms.uMirror.value = this.target.texture;
    this.below = new THREE.PerspectiveCamera();
    const board = rbox(x1 - x0, 0.5, b.z1 - b.z0, 0.12),
      edge = rbox(x1 - x0, 0.05, 0.05, 0.02);
    this.bench = new THREE.Mesh(
      kit.melt([
        { shape: board, ...S.paint(S.c.bench, 0.5, 0, 0.6), at: [(x0 + x1) / 2, -0.25, (b.z0 + b.z1) / 2] },
        { shape: edge, ...S.brass, at: [(x0 + x1) / 2, -0.12, b.z1] },
      ]),
      kit.own(polished(this.uniforms)),
    );
    this.bench.receiveShadow = true;
    scene.add(this.bench);
  }
  size({ w, h, ratio }) {
    this.uniforms.uSize.value.set(Math.floor(w * ratio), Math.floor(h * ratio));
    this.target.setSize(Math.ceil((w * ratio) / 2.6), Math.ceil((h * ratio) / 2.6));
  }
  /** First what the bench mirrors (every second or fourth picture is enough as long as the eye rests), then the picture itself. */
  draw(r, c, hide) {
    const moved = AIM.distanceTo(c.position) > 0.004;
    if (moved || this.seen++ % (this.kit.quality < 1 ? 4 : 2) === 0) this.#reflect(r, c, hide);
    AIM.copy(c.position);
    r.render(this.scene, c);
  }
  #reflect(r, c, hide) {
    const { below: b, scene } = this,
      shadows = r.shadowMap.needsUpdate;
    b.projectionMatrix.copy(c.projectionMatrix);
    b.projectionMatrixInverse.copy(c.projectionMatrixInverse);
    c.getWorldDirection(DIR);
    b.position.set(c.position.x, -c.position.y, c.position.z);
    b.lookAt(b.position.x + DIR.x, b.position.y - DIR.y, b.position.z + DIR.z);
    b.projectionMatrix.elements[9] *= -1;
    b.projectionMatrixInverse.copy(b.projectionMatrix).invert();
    b.updateMatrixWorld();
    const away = [this.bench, ...hide],
      was = away.map((o) => o.visible);
    for (const o of away) o.visible = false;
    r.shadowMap.needsUpdate = false;
    forMirror.value = 1;
    r.setRenderTarget(this.target);
    r.setClearColor(0, 0);
    r.clear();
    r.render(scene, b);
    r.setRenderTarget(null);
    r.setClearColor(0, 1);
    forMirror.value = 0;
    r.shadowMap.needsUpdate = shadows;
    away.forEach((o, i) => {
      o.visible = was[i];
    });
  }
}
