// Private e-mail addresses in text that reaches the backlog (DH-2187): found to refuse a write that adds one, and masked as
// <email> in the review records workflow runs write. src/private-material.mjs takes the matches from here and keeps its own
// public exceptions.
// The part from the at sign on is optional, so a long word without an address is consumed whole and read once; a lookbehind
// would do that too, but misses the second of two addresses joined by a plus sign (DH-2781).
const EMAIL = /([\w.+-]+)(?:@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})(?![\w.-]*?\w))?/g;
const PUBLIC_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$|\.(?:invalid|test)$/i;

function isPublic(text, m) {
  if (PUBLIC_DOMAIN.test(m[2]) || /^no-?reply$/i.test(m[1])) return true;
  // The user part of a `<scheme>://user@host` URL, ssh://git@host/ included.
  if (text.slice(0, m.index).split(/[\s'"`(<[]/).pop().includes('://')) return true;
  // An SSH remote git@host:path, also in a rewrite key such as url.git@host:.
  return /(?:^|\.)git$/.test(m[1]) && /^[:/]/.test(text[m.index + m[0].length] ?? '');
}

// The matches of EMAIL that hold an address, public ones included: [whole, user part, domain] with its index.
export function* emailMatches(text) {
  for (const m of String(text).matchAll(EMAIL)) if (m[2]) yield m;
}

// The private addresses a text holds, lower-cased.
export function privateEmails(text) {
  const found = new Set();
  for (const m of emailMatches(text)) if (!isPublic(text, m)) found.add(m[0].toLowerCase());
  return found;
}

// The text with each private address replaced by <email>; public ones are kept.
export const maskPrivateEmails = (text) => text.replace(EMAIL, (...a) => (!a[2] || isPublic(text, { 0: a[0], 1: a[1], 2: a[2], index: a[3] }) ? a[0] : '<email>'));

// A value with every string in it masked, keys kept.
export function maskValue(v) {
  if (typeof v === 'string') return maskPrivateEmails(v);
  if (Array.isArray(v)) return v.map(maskValue);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, maskValue(x)]));
  return v;
}
