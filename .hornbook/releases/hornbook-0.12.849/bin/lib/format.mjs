// Task file format, compatible with Backlog.md: YAML front matter plus marked sections.
import { createHash } from 'node:crypto';

const SHELL_SAFE = /^[A-Za-z0-9_./@+=,:-]+$/;
export const shellArg = (arg) => (SHELL_SAFE.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`);

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export const STATUSES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];

// The thinking efforts a task card may name, the same levels model mappings and the build accept (DH-1032).
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

// The two words of `taskSize` (DH-2820) and every number they set (docs/guide/task-size.md). A project changes the eight
// named by SIZE_NAMES with `taskLimits`; `splitAbove` and `laneCriteria` follow its `criteria`.
export const TASK_SIZES = {
  small: { criteria: 5, checks: 10, planSteps: 6, sourceFiles: 3, sourceLines: 300, supportFiles: 6, supportLines: 600, characters: 40000, splitAbove: 6, laneCriteria: 3 },
  large: { criteria: 8, checks: 40, planSteps: 12, sourceFiles: 20, sourceLines: 900, supportFiles: 40, supportLines: 1800, characters: 80000, splitAbove: 8, laneCriteria: 8 },
};
export const SIZE_NAMES = ['criteria', 'checks', 'planSteps', 'sourceFiles', 'sourceLines', 'supportFiles', 'supportLines', 'characters'];
// The model that builds by default, { model, class }, as the active release records it. The task script puts it on the
// ledger's settings under this symbol, so every reader of a size finds it and no write stores it in hb.json.
export const BUILD_MODEL = Symbol('build model');
// The word a card names, or empty text.
export const cardSize = (meta) => String(meta?.taskSize ?? '').trim();
// The word that counts for a task: its card's (or a fast-lane selection's), else the project's, else the one that fits the
// model that builds. A word nobody knows is small.
export const sizeWord = (hb, meta) => ((cardSize(meta) || hb?.taskSize || (hb?.[BUILD_MODEL]?.class === 'frontier' && 'large')) === 'large' ? 'large' : 'small');

const isMap = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
// What is wrong with a value of taskLimits, or null.
export function taskLimitsProblem(value) {
  const list = `it holds small, large or both, each with any of ${SIZE_NAMES.join(', ')} as a positive whole number`;
  if (!isMap(value)) return `taskLimits needs a JSON object, not ${JSON.stringify(value)}; ${list}`;
  for (const [word, own] of Object.entries(value)) {
    if (!Object.hasOwn(TASK_SIZES, word)) return `taskLimits knows no size ${JSON.stringify(word)}; ${list}`;
    if (!isMap(own)) return `taskLimits ${word} needs a JSON object, not ${JSON.stringify(own)}; ${list}`;
    for (const [name, number] of Object.entries(own)) {
      if (!SIZE_NAMES.includes(name)) return `taskLimits ${word} knows no number ${JSON.stringify(name)}; ${list}`;
      if (!Number.isInteger(number) || number <= 0) return `taskLimits ${word} ${name} cannot be ${JSON.stringify(number)}; ${list}`;
    }
  }
  return null;
}

// The numbers of one size in a project: hb's own under its taskLimits. `characters` is where a run is refused, `tighten`
// where shortening is advised, `own` what the project set itself.
export function sizeNumbers(hb, word) {
  const problem = hb?.taskLimits !== undefined && taskLimitsProblem(hb.taskLimits);
  if (problem) throw new Error(`hb.json ${problem}`);
  const base = TASK_SIZES[word], own = hb?.taskLimits?.[word] ?? {};
  // Every new ledger once stored 40000, so exactly that number is hb's old default and nobody's choice.
  const refusal = own.characters ?? (hb?.maxRunChars === undefined || hb.maxRunChars === 40000 ? base.characters : hb.maxRunChars);
  return { ...base, ...own, ...(own.criteria && { splitAbove: own.criteria, laneCriteria: own.criteria }),
    characters: refusal, tighten: Math.min(refusal, Math.floor((own.characters ?? base.characters) / 2)), own };
}

// Section key -> heading and Backlog.md sentinel id. Checklists use AC/DOD markers. `hint` is the line under the heading
// of a new task's form; the parser never reads it.
export const SECTIONS = {
  description: { title: 'Description', marker: 'SECTION:DESCRIPTION', hint: 'Write two to four plain sentences for a person with no context: what the task achieves and why. Type the text between the marker lines below.' },
  scope: { title: 'Scope', marker: 'SECTION:HB_SCOPE', hint: 'What the change includes, as plain statements a builder can check. Type the text between the marker lines below.' },
  excluded: { title: 'Excluded', marker: 'SECTION:HB_EXCLUDED', hint: 'What the change must not do, so the builder does not widen it. Type the text between the marker lines below.' },
  acceptance: { title: 'Acceptance Criteria', marker: 'AC', list: true, hint: 'Checks that can be observed, one per line as `- [ ] text`. Include one check that tries the result for real. Start it with `after-landing:` if only the merged result can show it. Type the items between the marker lines below.' },
  dod: { title: 'Definition of Done', marker: 'DOD', list: true, hint: 'Checks every change must pass before review, one per line as `- [ ] text`. Type the items between the marker lines below.' },
  plan: { title: 'Implementation Plan', marker: 'SECTION:PLAN', hint: 'The steps to build it, numbered, with the files each step touches. Type the text between the marker lines below.' },
  questions: { title: 'Open Questions', marker: 'SECTION:HB_QUESTIONS', hint: 'Open questions, one per line as `- [ ] text`; start one with `material:` if it blocks READY. Type the items between the marker lines below.' },
  notes: { title: 'Implementation Notes', marker: 'SECTION:NOTES', hint: 'Decisions and their reasons, added as the work goes. Type the text between the marker lines below.' },
  summary: { title: 'Final Summary', marker: 'SECTION:FINAL_SUMMARY' },
};

export const NORMATIVE_SECTIONS = ['description', 'scope', 'excluded', 'acceptance', 'dod', 'plan'];
export const NORMATIVE_FIELDS = ['po', 'owner', 'coordinator', 'implementer', 'dependencies', 'baseline', 'integration', 'environment', 'paths', 'permissions'];
const LIST_FIELDS = new Set(['dependencies', 'labels', 'references', 'paths']);
const FIELD_ORDER = ['id', 'parent_task_id', 'title', 'status', 'created_date', 'updated_date', 'labels', 'dependencies', 'references', 'ordinal',
  'po', 'owner', 'coordinator', 'implementer', 'condition', 'next', 'baseline', 'integration', 'environment', 'paths', 'permissions'];

// --- YAML subset: scalars, quoted strings, flow and block lists ---

function unquote(v) {
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.startsWith('"') && v.endsWith('"')) return JSON.parse(v);
  return v;
}

function splitFlow(inner) {
  const out = [];
  let cur = '', quote = null;
  for (const ch of inner) {
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"') { quote = ch; cur += ch; continue; }
    if (ch === ',') { out.push(cur.trim()); cur = ''; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.map(unquote);
}

export function parseYaml(text) {
  const data = {};
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    try {
      if (!line.trim() || line.trimStart().startsWith('#')) continue;
      const m = line.match(/^([A-Za-z_][\w-]*):(?:\s+(.*))?$/);
      if (!m) throw new Error(`unreadable front matter line: ${line}`);
      const [, key, raw = ''] = m;
      const value = raw.trim();
      if (/^>(?:[+-]\d*|\d+[+-]?)$/.test(value) && value !== '>-') throw new Error(`unsupported folded indicator: ${value}`);
      const folded = value === '>' || value === '>-';
      const plainContinuation = value && !/^[\[\"'|>]/.test(value) && /^\s+\S/.test(lines[i + 1] ?? '');
      if (folded || plainContinuation) {
        if (plainContinuation && (/^#/.test(value) || /:(?:\s|$)|\s#/.test(raw))) throw new Error(`unreadable multiline scalar: ${line}`);
        const parts = plainContinuation ? [value] : [];
        let indent;
        while (i + 1 < lines.length && (/^\s/.test(lines[i + 1]) || !lines[i + 1].trim())) {
          const next = lines[++i];
          const match = next.match(/^( +)(\S.*)$/);
          if (!match || (indent !== undefined && match[1].length !== indent) || (plainContinuation ? /:(?:\s|$)|\s#/.test(match[2]) : /:$/.test(match[2])) || match[2].startsWith('#')) throw new Error(`unreadable multiline scalar: ${next}`);
          indent ??= match[1].length;
          parts.push(match[2].trimEnd());
        }
        if (!parts.length) throw new Error(`unreadable multiline scalar: ${line}`);
        data[key] = parts.join(' ') + (value === '>' ? '\n' : '');
      } else if (value === '' || value === '|-' || value === '|') {
        const items = [];
        const block = [];
        // Blank lines belong to the block while indented lines follow them.
        const continues = (j) => j < lines.length && (/^\s+\S/.test(lines[j]) || (!lines[j].trim() && continues(j + 1)));
        while (continues(i + 1)) {
          const next = lines[++i];
          if (!next.trim()) { block.push(''); continue; }
          const item = next.match(/^\s+-\s+(.*)$/) ?? next.match(/^\s+-$/);
          if (value === '' && item && !block.length) items.push(unquote((item[1] ?? '').trim()));
          else block.push(next.trim());
        }
        if (block.length) data[key] = block.join(value.startsWith('|') ? '\n' : ' ');
        else data[key] = items.length || LIST_FIELDS.has(key) ? items : '';
      } else if (value.startsWith('[') && value.endsWith(']')) data[key] = splitFlow(value.slice(1, -1));
      else data[key] = unquote(value);
    } catch (e) { e.line = i + 1; e.lineText = lines[i]; throw e; }
  }
  if (data.ordinal !== undefined && data.ordinal !== '') data.ordinal = Number(data.ordinal);
  return data;
}

const PLAIN = /^[A-Za-z0-9_./][\w ./@()+-]*$/;
function scalar(v) {
  const s = String(v);
  if (/[\x00-\x08\n-\x1f]/.test(s)) return JSON.stringify(s);
  if (s !== '' && PLAIN.test(s) && !/^(true|false|null|yes|no|~|\d[\d.:\- ]*)$/i.test(s) && !s.endsWith(' ')) return s;
  return `'${s.replace(/'/g, "''")}'`;
}

export function stringifyYaml(data) {
  const keys = [...FIELD_ORDER.filter((k) => k in data), ...Object.keys(data).filter((k) => !FIELD_ORDER.includes(k)).sort()];
  const out = [];
  for (const k of keys) {
    const v = data[k];
    if (v === undefined) continue;
    if (Array.isArray(v)) out.push(v.length ? `${k}:\n${v.map((x) => `  - ${scalar(x)}`).join('\n')}` : `${k}: []`);
    else if (typeof v === 'number') out.push(`${k}: ${v}`);
    else out.push(`${k}: ${scalar(v)}`);
  }
  return out.join('\n');
}

// A list on one line whose items every YAML reader accepts: plain words, or text in single quotes; a remark may follow.
const FLOW_LIST = /^[\w-]+: \[(?:(?:'(?:[^'\n]|'')*'|[A-Za-z0-9_./][\w ./@()+-]*)(?:, *|(?=\])))*\](?: +#.*)?$/;

// Whether hb's reader carries over all of a field's text, so that writing its value loses nothing: not for a number it
// cannot read, `|` and `>` text, or lines under an empty field that are not all items on one line, such as a remark.
function carried(block, value) {
  if (Number.isNaN(value)) return false;
  const [first, ...rest] = block.trimEnd().split('\n');
  if (/^[\w-]+:\s+[|>]-?\s*$/.test(first)) return false;
  return !/^[\w-]+:\s*$/.test(first) || rest.every((line) => /^\s+-(?:\s|$)/.test(line));
}

// The same task file with the fields of its head written as hb writes them, so each YAML reader accepts it (DH-2962).
// hb's own reader is more lenient: it takes an unescaped quotation mark or colon and the last of a repeated field.
// Remarks, valid lists on one line, fields that hb does not carry over completely, the order of the fields and the text
// under the head stay.
export function validHead(raw) {
  const text = raw.replace(/\r\n?/g, '\n');
  const m = text.match(/^(\uFEFF?---\n)([\s\S]*?)(?=\n---)/);
  if (!m) return raw;
  const meta = parseYaml(m[2]);
  const blocks = m[2].split(/\n(?=\S)/).map((block) => [block.match(/^([A-Za-z_][\w-]*):/)?.[1], block]);
  const last = new Map(blocks.map(([key], i) => [key, i]));
  const head = blocks.filter(([key], i) => !key || last.get(key) === i).map(([key, block]) => (key && !FLOW_LIST.test(block) && carried(block, meta[key]) ? stringifyYaml({ [key]: meta[key] }) : block));
  return `${m[1]}${head.join('\n')}${text.slice(m[0].length)}`;
}

// --- task files ---

export const normalizeText = (s) => String(s ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').normalize('NFC')
  .split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');

// A checklist line, as Acceptance Criteria, Definition of Done and Open Questions hold them.
export const CHECKLIST = /^- \[([ xX])\] (?:#\d+ )?(.*)$/;

function parseList(body) {
  return body.split('\n').map((l) => l.match(CHECKLIST)).filter(Boolean)
    .map(([, mark, text]) => ({ checked: mark !== ' ', text: text.trim() }));
}

export const REQUIRED_ROLES = ['po', 'coordinator', 'implementer'];

// Only a reader that omits the role projection needs the original fields.
export function shownHolder({ roles, meta }, role) {
  const name = roles === undefined ? meta?.[role] : roles?.[role]?.holder;
  return typeof name === 'string' && name.trim() ? name : '';
}

// A handover changes authority without editing the card. Check both the draft and the ledger at recording time.
export function proposalRoleProblem(meta, roles, proposed) {
  if (proposed.po !== meta.po || proposed.owner !== meta.owner) return "the proposal must keep the task's po and owner";
  for (const role of ['coordinator', 'implementer']) {
    if (proposed[role] === meta[role]) continue;
    const { holder, via } = roles?.[role] ?? {};
    if (holder && (holder !== meta[role] || via?.[holder]?.split('/').at(-1).includes('-handover-'))) {
      return `the proposal must keep the original ${role} field after handover`;
    }
  }
}

export function parseTask(raw) {
  const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('task file has no front matter');
  let meta;
  try { meta = parseYaml(m[1]); } catch (e) {
    if (e.line) e.message += ` (line ${e.line + 1}: ${e.lineText})`;
    throw e;
  }
  const body = m[2];
  const sections = {};
  for (const [key, s] of Object.entries(SECTIONS)) {
    const begin = `<!-- ${s.marker}:BEGIN -->`;
    const end = `<!-- ${s.marker}:END -->`;
    const a = body.indexOf(begin);
    const b = a < 0 ? -1 : body.indexOf(end, a);
    const content = a >= 0 && b > a ? body.slice(a + begin.length, b) : '';
    sections[key] = s.list ? parseList(content) : normalizeText(content);
  }
  return { meta, sections, body };
}

function sectionBlock(key, value, hint) {
  const s = SECTIONS[key];
  const content = s.list ? value.map((item, i) => `- [${item.checked ? 'x' : ' '}] #${i + 1} ${item.text}`).join('\n') : normalizeText(value);
  return `## ${s.title}\n\n${hint ? `${hint}\n\n` : ''}<!-- ${s.marker}:BEGIN -->\n${content ? `${content}\n` : ''}<!-- ${s.marker}:END -->`;
}

export function renderTask(meta, sections) {
  const blocks = Object.keys(SECTIONS).filter((k) => (SECTIONS[k].list ? sections[k]?.length : normalizeText(sections[k]))).map((k) => sectionBlock(k, sections[k]));
  return `---\n${stringifyYaml(meta)}\n---\n\n${blocks.join('\n\n')}\n`;
}

// The task `new` writes: every section but Final Summary, each with its hint and marker lines. A given section (even an
// empty one) is filled and gets no hint; a list section takes its items as text, written numbered and unticked (DH-2361).
export function renderSkeleton(meta, given = {}) {
  const blocks = Object.entries(SECTIONS).filter(([k]) => k !== 'summary').map(([k, s]) => (given[k] === undefined
    ? sectionBlock(k, s.list ? [] : '', s.hint)
    : sectionBlock(k, s.list ? given[k].map((text) => ({ checked: false, text: text.trim() })) : given[k])));
  return `---\n${stringifyYaml(meta)}\n---\n\n${blocks.join('\n\n')}\n`;
}

// Replace one front matter field while keeping the rest of the file byte for byte.
export function setField(raw, key, value) {
  const text = raw.replace(/\r\n?/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  const lines = m[1].split('\n');
  const line = `${key}: ${scalar(value)}`;
  const i = lines.findIndex((l) => l.startsWith(`${key}:`));
  if (i >= 0) {
    let j = i + 1;
    while (j < lines.length && /^\s+/.test(lines[j])) j++;
    lines.splice(i, j - i, line);
  } else lines.push(line);
  return `---\n${lines.join('\n')}\n---${text.slice(m[0].length)}`;
}

// Backlog.md file name: lowercase prefix, title with unsafe characters replaced by dashes.
export function fullTaskFileName(id, title) {
  const clean = String(title).replace(/[<>:"/\\|?*\x00-\x1F'`#%&{}$!@+=,;^~[\]]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-');
  return `${id.toLowerCase()} - ${clean || 'task'}.md`;
}

export function taskFileName(id, title) {
  const full = fullTaskFileName(id, title);
  if (Buffer.byteLength(full) <= 240) return full;
  let name = `${id.toLowerCase()} - `;
  let remaining = 240 - Buffer.byteLength(name + '.md');
  if (remaining < 0) throw new Error('task id too long for filename');
  for (const character of full.slice(name.length, -3)) {
    remaining -= Buffer.byteLength(character);
    if (remaining < 0) break;
    name += character;
  }
  return name + '.md';
}

export function normativeValues(task) {
  const values = {};
  for (const k of NORMATIVE_SECTIONS) {
    values[k] = SECTIONS[k].list ? task.sections[k].map((x) => normalizeText(x.text)) : task.sections[k];
  }
  for (const k of NORMATIVE_FIELDS) {
    const v = task.meta[k];
    values[k] = Array.isArray(v) ? v.map(normalizeText) : normalizeText(v ?? '');
  }
  return values;
}

// The values of a version with a finding's exact words put in (DH-2868): { values }, or { problem } saying why they cannot
// go in. The record of a check, the edit and the READY gate share it, so what the gate builds again is what the edit wrote.
export function withExactWords(values, finding) {
  if (!/^[\w.:@+-]+$/.test(finding.id)) return { problem: 'its id must hold only letters, digits and . _ : @ + -, so that a command can name it' };
  if (!Array.isArray(finding.replace) || !finding.replace.length) return { problem: 'replace must be a list of { "old", "new" } pairs' };
  const next = { ...values };
  // A list is one text here, an item on each line.
  const read = (k) => [next[k]].flat().join('\n');
  for (const [i, pair] of finding.replace.entries()) {
    const nth = `replace pair ${i + 1}`;
    if (typeof pair?.old !== 'string' || typeof pair.new !== 'string') return { problem: `${nth} needs "old" and "new" as text` };
    const [old, put] = [pair.old, pair.new].map((s) => s.replace(/\r\n?/g, '\n').normalize('NFC'));
    if (!old.trim()) return { problem: `${nth}: "old" is blank` };
    const places = [];
    for (const k of finding.section ? [finding.section] : NORMATIVE_SECTIONS) {
      for (let at = read(k).indexOf(old); at >= 0; at = read(k).indexOf(old, at + 1)) places.push([k, at]);
    }
    if (places.length !== 1) return { problem: `${nth}: the old words ${JSON.stringify(old)} stand ${places.length} times in ${finding.section ? SECTIONS[finding.section].title : 'the text'}, not once` };
    const [[k, at]] = places;
    const text = read(k).slice(0, at) + put + read(k).slice(at + old.length);
    next[k] = SECTIONS[k].list ? text.split('\n') : text;
  }
  for (const k of NORMATIVE_SECTIONS.filter((key) => next[key] !== values[key])) {
    next[k] = SECTIONS[k].list ? next[k].map((item) => normalizeText(item).trim()) : normalizeText(next[k]);
    if (SECTIONS[k].list && next[k].includes('')) return { problem: `the words would leave a blank item in ${SECTIONS[k].title}` };
    if (read(k).search(MARKER) >= 0) return { problem: `the words would put section marker text into ${SECTIONS[k].title}` };
  }
  return canonical(next) === canonical(values) ? { problem: 'the words would change nothing' } : { values: next };
}

export const canonical = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

export const taskVersion = (task) => sha256(canonical(normativeValues(task)));

// One hash per normative section of a task, so a reviewer's earlier answer can be tied to the section it cited (DH-727).
export const valueHashes = (values) => Object.fromEntries(NORMATIVE_SECTIONS.map((k) => [k, sha256(canonical(values[k]))]));
export const sectionHashes = (task) => valueHashes(normativeValues(task));

export function openQuestions(task) {
  return task.sections.questions.split('\n').map((l) => l.match(CHECKLIST)).filter(Boolean)
    .filter(([, mark]) => mark === ' ').map(([, , text]) => ({ text, material: /^material:/i.test(text) }));
}

// One line added to a task's Implementation Notes; the notes are not normative, so the version stays.
export function appendNote(raw, line) {
  const text = raw.replace(/\r\n?/g, '\n');
  const begin = '<!-- SECTION:NOTES:BEGIN -->';
  const end = '<!-- SECTION:NOTES:END -->';
  const a = text.indexOf(begin);
  const b = a < 0 ? -1 : text.indexOf(end, a);
  if (b < 0) return `${text.replace(/\n*$/, '\n')}\n## Implementation Notes\n\n${begin}\n${line}\n${end}\n`;
  const before = text.slice(0, b);
  return `${before}${before.endsWith('\n') ? '' : '\n'}${line}\n${text.slice(b)}`;
}

// How to settle an open owner question: Open Questions is not normative, so the ticked decision saves without a new version.
export const settleLine = (id) => `write the decision on the question's line in the task file under backlog/tasks/ in the backlog checkout, tick it and run hb task save ${id} --as the owner or PO; no new version is made`;

// Any comment shaped like a section marker, defined or not, and a line that is one such comment and nothing else.
const MARKER = /<!--\s*([^>]*?)\s*:\s*(BEGIN|END)\s*-->/gi;
const LONE = new RegExp(`^${MARKER.source}$`, 'i');
const cut = (line) => line.trim().slice(0, 80);
const markersOf = (s) => ['BEGIN', 'END'].map((edge) => `<!-- ${s.marker}:${edge} -->`);

// What a proposed task file would lose when read back: unknown or unpaired markers, non-checklist lines in list sections,
// text outside every complete section, and empty normative sections. An empty list means the text reads back whole.
export function proposalProblems(raw) {
  let task;
  try { task = parseTask(raw); } catch (e) { return [`not a task file: ${e.message}`]; }
  const { body } = task;
  const { problems, spans } = sectionSpans(body);
  // Cut the complete sections out, each leaving a line break; overlapping spans are cut as one.
  let outside = '', from = 0;
  for (const [a, b] of spans) {
    outside += `${body.slice(from, Math.max(from, a))}\n`;
    from = Math.max(from, b);
  }
  outside += body.slice(from);
  const headings = new Set(Object.values(SECTIONS).map((s) => `## ${s.title}`));
  for (const line of outside.split('\n').map((l) => l.trim())) {
    if (line && !headings.has(line) && !LONE.test(line)) problems.push(`text outside any section: ${cut(line)}`);
  }
  for (const k of NORMATIVE_SECTIONS) {
    const v = task.sections[k];
    if (SECTIONS[k].list ? !v.length : !v) problems.push(`section ${SECTIONS[k].title} is empty`);
  }
  return problems;
}

// The marker problems of a task body and the [start, end) spans of its complete sections, sorted by start.
function sectionSpans(body) {
  const problems = [];
  const at = new Map(Object.values(SECTIONS).flatMap(markersOf).map((c) => [c, []]));
  for (const m of body.matchAll(MARKER)) {
    if (at.has(m[0])) at.get(m[0]).push(m.index);
    else problems.push(`unknown section marker: ${m[0]}`);
  }
  const spans = [];
  for (const s of Object.values(SECTIONS)) {
    const [bc, ec] = markersOf(s);
    const [b, e] = [at.get(bc), at.get(ec)];
    for (const [c, found] of [[bc, b], [ec, e]]) if (found.length > 1) problems.push(`section ${s.title}: ${c} appears ${found.length} times`);
    if (b.length && !e.length) problems.push(`section ${s.title}: ${bc} without ${ec}`);
    if (e.length && !b.length) problems.push(`section ${s.title}: ${ec} without ${bc}`);
    if (b.length !== 1 || e.length !== 1) continue;
    if (e[0] < b[0]) { problems.push(`section ${s.title}: END before BEGIN`); continue; }
    spans.push([b[0], e[0] + ec.length]);
    if (!s.list) continue;
    for (const line of body.slice(b[0] + bc.length, e[0]).split('\n')) {
      if (line.trim() && !CHECKLIST.test(line)) problems.push(`section ${s.title}: not a checklist item: ${cut(line)}`);
    }
  }
  return { problems, spans: spans.sort((x, y) => x[0] - y[0]) };
}

// A proposal without the lines outside every complete section that are exactly one of hb's section hints, as `new`
// writes them above empty sections (DH-2427), and the titles of the sections whose hints went, in section order. A blank
// line after a dropped hint goes with it. Nothing dropped returns the text unchanged.
export function dropHintLines(raw) {
  let task;
  try { task = parseTask(raw); } catch { return { text: raw, dropped: [] }; }
  const { body } = task;
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const { spans } = sectionSpans(body);
  const owner = new Map(Object.values(SECTIONS).filter((s) => s.hint).map((s) => [s.hint, s.title]));
  const lines = body.split('\n');
  const found = new Set();
  const kept = [];
  let at = 0, skipBlank = false;
  for (const line of lines) {
    const start = at;
    at += line.length + 1;
    const title = owner.get(line.trim());
    if (title && !spans.some(([a, b]) => start >= a && start < b)) { found.add(title); skipBlank = true; continue; }
    if (skipBlank && !line.trim()) { skipBlank = false; continue; }
    skipBlank = false;
    kept.push(line);
  }
  if (!found.size) return { text: raw, dropped: [] };
  return { text: text.slice(0, text.length - body.length) + kept.join('\n'), dropped: Object.values(SECTIONS).map((s) => s.title).filter((t) => found.has(t)) };
}

// The marker lines each section lacks under its own heading (any case), read as whole lines up to the next region start.
// A marker inside a prose line does not count. Sections whose heading is absent are not listed.
// Headings inside a complete marker span are section text.
// A marker is missing when any heading of its section lacks it.
export function markerGaps(raw) {
  const lines = raw.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trim());
  const headingOf = (line) => Object.values(SECTIONS).find((s) => line.toLowerCase() === `## ${s.title.toLowerCase()}`);
  const headings = lines.flatMap((line, i) => (line.startsWith('## ') ? [i] : []));
  const held = new Set();
  for (let i = 0; i < lines.length; i++) {
    const section = Object.values(SECTIONS).find((s) => markersOf(s)[0] === lines[i]);
    if (!section) continue;
    const end = lines.indexOf(markersOf(section)[1], i + 1);
    if (end < 0) continue;
    while (i <= end) held.add(i++);
    i--;
  }
  const starts = headings.filter((i) => !held.has(i));
  return Object.values(SECTIONS).flatMap((s) => {
    const own = starts.filter((i) => headingOf(lines[i]) === s);
    if (!own.length) return [];
    const regions = own.map((at) => new Set(lines.slice(at + 1, starts.find((i) => i > at) ?? lines.length)));
    const missing = markersOf(s).filter((m) => regions.some((r) => !r.has(m)));
    return missing.length ? [{ title: s.title, missing }] : [];
  });
}

export function stamp(at) {
  return new Date(at).toISOString().replace(/[-:]/g, '').replace('.', '');
}

// --- run message and its size budget ---

const numbered = (items) => items.map((i, n) => `${n + 1}. ${i.text}`).join('\n');
// Section key -> label in the run message, in message order.
const RUN_BLOCKS = [['description', 'Outcome'], ['scope', 'Scope'], ['excluded', 'Excluded'], ['acceptance', 'Acceptance criteria'], ['dod', 'Definition of done'], ['plan', 'Plan (advisory)']];
const runBlocks = (sections, meta = {}) => {
  const blocks = RUN_BLOCKS.map(([key, label]) => ({ name: SECTIONS[key].title, text: `${label}:\n${SECTIONS[key].list ? numbered(sections[key]) : sections[key]}` }));
  const paths = Array.isArray(meta.paths) && meta.paths.length ? `\n${meta.paths.map((p) => `- ${p}`).join('\n')}` : ' none';
  const dependencies = Array.isArray(meta.dependencies) && meta.dependencies.length ? meta.dependencies.join(', ') : 'none';
  blocks.splice(3, 0,
    { name: 'Paths', text: `Paths (planning and ownership guidance):${paths}` },
    { name: 'Permissions', text: `Permissions (additional authority beyond ordinary local implementation): ${typeof meta.permissions === 'string' && meta.permissions || 'none'}` },
    { name: 'Environment', text: `Environment (where the acceptance checks run): ${typeof meta.environment === 'string' && meta.environment || 'none'}` },
    { name: 'Dependencies', text: `Dependencies: ${dependencies}` });
  return blocks;
};

// The message hb run hands a workflow for a backlog task: its normative content, the batch baseline and the review range
// (origin/<integration>...HEAD, or the private workflow route's ref of the integration branch: the task's own change
// since its merge base with the integration branch). While the integration branch lacks the change of the task it was
// started on (`startedOn`, hb task claim --on), the range begins at that start commit, and a line says so (DH-2850).
export function runMessage({ id, version, title, sections, meta }, { batchBaseline, integration, notes, base = `origin/${integration}`, startedOn } = {}) {
  const early = startedOn?.ownRange ? startedOn : null;
  return [`Backlog task ${id} (version ${version.slice(0, 12)}): ${title}`,
    `Batch baseline: ${batchBaseline}\nReview range: ${early?.commit ?? base}...HEAD${early ? `\nThis task was started on the reviewed branch of ${early.task}, which has not landed: the range above is this task's own change and replaces ${base}...HEAD in every step.` : ''}`,
    ...runBlocks(sections, meta).map((b) => b.text), notes ? `Coordinator notes: ${notes}` : ''].filter(Boolean).join('\n\n');
}

// The characters above which the text of a task is refused; an invalid maxRunChars or taskLimits throws.
export function runBudget(hb = {}, meta) {
  const budget = hb?.maxRunChars;
  if (budget !== undefined && (!Number.isInteger(budget) || budget <= 0)) throw new Error('hb.json maxRunChars must be a positive integer');
  return sizeNumbers(hb, sizeWord(hb, meta)).characters;
}

// Size classes, smallest first. A task is in the first class whose four bounds all hold: run-text characters, acceptance
// criteria, plan steps and paths. A task above L is XL. People revise these bounds from the size tables of the cost record.
export const SIZE_CLASSES = [
  { name: 'S', chars: 6000, criteria: 5, steps: 5, paths: 4 },
  { name: 'M', chars: 12000, criteria: 10, steps: 10, paths: 8 },
  { name: 'L', chars: 20000, criteria: 15, steps: 20, paths: 15 },
];
const PLAN_STEP = /^\s*(\d+\.|-)\s/;

// A task's size is its run message with a 40-character baseline stand-in, its integration branch (main when empty, as
// preflightRun sends it) and no notes. task: { id, version, title, sections, paths?, integration? }; without its own
// paths or integration, the front matter in task.meta counts; paths count 0 when there are none.
export function taskSize(task, hb = {}, budget = runBudget(hb, task.meta)) {
  const integration = (task.integration ?? task.meta?.integration) || 'main';
  const chars = runMessage(task, { batchBaseline: '0'.repeat(40), integration }).length;
  const largest = runBlocks(task.sections, task.meta).map((b) => ({ section: b.name, chars: b.text.length }))
    .sort((a, b) => b.chars - a.chars).slice(0, 3);
  const criteria = task.sections.acceptance.length;
  const steps = task.sections.plan.split('\n').filter((l) => PLAN_STEP.test(l)).length;
  const listed = task.paths ?? task.meta?.paths;
  const paths = Array.isArray(listed) ? listed.length : 0;
  const fits = (c) => chars <= c.chars && criteria <= c.criteria && steps <= c.steps && paths <= c.paths;
  return { chars, budget, over: chars > budget, largest, criteria, steps, paths, class: SIZE_CLASSES.find(fits)?.name ?? 'XL' };
}

// What a draft of the task aims at. A project's own maxTaskCriteria or maxTaskChecks only lowers an aim: a higher number
// moves just the advice of taskCheckFinding, and null turns that advice off. `advice` holds the numbers above which a
// split or a shorter text is advised; a small task has none, and keeps the advice by size class, until the project sets
// criteria, planSteps or characters for it.
export function taskAims(hb, meta) {
  const word = sizeWord(hb, meta), { criteria, checks, splitAbove, planSteps, tighten: characters, own } = sizeNumbers(hb, word);
  const lower = (value, aim) => (Number.isInteger(value) && value > 0 ? Math.min(value, aim) : aim);
  const advice = (word === 'large' || own.criteria || own.planSteps || own.characters)
    && { criteria: hb.maxTaskCriteria === undefined ? criteria : hb.maxTaskCriteria, checks: hb.maxTaskChecks === undefined ? checks : hb.maxTaskChecks, planSteps, characters };
  return { taskSize: word, criteria: lower(hb.maxTaskCriteria, criteria), checks: lower(hb.maxTaskChecks, checks), splitAbove, planSteps, characters, ...(advice && { advice }) };
}

// Quoted interface text and code spans count as one piece of a check, whatever punctuation they hold. A span opens
// after a space or bracket and closes before one, stays on its line and holds at most 120 characters; anything else is
// counted as unquoted text, so an inch mark (5" wide. It is 6" tall.) never pairs with one in a later sentence.
// shortcut: single quotes are not read as quotes because an apostrophe looks the same; add them if tasks quote that way.
const QUOTED = /(?<![\p{L}\p{N}])"[^"\n]{0,120}"(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])`[^`\n]{0,120}`(?![\p{L}\p{N}])|“[^”\n]{0,120}”/gu;

// Mechanical checklist limits apply independently of the size class and run budget. A check is one piece of an
// acceptance criterion, cut at line ends, semicolons and sentence ends outside quoted text. Scope lines are not checks:
// they restate what the criteria already check.
export function taskCheckFinding(task, hb = {}) {
  const limit = (key, fallback) => {
    const value = hb[key] === undefined ? fallback : hb[key];
    if (value !== null && (!Number.isInteger(value) || value <= 0)) throw new Error(`hb.json ${key} must be a positive integer or null`);
    return value;
  };
  const size = sizeNumbers(hb, sizeWord(hb, task.meta));
  const criteriaLimit = limit('maxTaskCriteria', size.criteria), checksLimit = limit('maxTaskChecks', size.checks);
  const enforcement = hb.taskSizeEnforcement === undefined ? 'warn' : hb.taskSizeEnforcement;
  if (!['warn', 'refuse'].includes(enforcement)) throw new Error('hb.json taskSizeEnforcement must be warn or refuse');
  const criteria = task.sections.acceptance.length;
  const block = task.body?.match(/<!-- AC:BEGIN -->([\s\S]*?)<!-- AC:END -->/)?.[1];
  const entries = block === undefined ? task.sections.acceptance.map((item) => item.text) : [];
  if (block !== undefined) for (const line of block.split('\n')) {
    const match = line.match(CHECKLIST);
    if (match) entries.push(match[2]);
    else if (entries.length) entries[entries.length - 1] += `\n${line}`;
  }
  const checks = entries.flatMap((entry) => entry.replace(QUOTED, 'quoted').split(/\r?\n/))
    .flatMap((line) => line.replace(/^\s*(?:(?:[-+*]|\d+[.)])\s+)(?:\[[ xX]\]\s*)?/, '').split(/;|[.!?]+(?=\s|$)/))
    .filter((fragment) => fragment.trim()).length;
  const message = (criteriaLimit !== null && criteria > criteriaLimit) || (checksLimit !== null && checks > checksLimit)
    ? `${criteria} criteria, ${checks} checks; consider splitting into child tasks` : null;
  return { criteria, checks, message, enforcement };
}
