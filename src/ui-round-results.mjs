// DH-1275: the result chip of each round in the Workflows step graph of hb ui, read from a run's recorded artifacts folder.
// Only two files are read per round: a build run's reviews/<NN>.json or a groom run's rounds/<N>/synthesis.json. Only the
// blocker count becomes text; a finding's own text is never returned.
import fs from 'node:fs';
import path from 'node:path';

const MAX_FILE = 1 << 20;
const LAYOUTS = [(n) => path.join('reviews', `${String(n).padStart(2, '0')}.json`), (n) => path.join('rounds', String(n), 'synthesis.json')];
const UNREADABLE = { text: 'not readable', state: 'unreadable' };

// One round file: null when absent, otherwise its chip. A symlink, a file over 1 MiB or an invalid findings list is not readable.
function chipOf(file) {
  let findings;
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > MAX_FILE) return UNREADABLE;
    findings = JSON.parse(fs.readFileSync(file, 'utf8'))?.findings;
  } catch (e) { return e.code === 'ENOENT' ? null : UNREADABLE; }
  if (!Array.isArray(findings) || !findings.every((f) => f && typeof f === 'object' && typeof f.severity === 'string')) return UNREADABLE;
  const blockers = findings.filter((f) => f.severity === 'blocker').length;
  return blockers ? { text: `${blockers} blocker${blockers === 1 ? '' : 's'}`, state: 'blocked' } : { text: 'approved', state: 'passed' };
}

// Round number -> { text, state } for the rounds given; a folder with neither layout gives an empty map.
export function roundResults(dir, rounds) {
  const chips = new Map();
  if (typeof dir !== 'string') return chips;
  for (const n of new Set(rounds)) {
    for (const file of LAYOUTS) {
      const found = chipOf(path.join(dir, file(n)));
      if (found) { chips.set(n, found); break; }
    }
  }
  return chips;
}
