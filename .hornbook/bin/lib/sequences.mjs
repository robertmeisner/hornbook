// Numbered files (DH-2869): hb.json `parallel.sequences` lists what stands before the number of files that count up, such
// as "migrations/" or "db/migration/V". The number is the run of digits that follows, in a file's name or in the name of a
// folder directly there. Pure: the claims, the lane and a single landing read the same names here.

// One whole number in a text. A date with dashes and a dotted version are taken whole too, so no part of them is one.
const NUMBER = '(?<!\\d)\\d{4}-\\d\\d-\\d\\d(?!\\d)|\\d+(?:\\.\\d+)+|\\d+';
const LEADING = new RegExp(`^(?:${NUMBER})`);
const plain = (digits) => /^\d+$/.test(digits);

const wrong = (x) => typeof x !== 'string' || !x.includes('/') || /[\\*?[\]]|\d$/.test(x) || /^[A-Za-z]:/.test(x)
  || x.split('/').some((part, i, all) => part === '.' || part === '..' || (!part && i < all.length - 1));

// The setting as [{ prefix, folder, start }]: the folder with its `/`, and what a name there starts with before its number.
export function sequencesOf(value = []) {
  const at = Array.isArray(value) ? value.findIndex(wrong) : 0;
  if (!Array.isArray(value) || at >= 0) {
    throw new Error(`hb.json parallel.sequences must be a list of what stands before the number in a file's path, each a folder below the repository root with a trailing /, and after it the start of the name if it has one, for example ["migrations/"] or ["db/migration/V"], with no wildcard, backslash or digit at its end; not ${JSON.stringify(Array.isArray(value) ? value[at] : value)}`);
  }
  return [...new Set(value)].map((prefix) => {
    const cut = prefix.lastIndexOf('/') + 1;
    return { prefix, folder: prefix.slice(0, cut), start: prefix.slice(cut) };
  });
}

// What `hb task set` answers for each entry, so a wrong folder or start is seen at once.
export const sequencesText = (value) => sequencesOf(value).map(({ folder, start }) => `numbered files in ${folder}, a name that starts with ${start ? `${start} and ` : ''}the number`).join('\n');

// The new files that take a number, per sequence: { prefix, folder, start, last, landed, files }, with `last` the highest
// landed number and each file as { path, name, stem, digits, value }. A file whose name up to the first dot or slash is
// landed belongs to that number (an undo script, a picture of a chapter), so it takes none. A file counts in the longest
// entry that fits.
export function numberedFiles(sequences, landed, added) {
  const longest = [...sequences].sort((a, b) => b.prefix.length - a.prefix.length);
  const read = (file) => {
    const seq = longest.find((s) => file.startsWith(s.prefix));
    const rest = seq && file.slice(seq.prefix.length), digits = rest && LEADING.exec(rest)?.[0];
    if (!digits || !plain(digits)) return null;
    return { seq, path: file, name: seq.start + rest.split('/')[0], stem: rest.split(/[./]/)[0], digits, value: BigInt(digits) };
  };
  const group = (files) => Map.groupBy(files.map(read).filter(Boolean), (f) => f.seq);
  const before = group(landed), after = group(added);
  return sequences.flatMap((seq) => {
    const there = before.get(seq) ?? [], stems = new Set(there.map((f) => f.stem));
    const files = (after.get(seq) ?? []).filter((f) => !stems.has(f.stem));
    return files.length ? [{ ...seq, last: there.reduce((max, f) => (max && max.value >= f.value ? max : f), null), landed: there, files }] : [];
  });
}

// Gives each number that does not stand above every landed one the next number. The new numbers keep their order, files
// that share a number go on sharing it, and leading zeros stay. Returns the groups with `to`, a file's new digits, or null
// when no number changes.
export function nextNumbers(groups) {
  let changed = false;
  const given = groups.map((group) => {
    const to = new Map();
    let last = group.last?.value ?? -1n;
    for (const value of [...new Set(group.files.map((f) => f.value))].sort((a, b) => (a < b ? -1 : 1))) {
      last = value > last ? value : last + 1n;
      if (last !== value) changed = true;
      to.set(value, last);
    }
    return { ...group, files: group.files.map((f) => ({ ...f, to: to.get(f.value) === f.value ? f.digits : String(to.get(f.value)).padStart(f.digits.length, '0') })) };
  });
  return changed ? given : null;
}

export const renamed = (group, f) => f.path.slice(0, group.prefix.length) + f.to + f.path.slice(group.prefix.length + f.digits.length);

// Puts the new numbers into a line of the file at `path`, both as latin1 strings: (line, used) => the new line, where `used`
// hears the group and the old digits of each replacement. A number of four or more digits, or with a leading zero, is
// replaced where it stands alone; a shorter one only inside its file's own name, because a lone 5 can mean anything. The
// name of a landed file stays. What two sequences read differently counts as the file's own sequence has it, and otherwise
// stays.
export function renumberer(groups, path) {
  const own = groups.find((g) => g.files.some((f) => f.path === path));
  const names = new Map(), numbers = new Map();
  const put = (map, key, to, g, digits) => {
    const other = map.get(key);
    if (!other || (g === own && other.g !== own)) map.set(key, { to, g, digits });
    else if (other.g !== own && other.to !== to) map.set(key, { ...other, to: key });
  };
  for (const g of groups) {
    for (const f of g.files) {
      const name = g.start + f.to + f.name.slice(g.start.length + f.digits.length);
      // A folder can be named by its number alone; without its path that is a lone number, and the rule below decides.
      if (f.name !== f.digits) put(names, f.name, name, g, f.digits);
      put(names, g.folder + f.name, g.folder + name, g, f.digits);
      if (f.digits.length >= 4 || f.digits.startsWith('0')) put(numbers, f.digits, f.to, g, f.digits);
    }
    const digits = new Set(g.files.map((f) => f.digits));
    for (const f of g.landed) if (digits.has(f.digits)) for (const name of [f.name, g.start + f.stem]) put(names, name, name, g, f.digits);
  }
  const quoted = [...names.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&'));
  const find = new RegExp(`(?<![\\w\\x80-\\xff-])(?:${quoted.join('|')})(?![\\w\\x80-\\xff-]|\\.\\w)|${NUMBER}`, 'g');
  return (line, used = () => {}) => line.replace(find, (found) => {
    const hit = names.get(found) ?? numbers.get(found);
    if (!hit || hit.to === found) return found;
    used(hit.g, hit.digits);
    return hit.to;
  });
}
