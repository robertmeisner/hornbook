// The rules that find private material in text, by category and never by value (DH-1955): a home-folder path, a private
// e-mail address, a listed private term and the landing machine's host name (DH-2383). scripts/scan-private-material.mjs
// scans files with them, and a landing scans the lines it adds and its commit messages (src/landing-privacy.mjs).
import { emailMatches } from '../components/backlog/lib/private-email.mjs';

const SEP = String.raw`(?:\\+|/)`;
// Not preceded by a word character, `$`, `}`, `)`, `.` or `-`, so a relative path such as `$T/home/xdg` is no match; nor by
// `>`, so a path after a placeholder such as `<T>\home\x` is no match either.
const HOME = new RegExp(String.raw`(?<![\w$}).\->])(?:${SEP}home${SEP}|${SEP}Users${SEP}|[A-Za-z]:${SEP}Users${SEP})([<\w][\w.<>-]*)`, 'g');
const PLACEHOLDER_NAMES = new Set(['alice', 'bob', 'carol', 'me', 'u', 'x', 'someone', 'tester', 'user', 'you', 'bench', 'codex', 'ok']);
const PUBLIC_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$|\.(?:invalid|test)$/i;

const privateName = (raw) => {
  const name = raw.replace(/[.-]+$/, '');
  return !name.startsWith('<') && !PLACEHOLDER_NAMES.has(name.toLowerCase()) && !name.toLowerCase().startsWith('a-person');
};

function homePath(line) {
  for (const m of line.matchAll(HOME)) if (privateName(m[1])) return true;
  return false;
}

function email(line, allowed) {
  for (const m of emailMatches(line)) {
    if (PUBLIC_DOMAIN.test(m[2]) || allowed(m[0])) continue;
    // The user part of a `<scheme>://user@host` URL, ssh://git@host/ included.
    const token = line.slice(0, m.index).split(/[\s'"`(<\[]/).pop();
    if (token.includes('://')) continue;
    // An SSH remote git@host:path, also in a rewrite key such as url.git@host:.
    if (/(?:^|\.)git$/.test(m[1]) && /^[:/]/.test(line[m.index + m[0].length] ?? '')) continue;
    return true;
  }
  return false;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export function termMatcher(terms) {
  const words = terms.map((t) => t.trim()).filter(Boolean);
  if (!words.length) return () => false;
  const re = new RegExp(String.raw`(?<!\w)(?:${words.map(escape).join('|')})(?!\w)`, 'i');
  return (line) => re.test(line);
}

// The host name's first label as a whole word regardless of case; `localhost` and an empty name match nothing.
export function hostMatcher(host) {
  const label = String(host ?? '').split('.')[0].trim();
  return !label || label.toLowerCase() === 'localhost' ? () => false : termMatcher([label]);
}

// Categories found per line of a text: [{ line, category }], no values. `allowed(address)` true skips an address (DH-2385).
export function scanText(text, term = () => false, host = () => false, allowed = () => false) {
  const found = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (homePath(line)) found.push({ line: i + 1, category: 'home-path' });
    if (email(line, allowed)) found.push({ line: i + 1, category: 'email' });
    if (term(line)) found.push({ line: i + 1, category: 'term' });
    if (host(line)) found.push({ line: i + 1, category: 'host-name' });
  });
  return found;
}
