// chance.js: numbers that look like chance and are the same in every visit. Pure.
/**
 * The same number between 0 and 1 for the same text: nothing may stand somewhere else at the next visit. Stirred more than `hash` of the kit, which
 * gives almost the same number for texts that differ only in their last letter: a wood would stand in stripes.
 */
export function steady(text) {
  let h = 2166136261;
  for (const c of String(text)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
