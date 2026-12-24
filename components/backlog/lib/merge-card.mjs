// Joins three texts of one task card: the card as a run or an editor loaded it, the card as the ledger holds it now, and
// the proposed card (DH-2678). The caller has checked that the versioned text did not change in the meantime, so all of
// that comes from the proposed card; what is outside the version is joined here. `joinEdit` below joins a person's edit,
// where the ledger's versioned text may have changed too (DH-2679). Pure text in and out.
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

const FRONT = /^(\uFEFF?---\n)[\s\S]*?(?=\n---)/;
const withFront = (text, yaml) => text.replace(FRONT, (_, open) => open + yaml);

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
  if (canonical(meta) !== canonical(theirs.meta)) text = withFront(text, stringifyYaml(meta));
  const split = (value) => (value ? value.split('\n') : []);
  for (const key of ['questions', 'notes', 'summary']) {
    const sides = [base, ours, theirs].map((t) => split(t.sections[key]));
    let lines = joinLines(...sides);
    if (key === 'questions') lines = settleQuestions(lines, sides[1]);
    if (lines.join('\n') !== theirs.sections[key]) text = setSection(text, key, `\n${lines.map((l) => `${l}\n`).join('')}`);
  }
  return text;
}

// Lines in blocks: a line at the margin with the blank lines before it and the indented ones under it, so a note keeps
// its details. A fenced text is one block, and so are the rows of a table.
function blocksOf(lines) {
  const blocks = [];
  let fenced = false;
  for (const line of lines) {
    const last = blocks.at(-1);
    const row = line.startsWith('|') && last?.at(-1).startsWith('|');
    if (!last) blocks.push([line]);
    else if (fenced || row || !/^\S/.test(line) || !last.some((l) => l.trim())) last.push(line);
    else blocks.push([...last.splice(last.findLastIndex((l) => l.trim()) + 1), line]);
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
  }
  return blocks;
}
// The blocks whose lines do not stand together in any of these runs of lines.
const missingFrom = (runs, blocks) => {
  const flat = (lines) => lines.map((l) => l.trimEnd()).join('\n');
  return blocks.filter((b) => !runs.some((run) => `\n${flat(run)}\n`.includes(`\n${flat(b).replace(/^\n+|\n+$/g, '')}\n`)));
};
const openText = (line) => { const [, mark, text] = line.match(CHECKLIST) ?? []; return mark === ' ' ? text.trim() : null; };
const answersTo = (lines, text) => lines.filter((l) => CHECKLIST.test(l) && openText(l) === null && isAsked([l], text));

// Notes or questions of an edit: the lines of both sides stay, the ledger's first, and a block both added stands once,
// wherever the ledger added it: a second save of the same edit finds its lines at another place. Indented lines belong to
// the line above them, so they are compared only with what the ledger added there.
// `clash` says that both sides changed the same question in different ways.
function joinEditLines(key, base, ledger, edit) {
  const [ours, theirs] = [edits(base, ledger), edits(base, edit)];
  const lines = [...base, null].flatMap((line, i) => {
    const there = [ours.added[ours.kept.slice(0, i).lastIndexOf(true) + 1]];
    const mine = blocksOf(theirs.added[i]).filter((block) => missingFrom(/^\S/.test(block.find((l) => l.trim()) ?? '') ? ours.added : there, [block]).length);
    return [...ours.added[i], ...mine.flat(), ...(i < base.length && ours.kept[i] && theirs.kept[i] ? [line] : [])];
  });
  if (key !== 'questions') return { lines, clash: false };
  const [a, b] = [ours, theirs].map((side) => side.added.flat());
  const clash = base.some((line, i) => {
    if (ours.kept[i] || theirs.kept[i] || !line.trim()) return false;
    const text = line.match(CHECKLIST)?.[2].trim();
    const [x, y] = [a, b].map((added) => (text ? answersTo(added, text) : []));
    // Without an answer that begins with the question, the sides agree when one holds all that the other added.
    return x.length || y.length ? canonical(x) !== canonical(y) : missingFrom([a], b.map((l) => [l])).length > 0 && missingFrom([b], a.map((l) => [l])).length > 0;
  });
  // A question one side added is dropped where the other side added its answer.
  const settled = (line) => { const text = openText(line); return text && [[a, b], [b, a]].some(([asks, answers]) => asks.includes(line) && !answers.includes(line) && answersTo(answers, text).length); };
  return { lines: lines.filter((line) => !settled(line)), clash };
}

// Joins the edit of a card with the ledger's card, both made from the card `seen`, by parts: a section or a front matter
// field that one side changed takes that side; the status and the ticks of a checklist, which hb writes itself, are the
// ledger's; text outside the sections is the edit's.
// Returns { text, taken: the parts from the ledger, clashes: the parts both sides changed }.
export function joinEdit(seen, ledger, edit) {
  if (edit === seen) return { text: ledger, taken: [], clashes: [] };
  const taken = [], clashes = [];
  const [base, ours, theirs] = [seen, ledger, edit].map((t) => parseTask(t).meta);
  const meta = { ...theirs, status: ours.status };
  for (const key of new Set([base, ours, theirs].flatMap(Object.keys))) {
    const [b, o, t] = [base, ours, theirs].map((m) => canonical(m[key]));
    if (key === 'status' || o === b || o === t) continue;
    if (t === b) { meta[key] = ours[key]; taken.push(key); } else clashes.push(key);
  }
  let text = edit;
  if (canonical(meta) !== canonical(theirs)) text = withFront(text, canonical(meta) === canonical(ours) ? ledger.match(FRONT)[0].replace(/^\uFEFF?---\n/, '') : stringifyYaml(meta));
  const plain = (inner) => (inner ?? '').replace(/^\n+|\s+$/g, '');
  const unticked = (part) => part.replace(/^- \[[xX]\]/gm, '- [ ]');
  for (const [key, { title, list }] of Object.entries(SECTIONS)) {
    const inner = sectionInner(ledger, key);
    const [b, o, t] = [sectionInner(seen, key), inner, sectionInner(edit, key)].map(plain);
    if (list && o !== t && unticked(o) === unticked(t)) { text = setSection(text, key, inner); continue; }
    if (o === b || o === t) continue;
    let joined = o;
    if (key === 'questions' || key === 'notes') {
      const { lines, clash } = joinEditLines(key, ...[b, o, t].map((part) => (part ? part.split('\n') : [])));
      if (clash) { clashes.push(title); continue; }
      joined = plain(lines.join('\n'));
      if (joined === t) continue;
    } else if (t !== b) { clashes.push(title); continue; }
    text = setSection(text, key, joined === o && inner ? inner : `\n${joined}${joined && '\n'}`);
    // Markers the edit broke would make the joined part read back differently.
    (plain(sectionInner(text, key)) === joined ? taken : clashes).push(title);
  }
  return { text, taken, clashes };
}
