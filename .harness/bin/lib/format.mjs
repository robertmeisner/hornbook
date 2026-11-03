// Task file format, compatible with Backlog.md 1.55: YAML front matter plus marked sections.
import { createHash } from 'node:crypto';

export const sha256 = (data) => createHash('sha256').update(data).digest('hex');

export const STATUSES = ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE', 'DONE'];

// Section key -> heading and Backlog.md sentinel id. Checklists use AC/DOD markers.
export const SECTIONS = {
  description: { title: 'Description', marker: 'SECTION:DESCRIPTION' },
  scope: { title: 'Scope', marker: 'SECTION:HB_SCOPE' },
  excluded: { title: 'Excluded', marker: 'SECTION:HB_EXCLUDED' },
  acceptance: { title: 'Acceptance Criteria', marker: 'AC', list: true },
  dod: { title: 'Definition of Done', marker: 'DOD', list: true },
  plan: { title: 'Implementation Plan', marker: 'SECTION:PLAN' },
  questions: { title: 'Open Questions', marker: 'SECTION:HB_QUESTIONS' },
  notes: { title: 'Implementation Notes', marker: 'SECTION:NOTES' },
  summary: { title: 'Final Summary', marker: 'SECTION:FINAL_SUMMARY' },
};

export const NORMATIVE_SECTIONS = ['description', 'scope', 'excluded', 'acceptance', 'dod', 'plan'];
export const NORMATIVE_FIELDS = ['po', 'owner', 'coordinator', 'implementer', 'dependencies', 'baseline', 'integration', 'environment', 'paths', 'permissions'];
const LIST_FIELDS = new Set(['dependencies', 'labels', 'references', 'paths']);
const FIELD_ORDER = ['id', 'title', 'status', 'created_date', 'updated_date', 'labels', 'dependencies', 'references', 'ordinal',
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
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const m = line.match(/^([A-Za-z_][\w-]*):(?:\s+(.*))?$/);
    if (!m) throw new Error(`unreadable front matter line: ${line}`);
    const [, key, raw = ''] = m;
    const value = raw.trim();
    if (value === '' || value === '>-' || value === '|-' || value === '>' || value === '|') {
      const items = [];
      const block = [];
      // Blank lines belong to the block while indented lines follow them.
      const continues = (j) => j < lines.length && (/^\s+\S/.test(lines[j]) || (!lines[j].trim() && continues(j + 1)));
      while (continues(i + 1)) {
        const next = lines[++i];
        if (!next.trim()) { block.push(''); continue; }
        const item = next.match(/^\s+-\s+(.*)$/) ?? next.match(/^\s+-$/);
        if (item && !block.length) items.push(unquote((item[1] ?? '').trim()));
        else block.push(next.trim());
      }
      if (block.length) data[key] = block.join(value.startsWith('|') ? '\n' : ' ');
      else data[key] = items.length || LIST_FIELDS.has(key) ? items : '';
    } else if (value.startsWith('[') && value.endsWith(']')) data[key] = splitFlow(value.slice(1, -1));
    else data[key] = unquote(value);
  }
  if (data.ordinal !== undefined && data.ordinal !== '') data.ordinal = Number(data.ordinal);
  return data;
}

const PLAIN = /^[A-Za-z0-9_./@][\w ./@()+-]*$/;
function scalar(v) {
  const s = String(v);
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

// --- task files ---

const normalizeText = (s) => String(s ?? '').replace(/^﻿/, '').replace(/\r\n?/g, '\n').normalize('NFC')
  .split('\n').map((l) => l.replace(/[ \t]+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');

function parseList(body) {
  return body.split('\n').map((l) => l.match(/^- \[([ xX])\] (?:#\d+ )?(.*)$/)).filter(Boolean)
    .map(([, mark, text]) => ({ checked: mark !== ' ', text: text.trim() }));
}

export function parseTask(raw) {
  const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('task file has no front matter');
  const meta = parseYaml(m[1]);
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

function sectionBlock(key, value) {
  const s = SECTIONS[key];
  const content = s.list ? value.map((item, i) => `- [${item.checked ? 'x' : ' '}] #${i + 1} ${item.text}`).join('\n') : normalizeText(value);
  return `## ${s.title}\n\n<!-- ${s.marker}:BEGIN -->\n${content ? `${content}\n` : ''}<!-- ${s.marker}:END -->`;
}

export function renderTask(meta, sections) {
  const blocks = Object.keys(SECTIONS).filter((k) => (SECTIONS[k].list ? sections[k]?.length : normalizeText(sections[k]))).map((k) => sectionBlock(k, sections[k]));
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
export function taskFileName(id, title) {
  const clean = String(title).replace(/[<>:"/\\|?*\x00-\x1F'`#%&{}$!@+=,;^~[\]]/g, '').trim().replace(/\s+/g, '-').replace(/-+/g, '-');
  return `${id.toLowerCase()} - ${clean || 'task'}.md`;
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

export const canonical = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

export const taskVersion = (task) => sha256(canonical(normativeValues(task)));

export function openQuestions(task) {
  return task.sections.questions.split('\n').map((l) => l.match(/^- \[([ xX])\] (?:#\d+ )?(.*)$/)).filter(Boolean)
    .filter(([, mark]) => mark === ' ').map(([, , text]) => ({ text, material: /^material:/i.test(text) }));
}

export function stamp(at) {
  return new Date(at).toISOString().replace(/[-:]/g, '').replace('.', '');
}
