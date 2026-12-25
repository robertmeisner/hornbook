// animals.js: the agents as paper animals. An animal is a puppet: its tail, body, head and arm turn around a pin.
import { COATS, fox } from './fox.js';
import { hedgehog, snail } from './hedgehog.js';
import { heron } from './heron.js';
import { owl } from './owl.js';

/** Where the parts of a puppet are pinned, and how much its tail sways. */
export const PINS = {
  fox: { tail: [0.42, 0.3], head: [0, 1.12], arm: [0.5, 0.86], sway: 1 },
  owl: { tail: [0, 0], head: [0, 1.2], arm: [0.56, 0.95], sway: 0.2 },
  heron: { tail: [-0.35, 0.75], head: [-0.05, 1.3], arm: [0.4, 0.8], sway: 0.35 },
  hedgehog: { tail: [0, 0], head: [0, 0.62], arm: [0.55, 0.66], sway: 0.2 },
  snail: { tail: [0, 0], head: [0.5, 0.55], arm: [0.5, 0.5], sway: 0.1 },
};
/** Who does which work: the animal is the trade, the tool is the step. */
export function trade({ workflow, kind }) {
  if (workflow === 'conflict' || kind === 'merge') return { animal: 'hedgehog', tool: 'needle' };
  if (workflow === 'selftest') return { animal: 'snail', tool: 'stamp' };
  if (kind === 'review' || kind === 'question') return { animal: 'owl', tool: 'lens' };
  if (workflow === 'groom') return { animal: 'heron', tool: kind === 'check' ? 'stamp' : 'nib' };
  return { animal: 'fox', tool: { repair: 'needle', check: 'stamp' }[kind] ?? 'scissors' };
}

/** Every animal by its parts, its lids included; each fox has a coat of its own. */
export const ANIMALS = { ...Object.fromEntries(Object.entries(COATS).map(([k, c]) => [k, fox(c)])), owl, heron, hedgehog, snail };
