// globe.js: the ground of the planet: snow with a glitter, the darker floor under the forest, and the paved places of the stations.
import * as THREE from 'three';
import { PLAZAS, R, beside, height, placeOf } from './places.js';

const ORDER = Object.keys(PLAZAS);

export class Globe {
  constructor(kit, look) {
    this.kit = kit;
    this.look = look;
    this.heat = ORDER.map(() => 0);
    this.goal = ORDER.map(() => 0);
    this.uniforms = {
      uPlanted: { value: new THREE.Vector4(1, 0, 0, 0) },
      uSnow: { value: new THREE.Color() },
      uShade: { value: new THREE.Color() },
      uFloor: { value: new THREE.Color() },
      uDeep: { value: new THREE.Color() },
      uDusk: look.dusk,
    };
    this.ball = new THREE.Mesh(
      this.#ball(),
      look.make({
        ground: true,
        uniforms: this.uniforms,
        head: `@in vec2 aWhere; @in float aGrain; varying vec2 vWhere; varying float vGrain;
        varying vec3 vOn; uniform vec4 uPlanted; uniform vec3 uSnow, uShade, uFloor, uDeep; uniform float uDusk;`,
        vertex: 'vWhere = aWhere; vGrain = aGrain; vOn = position;',
        // uPlanted: where the newest tree stands (as a share of the way around), how much of the way is bare for good,
        // and whether anything is planted at all
        paint: `float turn = fract((vWhere.y - uPlanted.w) / 360.), old = smoothstep(uPlanted.y - .004, uPlanted.y + .012, turn);
        float grown = old * smoothstep(uPlanted.x + .006, uPlanted.x - .01, turn) * smoothstep(70., 77., vWhere.x + vGrain * 3.) * uPlanted.z;
        vec3 snow = mix(uSnow, uShade, vGrain * .55 + .2 * smoothstep(85., 150., vWhere.x));
        diffuseColor.rgb = mix(snow, mix(uFloor, uDeep, smoothstep(92., 150., vWhere.x)) * (.9 + .2 * vGrain), grown);
        diffuseColor.rgb *= mix(vec3(1.), vec3(.52, .56, .82), uDusk);
        vec3 g = floor(vOn * 17.); float spark = fract(sin(dot(g, vec3(12.98, 78.23, 37.72))) * 43758.5);
        float hit = smoothstep(.4, .1, length(fract(vOn * 17.) - .5)) * step(.985, spark) * (1. - grown);
        shine = hit * (.35 + .65 * pow(.5 + .5 * sin(uTime * (1. + spark * 3.) + spark * 900.), 4.)); tone = vec3(1.);`,
      }),
    );
    this.ball.receiveShadow = true;
    this.floors = { uHeat2: { value: new Float32Array(ORDER.length) }, uTint: { value: ORDER.map(() => new THREE.Color()) } };
    this.plazas = new THREE.Mesh(
      this.#plazas(),
      look.make({
        uniforms: this.floors,
        head: `@in vec3 aSpot; varying vec3 vSpot; uniform float uHeat2[${ORDER.length}];
        uniform vec3 uTint[${ORDER.length}]; varying vec3 vTint; varying float vWarm;`,
        vertex: 'vSpot = aSpot; vTint = uTint[int(aSpot.x + .5)]; vWarm = uHeat2[int(aSpot.x + .5)];',
        // round paving in rings of stones; the rim shines in the colour of the station as much as there is work on it
        paint: `float r = vSpot.y, rings = r * 5., n = floor(rings), stones = fract(vSpot.z / 6.2832 * max(5., n * 6.) + n * .37);
        float joint = min(smoothstep(0., .1, fract(rings)), smoothstep(0., .05, stones)) * step(r, .9);
        diffuseColor.rgb *= mix(.8, 1., joint); diffuseColor.rgb = mix(diffuseColor.rgb, vTint, .1);
        float rim = smoothstep(.88, .92, r) * smoothstep(1., .97, r); diffuseColor.rgb = mix(diffuseColor.rgb, vTint * .75, rim);
        shine = rim * (.12 + .88 * vWarm); tone = mix(vTint, vec3(1.), .25 * vWarm);`,
      }),
    );
    this.plazas.receiveShadow = true;
    kit.scene.add(this.ball, this.plazas);
  }
  #ball() {
    const g = new THREE.IcosahedronGeometry(R, 24),
      p = g.attributes.position,
      v = new THREE.Vector3(),
      q = {},
      where = new Float32Array(p.count * 2),
      grain = new Float32Array(p.count);
    let turn = 0;
    for (let i = 0; i < p.count; i++) {
      placeOf(v.fromBufferAttribute(p, i), q);
      v.setLength(R + height(q.p, q.a));
      p.setXYZ(i, v.x, v.y, v.z);
      if (i % 3 === 0) turn = q.a; // the three corners of a piece count the same way around, also where 180 becomes -180
      where[i * 2] = q.p;
      where[i * 2 + 1] = q.a + (q.a - turn > 180 ? -360 : q.a - turn < -180 ? 360 : 0);
      grain[i] = Math.abs(Math.sin((i - (i % 3)) * 12.9898) * 43758.5453) % 1;
    }
    const f = (a, w) => new THREE.BufferAttribute(a, w);
    g.computeVertexNormals();
    g.deleteAttribute('uv');
    g.setAttribute('aWhere', f(where, 2));
    g.setAttribute('aGrain', f(grain, 1));
    g.setAttribute('color', f(new Float32Array(p.count * 3).fill(1), 3));
    g.setAttribute('glow', f(new Float32Array(p.count), 1));
    g.setAttribute('house', f(new Float32Array(p.count), 1));
    return g;
  }
  #plazas() {
    const pos = [],
      spot = [],
      index = [],
      color = [],
      c = new THREE.Color('#cbbfe8'),
      q = {},
      rings = 6,
      around = 44;
    ORDER.forEach((key, n) => {
      const z = PLAZAS[key],
        o = pos.length / 3;
      for (let r = 0; r <= rings; r++)
        for (let i = 0; i <= around; i++) {
          const w = (i / around) * Math.PI * 2,
            far = (z.r * r) / rings,
            side = key === 'build' ? 1.22 : 1.06;
          beside(z, Math.sin(w) * far * side, Math.cos(w) * far, 0.03, q);
          pos.push(q.x, q.y, q.z);
          spot.push(n, r / rings, w + 3.1416);
          color.push(c.r, c.g, c.b);
          if (r && i) {
            const b = o + r * (around + 1) + i,
              a = b - around - 1;
            index.push(a - 1, b - 1, b, a - 1, b, a);
          }
        }
    });
    const g = new THREE.BufferGeometry(),
      f = (a, w) => new THREE.Float32BufferAttribute(a, w),
      n = pos.length / 3;
    g.setIndex(index);
    g.setAttribute('position', f(pos, 3));
    g.setAttribute('color', f(color, 3));
    g.setAttribute('aSpot', f(spot, 3));
    g.computeVertexNormals();
    g.setAttribute('glow', f(new Float32Array(n), 1));
    g.setAttribute('house', f(new Float32Array(n), 1));
    return g;
  }
  /** heat: how much goes on at a station, 0 to 1. */
  set(heat) {
    ORDER.forEach((k, i) => {
      this.goal[i] = heat(k);
    });
  }
  /** plan: the forest of places.js; count: how many of its places are planted now. */
  planted(plan, count) {
    this.uniforms.uPlanted.value.set(plan.edge(count), plan.bare, count ? 1 : 0, plan.end);
  }
  frame(dt) {
    const { near } = this.kit,
      u = this.floors;
    ORDER.forEach((k, i) => {
      u.uHeat2.value[i] = near(u.uHeat2.value[i], Math.max(this.goal[i], this.kit.marked(`station:${k}`) ? 1 : 0), 2, dt);
      u.uTint.value[i].copy(this.look.station(k));
    });
  }
  dress(dark) {
    const u = this.uniforms;
    u.uSnow.value.set(dark ? '#e4dcfb' : '#f3efff');
    u.uShade.value.set(dark ? '#b7a6e6' : '#cfc4f0');
    u.uFloor.value.set(dark ? '#3c7f92' : '#7fc3bd');
    u.uDeep.value.set(dark ? '#55429a' : '#8f7fd0');
  }
}
