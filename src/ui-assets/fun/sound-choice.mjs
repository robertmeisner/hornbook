// Which events of a 3D world are heard (DH-2952). Pure, with the clock handed in: sound.mjs plays what this answers.

/** Each kind of event that is heard and its sound, the most important first. The last two are light: they never take the last place of a second. */
export const HEARD = { needs: 'needs', 'test-failed': 'failed', release: 'version', landed: 'landed', landing: 'landing', done: 'done', page: 'page' };
const KINDS = Object.keys(HEARD), LIGHT = ['done', 'page'], SECOND = 1000, MOST = 3;

/** Answers a function that takes the kinds of what happens now and names the sounds that begin now. What finds no place is dropped. `now` gives milliseconds. */
export function soundChooser(now) {
  let begun = [];
  return (kinds) => {
    const at = now(), names = [];
    begun = begun.filter((t) => at - t < SECOND);
    for (const kind of KINDS) {
      if (!kinds.includes(kind) || begun.length >= (LIGHT.includes(kind) ? MOST - 1 : MOST)) continue;
      begun.push(at);
      names.push(HEARD[kind]);
    }
    return names;
  };
}
