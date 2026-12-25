// figures.js: everything that stands on the page, as cut and folded paper: tools, desks, boats, birds, letters, flags, the mill.
import { ANIMALS } from './animals.js';
import { BOATS } from './boats.js';
import { SCENERY } from './scenery.js';
import { SIGNS } from './signs.js';
import { TOOLS } from './tools.js';
import { TREES } from './trees.js';

/** All pieces by name: 'fox.head', 'boat.high', 'tent', … */
export function pieces() {
  const out = { ...TOOLS, ...SIGNS, ...SCENERY, ...BOATS, ...TREES };
  for (const [a, parts] of Object.entries(ANIMALS)) for (const [p, make] of Object.entries(parts)) out[`${a}.${p}`] = make;
  return out;
}
