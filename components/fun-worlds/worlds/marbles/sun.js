// sun.js: the light on the machine. It goes with the hour of the day, and with how much goes on.
import * as THREE from 'three';

const COOL = new THREE.Color('#92a6ff'),
  DUSK = new THREE.Color('#ff8fb4');

export class Sun {
  constructor({ scene, renderer, kit, light, tall }) {
    Object.assign(this, { scene, kit, light, dusk: 0, bright: 1 });
    const { key, rim, sky } = light,
      lamp = (this.key = new THREE.DirectionalLight(...key)),
      w = tall ? 7 : 14;
    lamp.position.set(-7, 18, 15);
    lamp.target.position.set(0, 5, 0);
    lamp.castShadow = true;
    lamp.shadow.mapSize.set(2048, 2048);
    Object.assign(lamp.shadow.camera, { left: -w, right: w, top: 11, bottom: -10, near: 2, far: 50 });
    lamp.shadow.bias = -0.0006;
    lamp.shadow.normalBias = 0.045;
    lamp.shadow.radius = 4;
    lamp.shadow.intensity = light.shade;
    const back = new THREE.DirectionalLight(...rim);
    back.position.set(9, 7, -11);
    const above = new THREE.HemisphereLight(...sky);
    scene.add(lamp, lamp.target, back, above);
    renderer.shadowMap.autoUpdate = false;
  }
  /** Night caps from ten to six, and on the days around Christmas. */
  night(time) {
    const d = new Date(time),
      h = d.getHours();
    return h >= 22 || h < 6 || (d.getMonth() === 11 && d.getDate() >= 24 && d.getDate() <= 26);
  }
  day(time) {
    const { hour, day, dusk } = this.kit.daylight(time);
    this.dusk = dusk * (this.kit.dark ? 1 : 0.6);
    this.bright = this.kit.mix(this.kit.dark ? 0.7 : 0.88, 1, day);
    this.key.color
      .set(this.light.key[0])
      .lerp(COOL, (1 - day) * 0.45)
      .lerp(DUSK, dusk * 0.3);
    this.key.position.x = this.kit.mix(-11, 8, this.kit.clamp((hour - 5) / 15));
  }
  /** work: how much goes on, from 0 to 1. */
  frame(work) {
    const { kit, light } = this;
    this.key.intensity = light.key[1] * this.bright * kit.mix(kit.dark ? 0.66 : 0.86, 1, work);
    this.scene.environmentIntensity = light.room * kit.mix(0.74, 1, work);
  }
}
