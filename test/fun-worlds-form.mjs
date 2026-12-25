// The form of the facts a 3D world is told, read from the tables of STATE.md. The sample of the handbook
// (fun-stage-handbook.test.mjs) and the facts hb makes of its records (fun-worlds-state.test.mjs) pass the same check.
import { readFileSync } from 'node:fs';

export const named = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
/** The tables of STATE.md, as { anchor: { fact: what it can be } }. */
function formOfFacts(text) {
  const form = {}; let table = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) table = form[line.replace(/^#+ /, '').toLowerCase().replaceAll(' ', '-')] = {};
    const cells = line.startsWith('| `') ? line.split('|').map((c) => c.trim()) : null; if (cells && table) table[cells[1].replaceAll('`', '')] = cells[2];
  }
  return form;
}
export const facts = formOfFacts(readFileSync(new URL('../components/fun-worlds/STATE.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n')), STATIONS = Object.keys(facts['in-a-few-words']);
const isTime = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(v) && !Number.isNaN(Date.parse(v));
/** What is wrong with a value, told by what the handbook says it can be: a list of sentences, empty when all is well. */
export function wrong(value, type, where) {
  if (type.endsWith(', or null')) return value === null ? [] : wrong(value, type.slice(0, -9), where);
  if (type.startsWith('list of ')) return Array.isArray(value) ? value.flatMap((v, i) => wrong(v, type.slice(8), `${where}[${i}]`)) : [`${where} is no list`];
  const link = type.match(/^\[.+\]\(#(.+)\)$/); if (link) return wrongIn(value, facts[link[1]], where);
  const plain = { text: () => typeof value === 'string', number: () => Number.isFinite(value), 'yes or no': () => typeof value === 'boolean',
    time: () => isTime(value), station: () => STATIONS.includes(value) }[type];
  const words = named(type, /`([^`]+)`/g); if (!plain && !words.length) return [`${where}: the handbook says "${type}", which means nothing`];
  const right = plain ? plain() : words.some((w) => (w.endsWith('…') ? String(value).startsWith(w.slice(0, -1)) : value === w));
  return right ? [] : [`${where} is ${JSON.stringify(value)}`];
}
export function wrongIn(value, table, where) {
  if (!table || !Object.keys(table).length) return [`${where}: the handbook has no table for it`];
  if (!value || typeof value !== 'object') return [`${where} is not there`];
  const extra = Object.keys(value).filter((k) => !(k in table)).map((k) => `${where}.${k} is not in the handbook`);
  return [...extra, ...Object.entries(table).flatMap(([k, type]) => (k in value ? wrong(value[k], type, `${where}.${k}`) : [`${where}.${k} is missing`]))];
}
function wrongMoment(m, where) {
  const parts = (facts['more-facts-of-each-kind'][m.kind] ?? '').split('; ').filter(Boolean).map((part) => part.split(/: (.+)/));
  const more = Object.fromEntries(parts.map(([name, type]) => [name.replaceAll('`', ''), type]));
  const { nth, ...told } = facts['a-moment'];                        // the stage counts it, so the sample has none
  return wrongIn(m, { ...told, ...more }, where);
}
export const wrongScene = ({ state, flows, moments: told }, where) => [...wrongIn(state, facts['the-state'], `${where}: state`),
  ...flows.flatMap((f, i) => wrongIn(f, facts['a-way'], `${where}: flows[${i}]`)), ...told.flatMap((m, i) => wrongMoment(m, `${where}: moments[${i}]`))];
