// The addresses of the first page hb ui had before Live (DH-3004): bookmarks, saved notes and older releases still open
// them, so each leads to the place that tells the same now. The part after `#` never reaches the server: the browser keeps
// it over the redirect and Live resolves it (src/ui-assets/fun/old-places.mjs).
const of = (key, view) => `/p/${encodeURIComponent(key)}/${view}`;

/** The address that `parts` (the path, split) and `query` lead to now, or null when they are no old address. `first` is the first named project's key. */
export function newAddress(parts, query, first) {
  const all = parts[0] !== 'p', key = all ? null : parts[1], rest = parts.slice(all ? 0 : 2).join('/');
  if (rest === 'manual/overview' && !all) return of(key, 'manual/fun-mode');
  if (rest !== 'overview') return null;
  if (query.get('quality') === '1') return of(key ?? first, 'metrics?projects=1');
  return all ? '/live' : of(key, 'live');
}
