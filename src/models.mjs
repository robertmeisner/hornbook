import { currentWorkflow, workflowMigration } from './names.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { EFFORTS } from '../components/backlog/lib/format.mjs';
import { exists, hashFile } from './util.mjs';
import { builderRoot } from './identity.mjs';

// The levels a mapping value or a task card may name; one list, shared with the task script (DH-1032).
export { EFFORTS };
export const MODELS_FILE = 'workflow-models.yaml';
// The providers the pinned Archon can register with `archon provider add`, and what hb knows of each. `unsupported` lists the
// node keys the provider cannot load (Codex fails at launch on `skills`); `nodeLines` are lines every step on it is written with,
// and `nonLoopNodeLines` lines only its non-loop steps get, because Archon refuses some keys on a loop node.
// `keys` maps each vendor of a provider that reaches several (Pi) to the variable Pi reads for its key, null for none, so a model
// is `<vendor>/<model>`. Only `keys` is project data: a manifest's `providers` adds vendors (providerTable), nothing else.
export const PROVIDER_TABLE = {
  claude: { unsupported: [] },
  codex: { unsupported: ['skills', 'hooks', 'agents', 'allowed_tools', 'denied_tools', 'sandbox', 'settingSources'] },
  // allowed_tools and denied_tools: Pi drops an unknown tool name with a warning, so a denied tool could be lifted unseen.
  // enableExtensions false: Pi loads a repository's .pi/ extensions by default, and they run with the server's permissions.
  pi: {
    keys: { openai: 'OPENAI_API_KEY' },
    unsupported: ['hooks', 'agents', 'sandbox', 'settingSources', 'plugins', 'mcp', 'allowed_tools', 'denied_tools', 'fallbackModel', 'maxBudgetUsd'],
    nodeLines: ['pi: { enableExtensions: false }'],
    // Pi failures reach Archon unclassified (upstream coleam00/Archon#6337), so only on_error: all retries a provider error such
    // as a 429; Archon 0.14.0 refuses on_error: all on a loop node, so the loop keeps no retry.
    nonLoopNodeLines: ['retry: { max_attempts: 3, on_error: all, delay_ms: 60000 }'],
  },
};
const display = { codex: 'Codex', pi: 'Pi' };

// The shipped table with the vendors a manifest's `providers` adds to entries that have `keys`; a shipped vendor keeps its variable.
export function providerTable(manifest) {
  const table = {};
  for (const [id, entry] of Object.entries(PROVIDER_TABLE)) {
    // The shipped vendors come first and again last, so they stay first in a message and keep their own variable.
    table[id] = entry.keys ? { ...entry, keys: { ...entry.keys, ...manifest?.providers?.[id]?.keys, ...entry.keys } } : entry;
  }
  return table;
}
const KEY = /^(?:([A-Za-z0-9_-]+)\.)?([A-Za-z0-9_*-]+)$/;

// Sets whose route authenticates with one ambient variable for every step instead of a config folder's login: work-claude
// runs the claude CLI on the work Claude account through the ambient ANTHROPIC_API_KEY. hb run stops before Archon starts
// when it is unset, as it does for a vendor's key.
const SET_ROUTE_KEYS = { 'work-claude': 'ANTHROPIC_API_KEY' };
const routeKey = (modelSource) => SET_ROUTE_KEYS[String(modelSource ?? '').replace(/^set:/, '')] ?? null;
// The ambient-key variable a model set authenticates its Claude steps with (work-claude), or null for any other source.
// A route that sets it is not the Claude subscription, so its steps are never paced by a Claude quota reading.
export const ambientKey = (modelSource) => routeKey(modelSource);

// DeepSeek's Anthropic-compatible API; Claude steps reach it when hb run points the Archon process at it.
export const DEEPSEEK = { url: 'https://api.deepseek.com/anthropic', key: 'DEEPSEEK_API_KEY', background: 'deepseek-flash' };
export const onDeepseek = (pick) => pick.provider === 'claude' && pick.model.startsWith('deepseek-');
// True when the release maps at least one AI step and every mapped step is on DeepSeek.
export function deepseekRelease(models) {
  const picks = Object.values(models ?? {}).flatMap((w) => Object.values(w));
  return picks.length > 0 && picks.every(onDeepseek);
}

// The key variables a release's picks need (a pick carries one as `key`), as Map { variable => first 'workflow.node' that needs it }.
// A set's route key belongs to the whole release, so its set names it.
export function keyNeeds(models, modelSource) {
  const needs = new Map();
  for (const [workflow, nodes] of Object.entries(models ?? {})) {
    for (const [node, pick] of Object.entries(nodes)) if (pick.key && !needs.has(pick.key)) needs.set(pick.key, `${workflow}.${node}`);
  }
  const route = routeKey(modelSource);
  if (route && !needs.has(route)) needs.set(route, `set:${String(modelSource).replace(/^set:/, '')}`);
  return needs;
}

export const SETS_DIR = path.join(builderRoot, 'model-sets');
export const modelSets = () => fs.readdirSync(SETS_DIR).filter((f) => f.endsWith('.yaml')).map((f) => f.slice(0, -5)).sort();

export function readModels(dir, table) {
  const file = path.join(dir, MODELS_FILE);
  return exists(file) ? parseModels(fs.readFileSync(file, 'utf8'), MODELS_FILE, table) : null;
}

export const readModelSet = (name) => parseModels(fs.readFileSync(path.join(SETS_DIR, `${name}.yaml`), 'utf8'), `model set ${name}`);

// A strict one-key-per-line subset of YAML; anything else is malformed rather than guessed at.
// label names the source in every message: workflow-models.yaml or model set <name>.
export function parseModels(text, label, table = providerTable()) {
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
    const slash = value.indexOf('/');
    if (slash < 0) fail(`${key}: value must be <provider>/<model> [effort], got: ${value}`);
    const provider = value.slice(0, slash);
    if (!Object.hasOwn(table, provider)) fail(`${key}: unknown provider ${provider}; use ${Object.keys(table).join(', ')}`);
    let rest = value.slice(slash + 1);
    // A provider with `keys` takes <vendor>/<model>; the vendor is the key's owner, and the model may hold / and :.
    let vendor = null;
    const { keys } = table[provider];
    if (keys) {
      const cut = rest.indexOf('/');
      if (cut < 0) fail(`${key}: value must be <provider>/<vendor>/<model> [effort], got: ${value}`);
      vendor = rest.slice(0, cut);
      if (!Object.hasOwn(keys, vendor)) fail(`${key}: unknown vendor ${vendor} for provider ${provider}; it has ${Object.keys(keys).join(', ')}`);
      rest = rest.slice(cut + 1);
    } else if (rest.includes('/')) fail(`${key}: value must be <provider>/<model> [effort], got: ${value}`);
    const v = rest.match(keys ? /^([A-Za-z0-9._:-]+(?:\/[A-Za-z0-9._:-]+)*)(?: (\S+))?$/ : /^([A-Za-z0-9._-]+)(?: (\S+))?$/);
    if (!v) fail(`${key}: invalid model or trailing content: ${rest}`);
    if (v[2] && !EFFORTS.includes(v[2])) fail(`${key}: unknown effort ${v[2]}; use one of ${EFFORTS.join(', ')}`);
    const step = k[2];
    const wildcard = step.includes('*');
    entries.push({
      key, line, workflow: k[1] ?? null, wildcard, provider, model: vendor ? `${vendor}/${v[1]}` : v[1], effort: v[2] ?? null,
      // The variable the vendor's key is read from, when it has one.
      ...(vendor && keys[vendor] && { variable: keys[vendor] }),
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
    if (l.trim() && (!l.trimStart().startsWith('#') || l.trimStart().startsWith('#hb-claude '))) {
      const indent = l.match(/^ */)[0].length;
      open = open.filter((n) => indent > n.indent);
      const id = l.match(/^( {2}| {8})- id: ([\w-]+)/);
      if (id && (id[1].length === 2 || open[0]?.keys.some((k) => k.name === 'hb_rounds'))) {
        const node = { id: id[2], line: i, indent: id[1].length, keyIndent: id[1].length + 2, keys: [] };
        nodes.push(node);
        open.push(node);
      } else {
        const node = open.at(-1);
        const key = node && l.match(new RegExp(`^ {${node.keyIndent}}(#hb-claude )?(["']?)([A-Za-z_][\\w-]*)\\2[ \\t]*:`));
        if (key) node.keys.push({ name: key[3], line: i, claudeOnly: Boolean(key[1]) });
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

// The gate and session rules live here, not in build.mjs: the program that hands a command to the kept copy loads them
// from that copy, and this file brings only a few others with it (DH-2833).

// A skipped ancestor would let a run complete without its gate executing.
export function checkGateRules(name, yaml) {
  // Archon injects single-quoted values, so a quoted reference compares against literal quotes.
  const quoted = yaml.split('\n').find((l) => /"\$[\w-]+\.output/.test(l) && !/^\s+when:/.test(l));
  if (quoted) throw new Error(`${name}: assign node output to a variable before quoting it: ${quoted.trim()}`);
  const nodes = new Map();
  let cur;
  for (const line of yaml.split('\n')) {
    const id = line.match(/^\s+- id: ([\w-]+)/);
    if (id) nodes.set(id[1], (cur = { deps: [], when: false, gate: false, allDone: false }));
    if (!cur) continue;
    const deps = line.match(/^\s+depends_on: \[(.*)\]/);
    if (deps) cur.deps = deps[1].split(',').map((s) => s.trim()).filter(Boolean);
    if (/^\s+when:/.test(line)) cur.when = true;
    if (/# hb:gate/.test(line)) cur.gate = true;
    if (/trigger_rule: all_done/.test(line)) cur.allDone = true;
  }
  const ancestors = (id, seen = new Set()) => {
    for (const d of nodes.get(id)?.deps ?? []) if (!seen.has(d)) { seen.add(d); ancestors(d, seen); }
    return seen;
  };
  const gates = [...nodes].filter(([, n]) => n.gate);
  if (!gates.length) throw new Error(`${name}: workflow has no # hb:gate node`);
  for (const [id, n] of gates) {
    if (n.when) throw new Error(`${name}: gate ${id} must not use when:`);
    const conditional = [...ancestors(id)].filter((a) => nodes.get(a)?.when);
    if (conditional.length && !n.allDone) throw new Error(`${name}: gate ${id} has conditional ancestors ${conditional} without trigger_rule: all_done`);
  }
  return gates.map(([id]) => id);
}

export const RESUME = /^\{ *resume: *([\w-]+) *\}$/;
export const keyValue = (lines, node, key) => {
  const k = node.keys.find((x) => x.name === key && !x.claudeOnly);
  return k && lines[k.line].slice(lines[k.line].indexOf(':') + 1).trim();
};

// Every prompt node says how its session starts, and a read-only judge never inherits an author's session:
// it starts fresh or continues its own previous round. Returns { node: 'fresh' | { resume } } for the release record.
export function checkSessionRules(name, yaml) {
  const { lines, nodes } = parseNodes(yaml);
  const sessions = {};
  for (const n of nodes) {
    const value = keyValue(lines, n, 'context');
    if (value === undefined) {
      if (n.ai && !n.loop) throw new Error(`${name}: ${n.id}: a prompt node must declare context`);
      continue;
    }
    const src = value.match(RESUME)?.[1];
    if (value !== 'fresh' && !src) throw new Error(`${name}: ${n.id}: context must be fresh or { resume: <node> }`);
    sessions[n.id] = src ? { resume: src } : 'fresh';
    const round = n.id.match(/^(.+)-r(\d+)$/);
    const ownPrevious = round && Number(round[2]) > 1 && src === `${round[1]}-r${round[2] - 1}`;
    if (keyValue(lines, n, 'mutates_checkout') === 'false' && src && !ownPrevious) throw new Error(`${name}: ${n.id}: a read-only node must be fresh or resume its own previous round`);
  }
  return sessions;
}

// Inline or block plugin lists in installed workflows. The owning key bounds the list, so prompt text cannot add entries.
export function nodePlugins({ lines, owner }, node) {
  const at = node.keys.findIndex((key) => key.name === 'plugins' && !key.claudeOnly);
  if (at < 0) return [];
  const from = node.keys[at].line;
  let to = from + 1;
  while (to < (node.keys[at + 1]?.line ?? lines.length) && owner[to] === node) to++;
  const value = lines.slice(from, to).join('\n').replace(/^[^:]*:/, '').trim();
  const items = [];
  if (value.startsWith('[')) {
    // A quote opens a scalar only at the start of an entry, and a plain scalar can span lines.
    const entry = /(?:\s|#[^\n]*\n)*("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^"'\s,\[\]#](?:(?!\s#)[^,\]])*)(?:\s|#[^\n]*\n)*([,\]])/gy;
    entry.lastIndex = 1;
    for (let match; (match = entry.exec(value));) {
      items.push(match[1]);
      if (match[2] === ']') break;
    }
  } else {
    const entries = /^[ \t]*-[ \t]+("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|.*?)(?:[ \t]+#.*)?$/gm;
    for (const match of value.matchAll(entries)) items.push(match[1]);
  }
  return items.map((item) => item.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean);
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
    if (e.workflow && !(e.workflow in workflows)) {
      const replacement = currentWorkflow(e.workflow);
      if (replacement !== e.workflow && Object.hasOwn(workflows, replacement)) throw new Error([
        `${at(e)}: replace this model key with ${replacement}${e.key.slice(e.workflow.length)} and keep its value.`,
        ...workflowMigration(),
      ].join('\n'));
      throw new Error(`${at(e)}: no workflow ${e.workflow} in this release`);
    }
  }
  const used = new Set();
  const models = {};
  const on = [];
  const off = [];
  for (const [workflow, text] of Object.entries(workflows)) {
    models[workflow] = {};
    const { lines, nodes } = parseNodes(text);
    let loop = null; // Archon gives every loop node of a workflow the workflow's one effort line
    for (const node of nodes.filter((n) => n.ai)) {
      const name = `${workflow}: node ${node.id}`;
      const own = node.keys.find((k) => ['provider', 'model', 'effort'].includes(k.name));
      if (own) throw new Error(`${name} declares ${own.name}: on line ${own.line + 1}; set it in ${MODELS_FILE} instead`);
      const e = select(mapping, workflow, node.id, used);
      const pick = { provider: e.provider, model: e.model, effort: e.effort ?? effortHint(lines, node, name) ?? archon.effort, ...(e.variable && { key: e.variable }) };
      const kept = node.keys.find((k) => !k.claudeOnly && PROVIDER_TABLE[pick.provider].unsupported.includes(k.name));
      if (kept) throw new Error(`${name} keeps ${kept.name}: on line ${kept.line + 1}, which ${display[pick.provider] ?? pick.provider} cannot load; ${at(e)} maps it to ${pick.provider}. Mark the line #hb-claude or map the node to claude`);
      if (node.loop && loop && loop.effort !== pick.effort) throw new Error(`${workflow}: loop nodes ${loop.id} and ${node.id} ask for efforts ${loop.effort} and ${pick.effort}; Archon gives every loop node of a workflow the workflow's one effort, so give them the same effort`);
      if (node.loop) loop ??= { id: node.id, effort: pick.effort };
      models[workflow][node.id] = pick;
      (onDeepseek(pick) ? on : off).push(`${workflow}.${node.id}`);
    }
  }
  const unused = entries.find((e) => e.key !== 'default' && !used.has(e));
  if (unused) throw new Error(`${at(unused)}: matches no AI node`);
  if (on.length && off.length) throw new Error(`${label}: a release runs every AI step on DeepSeek or none, because hb run points the whole Archon process at DeepSeek; on DeepSeek: ${on.join(', ')}; not on DeepSeek: ${off.join(', ')}`);
  return models;
}

// The release file that holds the authoritative provider-profile bundle (DH-1169). It is inside the content hash, so the
// release.json copy is a mirror that host verification checks against it.
export const PROFILES_FILE = 'provider-profiles.json';
// The capability a release advertises when its launch host can select one of the compiled profiles at run time (DH-1170).
// A bundle without it is roster-only: its profiles can be read, but an explicit --profile is refused on it.
export const PROVIDER_SELECTION = 'profile-selection';

// The allowed provider profiles, in list order, compiled from the manifest's providerProfiles policy (DH-1169): each
// profile's mapping resolved against the release's workflow sources, its required account references checked against
// the providers its steps use, and the resolved efforts kept for DH-1173. `workflows` is { name: source text }.
export function compileProfiles(manifest, workflows, agents) {
  const policy = manifest.providerProfiles;
  if (!policy) return null;
  const table = providerTable(manifest);
  const profiles = policy.allowed.map((id) => {
    const def = policy.profiles[id];
    const mapping = def.modelSet
      ? readModelSet(def.modelSet)
      : parseModels(Object.entries(def.mapping).map(([key, value]) => `${key}: ${value}`).join('\n'), `profile ${id} mapping`, table);
    return compileProfile(id, def, mapping, resolveModels(mapping, workflows, manifest.archon, agents), table);
  });
  return { failover: policy.failover === true, profiles };
}

function compileProfile(id, def, mapping, models, table) {
  const at = `providerProfiles.profiles.${id}`;
  const fail = (msg) => { throw new Error(`${at}: ${msg}`); };
  const picks = Object.values(models).flatMap((nodes) => Object.values(nodes));
  const providers = [...new Set(picks.map((pick) => pick.provider))];
  const deepseek = deepseekRelease(models);
  const workClaude = def.modelSet === 'work-claude';
  const accounts = def.accounts ?? {};
  // The named account, not the set, picks the route (DH-2422): a Claude API key runs a mapping or any shipped set on it.
  const apiKey = providers.includes('claude') && !deepseek && Boolean(accounts.claude?.apiKeyEnv?.anthropic);
  const subscription = providers.includes('claude') && !deepseek && !workClaude && !apiKey;
  const compiled = {};
  if (deepseek) {
    if (accounts.claude !== undefined) fail('a DeepSeek profile authenticates with DEEPSEEK_API_KEY, so it takes no accounts.claude reference');
  } else if (workClaude || apiKey) {
    if (accounts.claude?.claudeConfigDir !== undefined) fail('the work-claude set uses the API route, so it excludes accounts.claude.claudeConfigDir');
    if (!accounts.claude?.apiKeyEnv?.anthropic) fail('the work-claude set requires accounts.claude.apiKeyEnv.anthropic');
    compiled.claude = { apiKeyEnv: { anthropic: { child: 'ANTHROPIC_API_KEY', source: accounts.claude.apiKeyEnv.anthropic } } };
  } else if (subscription) {
    if (!accounts.claude?.claudeConfigDir) fail('mapped Claude subscription steps require accounts.claude.claudeConfigDir');
    compiled.claude = { claudeConfigDir: accounts.claude.claudeConfigDir };
  }
  if (providers.includes('codex')) {
    if (!accounts.codex?.codexHome) fail('mapped Codex steps require accounts.codex.codexHome');
    compiled.codex = { codexHome: accounts.codex.codexHome };
  }
  // Each keyed Pi vendor a step uses needs its source; a keyless vendor is omitted from the compiled references.
  const vendors = new Map();
  for (const pick of picks) if (pick.provider === 'pi' && pick.key) vendors.set(pick.model.split('/')[0], pick.key);
  if (vendors.size) {
    compiled.pi = { apiKeyEnv: {} };
    for (const [vendor, child] of vendors) {
      const source = accounts.pi?.apiKeyEnv?.[vendor];
      if (!source) fail(`the Pi vendor ${vendor} requires accounts.pi.apiKeyEnv.${vendor}`);
      compiled.pi.apiKeyEnv[vendor] = { child, source };
    }
  }
  const efforts = Object.fromEntries(Object.entries(models).map(([workflow, nodes]) =>
    [workflow, Object.fromEntries(Object.entries(nodes).map(([node, pick]) => [node, pick.effort]))]));
  return { id, modelClass: def.modelClass ?? null, mapping, accounts: compiled, providers, efforts, models };
}

// Key-order-blind equality for JSON values compared between a recorded roster and the files it records.
const stable = (value) => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((k) => [k, stable(value[k])])) : value;
export const same = (a, b) => JSON.stringify(stable(a ?? {})) === JSON.stringify(stable(b ?? {}));
// A workflow that declares no session carries no fact to prove, so an omitted or empty entry loses nothing.
const bound = (m) => Object.fromEntries(Object.entries(m ?? {}).filter(([, nodes]) => nodes && Object.keys(nodes).length));

// The provider and model each AI node of one rendered workflow binds. Throws on an incomplete or conflicting binding.
export function parsedModels(parseNodes, text) {
  const parsed = parseNodes(text);
  const value = (node, key) => {
    const found = node.keys.find((x) => x.name === key && !x.claudeOnly);
    if (!found) return undefined;
    const line = parsed.lines[found.line];
    const raw = line.slice(line.indexOf(':') + 1).replace(/#.*$/, '').trim();
    if (raw === '') return '';
    if (/^".*"$/.test(raw) || /^'.*'$/.test(raw)) { try { return JSON.parse(raw); } catch { return raw.slice(1, -1); } }
    return raw;
  };
  const models = {};
  for (const node of parsed.nodes.filter((n) => n.ai)) {
    const provider = value(node, 'provider');
    const model = value(node, 'model');
    if (provider === undefined && model === undefined) continue;
    if (provider === undefined || model === undefined) throw new Error(`node ${node.id} has an incomplete provider or model binding`);
    const logical = node.id.replace(/-r\d+$/, '').replace(/-fresh$/, '');
    if (models[logical] && !same(models[logical], { provider, model })) throw new Error(`node ${logical} has conflicting round bindings`);
    models[logical] = { provider, model };
  }
  return models;
}

// The provider profile bundle a release records (DH-1169): the hashed roster in provider-profiles.json is the authority,
// release.json is a copy, and each variant is checked against its recorded bytes and its own effective workflow facts.
// It lives here, away from host.mjs, so both the builder host and the engine provisioning can verify it without a cycle.
// `wanted(profile, workflow)` names the variants to parse; the others are only checked against their recorded bytes.
export function providerProfileFacts(release, dir, parser = {}, wanted = () => true) {
  const recorded = release?.providerProfiles;
  if (!recorded) return null;
  const id = release?.id ?? '(unknown)';
  const refuse = (why) => { throw new Error(`release ${id} providerProfiles cannot be verified from its recorded release files (${why}); nothing was started and no receipt was written; restore ${dir} from the recorded local release and retry`); };
  let authority;
  try { authority = JSON.parse(fs.readFileSync(path.join(dir, PROFILES_FILE), 'utf8')); } catch { refuse(`${PROFILES_FILE} is missing or unreadable`); }
  if (!same(authority, recorded)) refuse(`release.json disagrees with the hashed roster in ${PROFILES_FILE}`);
  const picks = (mapping) => Object.fromEntries(Object.entries(mapping ?? {}).map(([workflow, nodes]) =>
    [workflow, Object.fromEntries(Object.entries(nodes ?? {}).map(([node, pick]) => [node, { provider: pick?.provider ?? null, model: pick?.model ?? null }]))]));
  for (const profile of authority.profiles ?? []) {
    for (const [workflow, hash] of Object.entries(profile.variants ?? {})) {
      const file = path.join(dir, 'provider-profiles', profile.id, `${workflow}.yaml`);
      let text;
      try { text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); } catch { refuse(`profile ${profile.id} variant ${workflow} is missing`); }
      if (hashFile(file) !== hash) refuse(`profile ${profile.id} variant ${workflow} differs from its recorded bytes`);
      if (!wanted(profile.id, workflow)) continue;
      if (typeof parser.checkGateRules === 'function') {
        try {
          if (!same(parser.checkGateRules(`${profile.id}/${workflow}`, text), profile.gates?.[workflow])) refuse(`profile ${profile.id} gates for ${workflow} disagree with its variant`);
        } catch (e) { refuse(`profile ${profile.id} gates for ${workflow} cannot be read (${e.message})`); }
        if (typeof parser.checkSessionRules === 'function') {
          try {
            if (!same(bound(parser.checkSessionRules(`${profile.id}/${workflow}`, text)), bound(profile.sessions?.[workflow]))) refuse(`profile ${profile.id} sessions for ${workflow} disagree with its variant`);
          } catch (e) { refuse(`profile ${profile.id} sessions for ${workflow} cannot be read (${e.message})`); }
        }
      }
      if (typeof parser.parseNodes === 'function') {
        let models;
        try { models = parsedModels(parser.parseNodes, text); } catch (e) { refuse(`profile ${profile.id} archon.models for ${workflow} cannot be read (${e.message})`); }
        if (!same(models, picks({ [workflow]: profile.models?.[workflow] })[workflow])) refuse(`profile ${profile.id} archon.models for ${workflow} disagrees with its variant`);
      }
    }
  }
  return authority;
}

// Adds node-level provider, model, (except on loop nodes) effort and non-loop fixed lines, then the provider's fixed lines, after each AI node's id line, and renders
// {{skill:x}} and #hb-claude lines for the provider of the node they sit in; lines outside AI nodes use the workflow provider.
// A loop node's effort goes on the workflow's own effort line (added before nodes: when missing), the only one Archon reads for it.
export function applyModels(text, models, provider) {
  const { lines, owner, nodes } = parseNodes(text);
  const effort = models[nodes.find((n) => n.loop && models[n.id])?.id]?.effort;
  let top = effort ? lines.findIndex((l) => /^effort:/.test(l)) : -1;
  if (effort && top < 0) top = lines.findIndex((l) => /^nodes:/.test(l));
  const out = [];
  // A step's model lines, written after the comment lines directly under its id at any indent, as readAbout reads
  // hb:about markers (DH-1486, DH-2242).
  let held = [];
  lines.forEach((l, i) => {
    const node = owner[i];
    const lead = node && owner[i - 1] === node && /^\s*#(?!hb-)/.test(l);
    if (held.length && !lead) { out.push(...held); held = []; }
    // The hint is already in the node's pick, which is written below as its effort line.
    if (node?.keys.some((k) => k.name === 'hb_effort' && k.line === i)) return;
    if (i === top) {
      out.push(`effort: ${effort}`);
      if (l.startsWith('effort:')) return;
    }
    const pick = node?.ai ? models[node.id] : null;
    const p = pick?.provider ?? provider;
    const claude = l.match(/^(\s*)#hb-claude (.*)$/);
    if (!claude) out.push(l.replace(/\{\{skill:([\w-]+)\}\}/g, (_, s) => (p === 'codex' ? `$${s}` : `the ${s} skill`)));
    else if (p === 'claude') out.push(claude[1] + claude[2]);
    if (pick && node.line === i) {
      const fixed = PROVIDER_TABLE[pick.provider];
      const add = [`provider: ${pick.provider}`, `model: ${JSON.stringify(pick.model)}`, ...(node.loop ? [] : [`effort: ${pick.effort}`, ...(fixed.nonLoopNodeLines ?? [])]), ...(fixed.nodeLines ?? [])];
      held = add.map((a) => `${' '.repeat(node.keyIndent)}${a}`);
    }
  });
  out.push(...held);
  return out.join('\n');
}
