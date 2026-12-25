// look.js: what the machine is made of, in the dark and in the light look. Colours that mean something come from kit.ink and are not here.
import * as THREE from 'three';

const COLOURS = {
  dark: {
    wood: '#543150',
    bench: '#2b1a3c',
    brass: '#e2bccb',
    deep: '#a5748c',
    steel: '#aeb2d0',
    dull: '#5f5686',
    enamel: '#f5ebf2',
    ink: '#2a1636',
    barrel: '#2c1660',
    felt: '#4a2580',
    sign: '#ffdcae',
    core: '#2c1660',
    asleep: '#332d52',
    wire: '#ecc6d6',
    skin: '#ffdcc8',
    leather: '#6d3f52',
    wall: '#17102b',
    fur: '#4b3a63',
    cream: '#fff1e2',
  },
  light: {
    wood: '#c9a3c9',
    bench: '#eadff5',
    brass: '#e0b09c',
    deep: '#b08074',
    steel: '#b9bed8',
    dull: '#9a90bd',
    enamel: '#fffafd',
    ink: '#2a1540',
    barrel: '#4a2f92',
    felt: '#8a6cd8',
    sign: '#3c1a44',
    core: '#c3b0ee',
    asleep: '#efe8ff',
    wire: '#d0a090',
    skin: '#ffe0d0',
    leather: '#94607a',
    wall: '#d2c7ea',
    fur: '#8d79ab',
    cream: '#fff6ec',
  },
};
// key lamp from the left, a cool light from behind, the light of the room; colour and strength
const LIGHT = {
  dark: {
    key: ['#ffe2cc', 3.7],
    rim: ['#8f78ff', 2.2],
    sky: ['#a796ff', '#3c1f3c', 0.28],
    room: 1.05,
    glass: '#cbb8ff',
    shine: '#ffeee0',
    shade: 0.85,
  },
  light: {
    key: ['#fff0e2', 3.1],
    rim: ['#c7b2ff', 1.1],
    sky: ['#ffffff', '#c3aee0', 0.3],
    room: 0.78,
    glass: '#7f68cc',
    shine: '#ffffff',
    shade: 0.62,
  },
};
const coloursOf = (look) => COLOURS[look] ?? COLOURS.dark;
export const lightOf = (look) => LIGHT[look] ?? LIGHT.dark;

/** One part of a shape for kit.melt: its colour, and how rough, metallic, grained and glowing it is. */
export function stuffs(look) {
  const c = coloursOf(look),
    dark = look !== 'light',
    of = (colour, rough, metal = 0, grain = 0, glow = 0) => ({ colour, own: { aMat: [rough, metal, grain, glow] } });
  return {
    c,
    paint: of,
    wire: of(c.wire, 0.36, 0.55, 0, dark ? 0.1 : 0),
    brass: of(c.brass, 0.24, 1),
    deep: of(c.deep, 0.34, 1),
    steel: of(c.steel, 0.3, 1),
    dull: of(c.dull, 0.45, 0.8),
    wood: of(c.wood, 0.38, 0, 0.8),
    enamel: of(c.enamel, 0.32),
    ink: of(c.ink, 0.45),
    felt: of(c.felt, 0.95),
    leather: of(c.leather, 0.6),
  };
}

/** The studio the brass mirrors: a dark or a pale room with a few soft lamps, drawn once and blurred. */
export function studio(renderer, dark) {
  const room = new THREE.Scene(),
    throwaway = [];
  const add = (shape, colour, strength, side = THREE.DoubleSide) => {
    const m = new THREE.Mesh(shape, new THREE.MeshBasicMaterial({ color: new THREE.Color(colour).multiplyScalar(strength), side }));
    throwaway.push(m);
    room.add(m);
    return m;
  };
  const lamp = (w, h, x, y, z, colour, strength) => {
    const m = add(new THREE.PlaneGeometry(w, h), colour, strength);
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
  };
  add(new THREE.SphereGeometry(40, 24, 16), dark ? '#160d2c' : '#b0a2da', 1, THREE.BackSide);
  if (dark) {
    lamp(12, 7, -8, 13, 9, '#ffd9b4', 8);
    lamp(3, 18, 16, 4, 5, '#7fd6ff', 2.6);
    lamp(4, 18, -17, 3, 0, '#ff7fc0', 2.4);
    lamp(16, 4, 2, 9, -16, '#8b5cff', 6);
    lamp(5, 2.4, 7, 6, 15, '#fff4ff', 5);
    lamp(26, 9, -2, 3, 22, '#e6b0d8', 0.6);
    lamp(44, 44, 0, -14, 0, '#24102c', 1);
  } else {
    lamp(18, 10, -8, 14, 8, '#ffffff', 5);
    lamp(5, 20, 16, 4, 5, '#e2f2ff', 2.6);
    lamp(5, 20, -17, 3, 0, '#ffdcee', 2.6);
    lamp(20, 7, 2, 9, -16, '#ffffff', 3.2);
    lamp(9, 5, -4, 4, 18, '#ffffff', 2);
    lamp(3, 16, -9, 2, 13, '#4a3570', 0.6);
    lamp(3, 16, 12, 2, 11, '#4a3570', 0.6);
    lamp(44, 44, 0, -14, 0, '#c6b2e0', 1);
  }
  const maker = new THREE.PMREMGenerator(renderer),
    made = maker.fromScene(room, 0.025, 0.1, 100);
  maker.dispose();
  for (const m of throwaway) {
    m.geometry.dispose();
    m.material.dispose();
  }
  return made;
}
