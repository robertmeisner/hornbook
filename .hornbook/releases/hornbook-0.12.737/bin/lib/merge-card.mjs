// Joins three texts of one task card: the card as a run or an editor loaded it, the card as the ledger holds it now, and
// the proposed card (DH-2678). The caller has checked that the versioned text did not change in the meantime, so all of
// that comes from the proposed card; what is outside the version is joined here. Pure text in and out.
import { CHECKLIST, NORMATIVE_FIELDS, SECTIONS, canonical, parseTask, stringifyYaml } from './format.mjs';

// The text between one section's marker lines, exactly as the file holds it; null when the file has no such section.
export function sectionInner(text, key) {
  const s = SECTIONS[key];
  const begin = `<!-- ${s.marker}:BEGIN -->`;
  const end = `<!-- ${s.marker}:END -->`;
  const a = text.indexOf(begin);
  const b = a < 0 ? -1 : text.indexOf(end, a);
  return a >= 0 && b > a ? text.slice(a + begin.length, b) : null;
}

const sectionBlock = (key, inner) => {
  const s = SECTIONS[key];
  return `## ${s.title}\n\n<!-- ${s.marker}:BEGIN -->${inner ?? '\n'}<!-- ${s.marker}:END -->`;
};

// A section the task file lacks is appended; its markers are what the parser reads, so its place does not matter.
export function addSection(raw, key, inner) {
  return `${raw.replace(/\s*$/, '')}\n\n${sectionBlock(key, inner)}\n`;
}

// Replaces one section's content, or adds the section when the file has no complete markers for it.
export function setSection(raw, key, inner) {
  const s = SECTIONS[key];
  const begin = `<!-- ${s.marker}:BEGIN -->`;
  const end = `<!-- ${s.marker}:END -->`;
  const a = raw.indexOf(begin);
  const b = a < 0 ? -1 : raw.indexOf(end, a);
  if (a < 0 || b <= a) return addSection(raw, key, inner);
  return raw.slice(0, a + begin.length) + inner + raw.slice(b);
}

// Whether one of these checklist lines already asks `text`: the same question, or a ticked line that begins with it,
// since people write an answer behind the question in their own words. "DH-1" is not the beginning of "DH-12".
export const isAsked = (lines, text) => lines.some((line) => {
  const [, mark, have] = line.match(CHECKLIST) ?? [];
  if (have === undefined) return false;
  return have.trim() === text || (mark !== ' ' && have.startsWith(text) && !/^[\p{L}\p{N}]{2}/u.test(have.slice(text.length - 1)));
});

// One side's edit of `base`: which base lines it kept, and the lines it added before each base line (the last entry: at
// the end). A replacement stands before the line it replaces.
function edits(base, side) {
  const common = Array.from({ length: base.length + 1 }, () => new Array(side.length + 1).fill(0));
  for (let i = base.length - 1; i >= 0; i--) for (let j = side.length - 1; j >= 0; j--) {
    common[i][j] = base[i] === side[j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
  }
  const kept = base.map(() => false);
  const added = Array.from({ length: base.length + 1 }, () => []);
  for (let i = 0, j = 0, at = 0; i < base.length || j < side.length;) {
    if (i < base.length && j < side.length && base[i] === side[j]) { kept[i++] = true; j++; at = i; }
    else if (j < side.length && (i === base.length || common[i][j + 1] >= common[i + 1][j])) added[at].push(side[j++]);
    else i++;
  }
  return { kept, added };
}

// A base line stays when both sides kept it, and every line either side added stays, the proposal's first.
function joinLines(base, ledger, proposed) {
  const [ours, theirs] = [edits(base, ledger), edits(base, proposed)];
  return [...base, null].flatMap((line, i) => [
    ...theirs.added[i],
    ...(canonical(ours.added[i]) === canonical(theirs.added[i]) ? [] : ours.added[i]),
    ...(i < base.length && ours.kept[i] && theirs.kept[i] ? [line] : []),
  ]);
}

// Leaves out an open question that stands there already, or that is answered and that the ledger does not ask again.
function settleQuestions(lines, ledger) {
  return lines.filter((line, i) => {
    const [, mark, text] = line.match(CHECKLIST) ?? [];
    if (mark !== ' ') return true;
    return !lines.slice(0, i).includes(line) && (ledger.includes(line) || !isAsked(lines.filter((l) => l !== line), text.trim()));
  });
}

export function mergeCard(loaded, ledger, proposed) {
  const [base, ours, theirs] = [loaded, ledger, proposed].map(parseTask);
  let text = proposed.replace(/\r\n?/g, '\n');
  // A field outside the version that somebody saved in the meantime wins; every other field is the proposal's.
  const meta = { ...theirs.meta };
  for (const key of new Set([...Object.keys(base.meta), ...Object.keys(ours.meta)])) {
    if (!NORMATIVE_FIELDS.includes(key) && canonical(ours.meta[key]) !== canonical(base.meta[key])) meta[key] = ours.meta[key];
  }
  // The word taskSize belongs to the task's coordinator and PO, so a proposal never changes it.
  if (ours.meta.taskSize === undefined) delete meta.taskSize; else meta.taskSize = ours.meta.taskSize;
  if (canonical(meta) !== canonical(theirs.meta)) text = text.replace(/^(\uFEFF?---\n)[\s\S]*?(?=\n---)/, (_, open) => open + stringifyYaml(meta));
  const split = (value) => (value ? value.split('\n') : []);
  for (const key of ['questions', 'notes', 'summary']) {
    const sides = [base, ours, theirs].map((t) => split(t.sections[key]));
    let lines = joinLines(...sides);
    if (key === 'questions') lines = settleQuestions(lines, sides[1]);
    if (lines.join('\n') !== theirs.sections[key]) text = setSection(text, key, `\n${lines.map((l) => `${l}\n`).join('')}`);
  }
  return text;
}
