import fs from 'node:fs';
import path from 'node:path';
import { exists } from './util.mjs';

export const MODELS_FILE = 'workflow-models.yaml';
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const PROVIDERS = ['claude', 'codex'];
// Node keys Archon's Codex provider cannot load; `skills` fails at launch.
const CLAUDE_ONLY_KEYS = ['skills', 'hooks', 'agents', 'allowed_tools', 'denied_tools', 'sandbox', 'settingSources'];
const KEY = /^(?:([A-Za-z0-9_-]+)\.)?([A-Za-z0-9_*-]+)$/;

// DeepSeek's Anthropic-compatible API; Claude steps reach it when hb run points the Archon process at it.
export const DEEPSEEK = { url: 'https://api.deepseek.com/anthropic', key: 'DEEPSEEK_API_KEY', background: 'deepseek-flash' };
export const onDeepseek = (pick) => pick.provider === 'claude' && pick.model.startsWith('deepseek-');
// True when the release maps at least one AI step and every mapped step is on DeepSeek.
export function deepseekRelease(models) {
  const picks = Object.values(models ?? {}).flatMap((w) => Object.values(w));
  return picks.length > 0 && picks.every(onDeepseek);
}

export const SETS_DIR = path.resolve(import.meta.dirname, '../model-sets');
export const modelSets = () => fs.readdirSync(SETS_DIR).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5)).sort();

export function readModels(dir) {
  const file = path.join(dir, MODELS_FILE);
  return exists(file) ? parseModels(fs.readFileSync(file, 'utf8'), MODELS_FILE) : null;
}

export const readModelSet = (name) => parseModels(fs.readFileSync(path.join(SETS_DIR, `${name}.yaml`), 'utf8'), `model set ${name}`);

// A strict one-key-per-line subset of YAML; anything else is malformed rather than guessed at.
// label names the source in every message: workflow-models.yaml or model set <name>.
export function parseModels(text, label) {
  const entries = [];
  text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').split('\n').forEach((raw, i) => {
    const line = i + 1;
    const text = raw.trimEnd();
    const fail = (msg) => { throw new Error(`${label}:${line}: ${msg}`); };
    if (!text || text.startsWith('#')) return;
    const m = text.match(/^([^\s:]+): +(\S.*)$/);
    if (!m) fail(`expected one unindented "key: value" line, got: ${text.trim()}`);
    const [, key, quoted] = m;
    const k = key.match(KEY);
    if (!k) fail(`invalid key ${key}; use default, <step> or <workflow>.<step> with letters, digits, _, - and * in the step`);
    const prev = entries.find((e) => e.key === key);
    if (prev) fail(`duplicate key ${key} (first on line ${prev.line})`);
    const value = quoted.match(/^(['"])(.*)\1$/)?.[2] ?? quoted;
    const parts = value.split('/');
    if (parts.length !== 2) fail(`${key}: value must be <provider>/<model> [effort], got: ${value}`);
    const [provider, rest] = parts;
    if (!PROVIDERS.includes(provider)) fail(`${key}: unknown provider ${provider}; use ${PROVIDERS.join(' or ')}`);
    const v = rest.match(/^([A-Za-z0-9._-]+)(?: (\S+))?$/);
    if (!v) fail(`${key}: invalid model or trailing content: ${rest}`);
    if (v[2] && !EFFORTS.includes(v[2])) fail(`${key}: unknown effort ${v[2]}; use one of ${EFFORTS.join(', ')}`);
    const step = k[2];
    const wildcard = step.includes('*');
    entries.push({
      key, line, workflow: k[1] ?? null, wildcard, provider, model: v[1], effort: v[2] ?? null,
      matches: wildcard ? ((id) => new RegExp(`^${step.replaceAll('*', '[A-Za-z0-9_-]*')}$`).test(id)) : (id) => id === step,
    });
  });
  if (!entries.some((e) => e.key === 'default')) throw new Error(`${label}: default is required`);
  return { entries, label };
}

// Logical nodes at the fixed indentation expandRounds reads: top nodes at 2 spaces, hb_rounds inner nodes at 8.
// A node's keys sit two spaces deeper than its dash, so output_format properties and block text never count.
// owner[i] is the innermost node line i belongs to.
export function parseNodes(text) {
  const lines = text.split('\n');
  const nodes = [];
  const owner = [];
  let open = [];
  lines.forEach((l, i) => {
    if (l.trim()) {
      const indent = l.match(/^ */)[0].length;
      open = open.filter((n) => indent > n.indent);
      const id = l.match(/^( {2}| {8})- id: ([\w-]+)/);
      if (id && (id[1].length === 2 || open[0]?.keys.some((k) => k.name === 'hb_rounds'))) {
        const node = { id: id[2], line: i, indent: id[1].length, keyIndent: id[1].length + 2, keys: [] };
        nodes.push(node);
        open.push(node);
      } else {
        const node = open.at(-1);
        const key = node && l.match(new RegExp(`^ {${node.keyIndent}}(#hb-claude )?([A-Za-z_][\\w-]*):`));
        if (key) node.keys.push({ name: key[2], line: i, claudeOnly: Boolean(key[1]) });
      }
    }
    owner[i] = open.at(-1) ?? null;
  });
  for (const n of nodes) {
    const plain = n.keys.filter((k) => !k.claudeOnly).map((k) => k.name);
    n.loop = plain.includes('loop');
    n.ai = n.loop || plain.includes('prompt');
  }
  return { lines, nodes, owner };
}

// Workflow-qualified keys outrank unqualified ones, which outrank default; within a level an exact key outranks wildcards.
function select({ entries, label }, workflow, step, used) {
  const levels = [entries.filter((e) => e.workflow === workflow), entries.filter((e) => !e.workflow && e.key !== 'default')]
    .map((level) => level.filter((e) => e.matches(step)));
  for (const e of levels.flat()) used.add(e);
  for (const hits of levels) {
    if (!hits.length) continue;
    const exact = hits.find((e) => !e.wildcard);
    if (exact) return exact;
    if (hits.length > 1) throw new Error(`${label}: ${workflow}.${step} matches more than one wildcard: ${hits.map((e) => `${e.key} (line ${e.line})`).join(', ')}; add an exact key`);
    return hits[0];
  }
  return entries.find((e) => e.key === 'default');
}

// `hb_effort: <level>` on an AI node is the workflow's own default effort for a step whose work is light, such as
// merging two small files. It stands in for archon.effort only: an effort the mapping gives still wins.
function effortHint(lines, node, name) {
  const key = node.keys.find((k) => k.name === 'hb_effort');
  if (!key) return null;
  const value = lines[key.line].slice(lines[key.line].indexOf(':') + 1).trim();
  if (!EFFORTS.includes(value)) throw new Error(`${name} has hb_effort ${value}; use one of ${EFFORTS.join(', ')}`);
  return value;
}

// Without a mapping a step's hint is its own effort: each checked hint line becomes the node's effort: line.
export function writeEffortHints(text, workflow) {
  const { lines, nodes } = parseNodes(text);
  for (const node of nodes) {
    if (effortHint(lines, node, `${workflow}: node ${node.id}`) === null) continue;
    const at = node.keys.find((k) => k.name === 'hb_effort').line;
    lines[at] = lines[at].replace('hb_effort:', 'effort:');
  }
  return lines.join('\n');
}

// workflows: { name: source text }. Returns { workflow: { logical node id: { provider, model, effort } } }.
export function resolveModels(mapping, workflows, archon, agents) {
  const { entries, label } = mapping;
  const at = (e) => `${label}:${e.line}: ${e.key}`;
  for (const e of entries) {
    if (!agents.includes(e.provider)) throw new Error(`${at(e)}: provider ${e.provider} is not in the manifest's agents`);
    if (e.workflow && !(e.workflow in workflows)) throw new Error(`${at(e)}: no workflow ${e.workflow} in this release`);
  }
  const used = new Set();
  const models = {};
  const on = [];
  const off = [];
  for (const [workflow, text] of Object.entries(workflows)) {
    models[workflow] = {};
    const { lines, nodes } = parseNodes(text);
    for (const node of nodes.filter((n) => n.ai)) {
      const name = `${workflow}: node ${node.id}`;
      const own = node.keys.find((k) => ['provider', 'model', 'effort'].includes(k.name));
      if (own) throw new Error(`${name} declares ${own.name}: on line ${own.line + 1}; set it in ${MODELS_FILE} instead`);
      const e = select(mapping, workflow, node.id, used);
      const pick = { provider: e.provider, model: e.model, effort: e.effort ?? effortHint(lines, node, name) ?? archon.effort };
      const kept = node.keys.find((k) => !k.claudeOnly && CLAUDE_ONLY_KEYS.includes(k.name));
      if (pick.provider === 'codex' && kept) throw new Error(`${name} keeps ${kept.name}: on line ${kept.line + 1}, which Codex cannot load; ${at(e)} maps it to codex. Mark the line #hb-claude or map the node to claude`);
      if (node.loop && pick.effort !== archon.effort) throw new Error(`${name} is a loop node and Archon ignores node effort there; ${at(e)} asks for effort ${pick.effort} but the manifest's archon.effort is ${archon.effort}`);
      models[workflow][node.id] = pick;
      (onDeepseek(pick) ? on : off).push(`${workflow}.${node.id}`);
    }
  }
  const unused = entries.find((e) => e.key !== 'default' && !used.has(e));
  if (unused) throw new Error(`${at(unused)}: matches no AI node`);
  if (on.length && off.length) throw new Error(`${label}: a release runs every AI step on DeepSeek or none, because hb run points the whole Archon process at DeepSeek; on DeepSeek: ${on.join(', ')}; not on DeepSeek: ${off.join(', ')}`);
  return models;
}

// Adds node-level provider, model and (except on loop nodes) effort after each AI node's id line, and renders
// {{skill:x}} and #hb-claude lines for the provider of the node they sit in; lines outside AI nodes use the workflow provider.
export function applyModels(text, models, provider) {
  const { lines, owner } = parseNodes(text);
  const out = [];
  lines.forEach((l, i) => {
    const node = owner[i];
    // The hint is already in the node's pick, which is written below as its effort line.
    if (node?.keys.some((k) => k.name === 'hb_effort' && k.line === i)) return;
    const pick = node?.ai ? models[node.id] : null;
    const p = pick?.provider ?? provider;
    const claude = l.match(/^(\s*)#hb-claude (.*)$/);
    if (!claude) out.push(l.replace(/\{\{skill:([\w-]+)\}\}/g, (_, s) => (p === 'codex' ? `$${s}` : `the ${s} skill`)));
    else if (p === 'claude') out.push(claude[1] + claude[2]);
    if (pick && node.line === i) {
      const add = [`provider: ${pick.provider}`, `model: ${JSON.stringify(pick.model)}`, ...(node.loop ? [] : [`effort: ${pick.effort}`])];
      out.push(...add.map((a) => `${' '.repeat(node.keyIndent)}${a}`));
    }
  });
  return out.join('\n');
}
