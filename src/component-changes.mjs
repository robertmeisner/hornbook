// What differs between two release records in the components themselves (DH-2969). The hash of a release's files does not
// cover it: hb's own worlds put no file into a project, so switching them on or off changes only the record.
import { isDeepStrictEqual } from 'node:util';

// Every field a component has in release.json: its own record, its tool pin, and whether its skills may be the person's own copies.
const recordOf = ({ components = {}, tools = {}, skills = {} }, id) => JSON.parse(JSON.stringify([
  components[id] ?? null, tools[id] ?? null, Object.entries(skills).filter(([, s]) => s.component === id).map(([name, s]) => [name, s.reuse === true]).sort(),
]));

/** One plain sentence for each component that differs from `was` to `now`, two release.json objects. Without `settings` only those switched, added or removed. */
export function componentChanges(was, now, { settings = true } = {}) {
  const [before, after] = [was.components ?? {}, now.components ?? {}];
  const on = (c) => c !== undefined && c.enabled !== false;
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter((id) => !isDeepStrictEqual(recordOf(was, id), recordOf(now, id))).flatMap((id) => {
    const what = !before[id] ? 'added' : !after[id] ? 'removed' : on(before[id]) !== on(after[id]) ? `switched ${on(after[id]) ? 'on' : 'off'}` : 'changed in its settings';
    if (!settings && what === 'changed in its settings') return [];
    return `The component ${id} was ${what} since the active release.`;
  });
}
