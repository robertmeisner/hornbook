import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOCK, loadManifest, readProjectManifest, writeProjectManifest } from './manifest.mjs';
import { componentContent, diffLocks, lockFingerprint, resolveComponent } from './resolve.mjs';
import { LIMITS_FILE, resolveLimits } from './limits.mjs';
import { MODELS_FILE, applyModels, parseNodes, readModelSet, readModels, resolveModels } from './models.mjs';
import { GUIDE_DIR, readGuideSources, renderGuide, sameGuide, usageBlock } from './guide.mjs';
import { HARNESS_GITIGNORE, copyFile, exists, git, hashFile, readJson, sha256, treeHash, walk, writeFile, writeJson } from './util.mjs';

export const builderRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const builderVersion = () => readJson(path.join(builderRoot, 'package.json')).version;

export function builderIdentity() {
  const files = walk(builderRoot).filter((f) => /^(bin|src)\/|^package\.json$/.test(f));
  const head = git(builderRoot, 'rev-parse', 'HEAD');
  const clean = head.ok && git(builderRoot, 'status', '--porcelain', '--', 'bin', 'src', 'package.json').stdout.trim() === '';
  return { version: builderVersion(), fingerprint: treeHash(builderRoot, files), revision: clean ? head.stdout.trim() : null };
}

export const BASES_FILE = 'bases.json';

// `hb update <component>` names components only, so it leaves every base at its pin.
export async function lockProject(dir, { refresh = false, only, write = true } = {}) {
  const manifest = loadManifest(dir, { refresh: refresh && !only?.length });
  const file = path.join(dir, LOCK);
  const saved = readJson(file, { components: {} });
  const before = saved.components;
  const components = {};
  for (const [id, c] of Object.entries(manifest.components)) {
    const reresolve = refresh && (!only?.length || only.includes(id));
    components[id] = await resolveComponent(id, c, before[id], reresolve);
  }
  const diff = [...diffLocks(before, components), ...diffBases(saved.bases, manifest.bases)];
  const lock = { lockVersion: 1, name: manifest.name, fingerprint: lockFingerprint(components, manifest.bases), components };
  if (Object.keys(manifest.bases).length) lock.bases = manifest.bases;
  if (write) writeJson(file, lock);
  return { manifest, lock, diff };
}

function diffBases(before = {}, after = {}) {
  const lines = [];
  for (const ref of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [a, b] = [before[ref], after[ref]];
    if (!a) lines.push(`+ ${ref} ${b.version}`);
    else if (!b) lines.push(`- ${ref} ${a.version}`);
    else if (a.commit !== b.commit) lines.push(`~ ${ref} ${a.version} -> ${b.version}`);
  }
  return lines;
}

function mergePatch(target, patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete target[k];
    else if (typeof v === 'object' && !Array.isArray(v) && target[k]) mergePatch(target[k], v);
    else target[k] = v;
  }
  return target;
}

// Local adapters stay out of upstream content: overlays are recorded in the manifest.
function copyComponent({ root, files }, dest, overlay = {}) {
  for (const f of files) copyFile(path.join(root, f), path.join(dest, f));
  for (const [f, patch] of Object.entries(overlay)) {
    writeJson(path.join(dest, f), mergePatch(readJson(path.join(dest, f)), patch));
  }
}

function coreDigest(releaseDir) {
  const entries = [];
  for (const f of walk(path.join(releaseDir, 'claude'))) entries.push([`.claude/skills/${f}`, path.join(releaseDir, 'claude', f)]);
  for (const root of ['bin', 'rules']) for (const f of walk(path.join(releaseDir, root))) entries.push([`.harness/${root}/${f}`, path.join(releaseDir, root, f)]);
  const shared = path.join(releaseDir, 'archon/harness/.shared');
  // jev.json only marks the setting for hb task jev-check; leaving it out keeps groom and task identical
  // between a release with Jev on and one with it off, and it grants nothing a run can use.
  for (const f of walk(shared)) if (f !== 'jev.json') entries.push([`.archon/workflows/harness/.shared/${f}`, path.join(shared, f)]);
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return sha256(entries.map(([p, f]) => `${p}\0${hashFile(f)}\n`).join(''));
}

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

// Archon draws a loop_group as one node, so bounded loops written as hb_rounds are unrolled into
// visible rounds: <id>-r1..rN, a <cycle>-check-rN after each round, and a final <cycle> node that fails at the limit.
// The first nodes of round 1 take the loop's own depends_on; those of later rounds take the previous check and then the
// loop's depends_on, so a failed or skipped dependency of the loop skips every round, not just round 1.
// {{round}} in an inner node becomes its round number, so gate calls name their round instead of counting folders.
export function expandRounds(text, name) {
  const lines = text.split('\n');
  const out = [];
  const nodeStart = (l) => /^  - id: /.test(l);
  for (let i = 0; i < lines.length;) {
    if (!nodeStart(lines[i])) { out.push(lines[i++]); continue; }
    let end = i + 1;
    // A node ends at the next node, a top-level key, or a comment at node indentation.
    while (end < lines.length && !nodeStart(lines[end]) && !/^\S/.test(lines[end]) && !/^ {2}#/.test(lines[end])) end++;
    const block = lines.slice(i, end);
    const at = block.findIndex((l) => /^    hb_rounds:\s*$/.test(l));
    if (at < 0) { out.push(...block); i = end; continue; }
    const cycle = block[0].match(/^  - id: ([\w-]+)/)[1];
    const outer = block.find((l) => /^    depends_on: \[/.test(l))?.match(/\[(.*)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
    const body = block.slice(at + 1);
    const max = Number(body.find((l) => /^      max: /.test(l))?.split(':')[1]);
    const until = body.find((l) => /^      until_bash: /.test(l))?.replace(/^      until_bash: /, '');
    const nodesAt = body.findIndex((l) => /^      nodes:\s*$/.test(l));
    if (!Number.isInteger(max) || max < 1 || !until || nodesAt < 0) throw new Error(`${name}: ${cycle}: hb_rounds needs max, until_bash and nodes`);
    // Inner nodes, shifted from 8 to 2 spaces.
    const inner = [];
    for (const l of body.slice(nodesAt + 1)) {
      if (!l.trim()) { inner.at(-1)?.lines.push(''); continue; }
      if (!l.startsWith('        ')) throw new Error(`${name}: ${cycle}: unexpected line in hb_rounds: ${l.trim()}`);
      const shifted = l.slice(6);
      const id = shifted.match(/^  - id: ([\w-]+)/)?.[1];
      if (id) inner.push({ id, lines: [shifted] });
      else inner.at(-1).lines.push(shifted);
    }
    const ids = inner.map((n) => n.id);
    // Inner nodes exist once per round, so nothing outside the loop may name them.
    const outside = [...lines.slice(0, i), ...lines.slice(end)].join('\n');
    for (const id of ids) if (new RegExp(`\\$${id}\\.output|depends_on: \\[[^\\]]*(?<![\\w-])${id}(?![\\w-])`).test(outside)) throw new Error(`${name}: ${id} is inside ${cycle}; outside nodes may only depend on ${cycle}`);
    for (const n of inner) {
      const resume = n.lines.findIndex((l) => /^    hb_resume:/.test(l));
      if (resume >= 0) {
        if (n.lines[resume].replace(/^    hb_resume:/, '').trim() !== 'previous') throw new Error(`${name}: ${cycle}.${n.id}: hb_resume must be "previous"`);
        if (n.lines.some((l) => /^    context:/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: set either hb_resume or context, not both`);
        n.resume = resume;
      }
      if (/# hb:gate/.test(n.lines[0])) throw new Error(`${name}: ${cycle}.${n.id}: a gate cannot sit inside a loop; gate on ${cycle} instead`);
      if (n.lines.some((l) => /^    depends_on:\s*$/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: write depends_on inline`);
      n.deps = n.lines.find((l) => /^    depends_on: \[/.test(l))?.match(/\[(.*)\]/)[1].split(',').map((s) => s.trim()).filter(Boolean) ?? [];
      n.root = !n.deps.some((d) => ids.includes(d));
    }
    const leaves = ids.filter((id) => !inner.some((n) => n.deps.includes(id)));
    const ref = (s, r) => ids.reduce((acc, id) => acc.replace(new RegExp(`\\$${id}\\.output`, 'g'), `$${id}-r${r}.output`), s);
    for (let r = 1; r <= max; r++) {
      out.push(`  # ${cycle}: round ${r} of ${max}`);
      for (const n of inner) {
        if (n.root && r > 1 && n.lines.some((l) => /^    when:/.test(l))) throw new Error(`${name}: ${cycle}.${n.id}: the first node of a round cannot use when`);
        const deps = (n.root ? (r === 1 ? outer : [`${cycle}-check-r${r - 1}`, ...outer]) : n.deps.map((d) => (ids.includes(d) ? `${d}-r${r}` : d))).join(', ');
        // hb_resume: previous continues the same node's previous round; round 1 starts fresh.
        const lines = n.resume === undefined ? n.lines : n.lines.with(n.resume, r === 1 ? '    context: fresh' : `    context: { resume: ${n.id}-r${r - 1} }`);
        const body2 = lines.slice(1).filter((l) => !/^    depends_on: \[/.test(l)).map((l) => ref(l, r).replace(/\{\{round\}\}/g, String(r)));
        out.push(`  - id: ${n.id}-r${r}`);
        if (deps) out.push(`    depends_on: [${deps}]`);
        if (n.root && r > 1) out.push(`    when: "$${cycle}-check-r${r - 1}.output == 'open'"`);
        out.push(...body2);
      }
      out.push(`  - id: ${cycle}-check-r${r}`, `    depends_on: [${[...leaves.map((l) => `${l}-r${r}`), ...(r > 1 ? [`${cycle}-check-r${r - 1}`] : [])].join(', ')}]`,
        '    trigger_rule: all_done', '    bash: |', `      if ${until}; then echo settled; else echo open; fi`, '');
    }
    out.push(`  - id: ${cycle}`, `    depends_on: [${cycle}-check-r${max}]`, '    trigger_rule: all_done', '    bash: |',
      `      if ${until}; then echo "${cycle} settled"; else echo "${cycle} reached its limit of ${max} rounds without settling"; exit 1; fi`, '');
    i = end;
  }
  if (out.some((l) => /^    hb_resume:/.test(l))) throw new Error(`${name}: hb_resume is only allowed inside hb_rounds`);
  return out.join('\n');
}

const RESUME = /^\{ *resume: *([\w-]+) *\}$/;
const keyValue = (lines, node, key) => {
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

// A skill's rules as a prompt gets them: its body without the front matter, trailing blank lines dropped.
export function skillBody(text) {
  return text.replace(/\r\n/g, '\n').replace(/^---\n[^]*?\n---\n/, '').replace(/^(\s*\n)+/, '').trimEnd();
}

// {{skill-rules:NAME}} stands alone on its line and takes that line's indentation, so the body sits in the node's prompt.
// It is for steps that cannot load a skill themselves: Codex steps, and Claude steps that only name the skill in text.
export function inlineSkillRules(text, file, { allowed = [], releaseDir }) {
  const { owner } = parseNodes(text);
  return text.split('\n').map((line, i) => {
    const m = line.match(/^([ \t]*)\{\{skill-rules:([\w-]+)\}\}[ \t]*$/);
    const where = `${file}: ${owner[i]?.id ?? 'top level'}`;
    if (!m) {
      if (line.includes('{{skill-rules:')) throw new Error(`${where}: {{skill-rules:...}} must stand alone on its line`);
      return line;
    }
    const [, indent, name] = m;
    if (!allowed.includes(name)) throw new Error(`${where}: skill ${name} is not in archon.workflowSkills`);
    const skill = path.join(releaseDir, 'skills', name, 'SKILL.md');
    if (!exists(skill)) throw new Error(`${where}: skill ${name} has no SKILL.md in the release`);
    const body = skillBody(fs.readFileSync(skill, 'utf8'));
    // Archon reads $name as a variable and {{ }} as a token, so neither may reach a prompt.
    if (body.includes('$')) throw new Error(`${where}: skill ${name} text contains a dollar sign`);
    if (/\{\{|\}\}/.test(body)) throw new Error(`${where}: skill ${name} text contains a template token`);
    return body.split('\n').map((l) => (l.trim() ? indent + l : '')).join('\n');
  }).join('\n');
}

// A forked session on another provider, model or effort rereads everything without cache, so the build starts that
// node fresh instead and reports it. Runs on the source, where node ids are logical.
function sessionFallback(text, picks) {
  const { lines, nodes } = parseNodes(text);
  const fallbacks = [];
  const same = (a, b) => a.provider === b.provider && a.model === b.model && a.effort === b.effort;
  for (const n of nodes) {
    const source = keyValue(lines, n, 'context')?.match(RESUME)?.[1];
    if (!source || !picks[n.id] || !picks[source] || same(picks[n.id], picks[source])) continue;
    lines[n.keys.find((k) => k.name === 'context' && !k.claudeOnly).line] = `${' '.repeat(n.keyIndent)}context: fresh`;
    fallbacks.push({ node: n.id, source });
  }
  return { text: lines.join('\n'), fallbacks };
}

// A plain or quoted YAML scalar without its inline comment: `claude # x` is claude, `"0.02" # x` is 0.02.
const scalar = (v) => {
  const m = v?.match(/^(?:"([^"]*)"|'([^']*)'|(.*?))(?:\s+#.*)?$/);
  return m ? (m[1] ?? m[2] ?? m[3]) : v;
};

// Claude stops a step at its maxBudgetUsd; Archon 0.13.2 ignores the key on loop nodes, so they do not get it.
// A node's own provider: line wins over the workflow's. A lower cap a node already sets is kept.
export function capSteps(text, provider, stepUsd) {
  const { lines, nodes } = parseNodes(text);
  for (const n of [...nodes].reverse()) {
    const body = n.keys.find((k) => !k.claudeOnly && ['prompt', 'command'].includes(k.name));
    if (n.loop || !body) continue;
    if ((scalar(keyValue(lines, n, 'provider')) || provider) !== 'claude') continue;
    const line = `${' '.repeat(n.keyIndent)}maxBudgetUsd: ${stepUsd}`;
    const own = n.keys.find((k) => k.name === 'maxBudgetUsd' && !k.claudeOnly);
    // Next to the prompt, so the lines after the id (depends_on, when) keep their order.
    if (!own) lines.splice(body.line, 0, line);
    else if (!(Number(scalar(keyValue(lines, n, 'maxBudgetUsd'))) <= stepUsd)) lines[own.line] = line;
  }
  return lines.join('\n');
}

// YAML's escapes in a double-quoted value; \x, \u and \U are followed by hex digits.
const ESCAPES = { 0: '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v', f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', L: '\u2028', P: '\u2029' };
const HEX = { x: 2, u: 4, U: 8 };

// The value of the quoted scalar that starts at s[0], and the index after its closing quote; null when it does not
// close or has an escape YAML does not define.
function quoted(s) {
  const q = s[0];
  let out = '';
  for (let i = 1; i < s.length; i++) {
    const c = s[i];
    if (c === q) {
      if (q === "'" && s[i + 1] === "'") { out += "'"; i++; continue; }
      return { text: out, next: i + 1 };
    }
    if (c === '\n') { // a raw line break folds as in plain text: a space, or a newline for each empty line
      out = out.replace(/[ \t]+$/, '');
      let breaks = 0;
      while (/[ \t\n]/.test(s[i + 1] ?? '')) { i++; if (s[i] === '\n') breaks++; }
      out += breaks ? '\n'.repeat(breaks) : ' ';
      continue;
    }
    if (q === "'" || c !== '\\') { out += c; continue; }
    const e = s[++i];
    if (e === '\n') { // an escaped break joins the lines; each empty line after it still makes a line break, as in YAML
      let breaks = 0;
      while (/[ \t\n]/.test(s[i + 1] ?? '')) { i++; if (s[i] === '\n') breaks++; }
      out += '\n'.repeat(breaks);
      continue;
    }
    if (HEX[e]) {
      const hex = s.slice(i + 1, i + 1 + HEX[e]);
      const code = /^[0-9a-fA-F]+$/.test(hex) && hex.length === HEX[e] ? parseInt(hex, 16) : NaN;
      if (!(code <= 0x10ffff)) return null;
      out += String.fromCodePoint(code);
      i += HEX[e];
      continue;
    }
    if (!Object.hasOwn(ESCAPES, e)) return null;
    out += ESCAPES[e];
  }
  return null;
}

// YAML folds a line break between two lines of text into a space, and each empty line into a line break. A break next
// to a more-indented line is kept, as YAML keeps it. Plain lines are trimmed first, so they never count as more indented.
function fold(lines) {
  let out = '';
  let prev = null; // whether the last text line was more indented; null before the first
  let breaks = 0;
  for (const l of lines) {
    if (l === '') { breaks++; continue; }
    const more = /^\s/.test(l);
    if (prev === null) out += '\n'.repeat(breaks);
    else if (more || prev) out += '\n'.repeat(breaks + 1);
    else out += breaks ? '\n'.repeat(breaks) : ' ';
    out += l;
    prev = more;
    breaks = 0;
  }
  return out;
}

const indentOf = (l) => l.match(/^ */)[0].length;

// A block scalar. The header's chomping sets how many line breaks end the value; the lines are read at the indentation
// the header gives, or the first line's.
function block(text, indent) {
  const [header, ...body] = text.split('\n');
  const h = header.match(/^([|>])((?:[1-9][+-]?|[+-][1-9]?)?)[ \t]*(#.*)?$/);
  if (!h) return { kind: 'unreadable', reason: 'unsupported block header' };
  const digit = h[2].match(/\d/);
  const filled = body.filter((l) => l.trim());
  if (!filled.length) return { kind: 'none' };
  const ind = digit ? indent + Number(digit[0]) : Math.min(...filled.map(indentOf));
  if (filled.some((l) => indentOf(l) < ind)) return { kind: 'unreadable', reason: 'a block line is less indented than the block' };
  // A line of spaces is empty only up to the block's indentation; the spaces past it are content, as YAML keeps them.
  let trailing = 0; // blank lines at the end of the block: kept only by keep chomping
  while (body.length && body[body.length - 1].length <= ind && !body[body.length - 1].trim()) { body.pop(); trailing++; }
  const lines = body.map((l) => l.slice(ind));
  let value = h[1] === '|' ? lines.join('\n') : fold(lines);
  const chomp = h[2].replace(/\d/g, '');
  if (chomp === '') value += '\n';
  else if (chomp === '+') value += '\n'.repeat(1 + trailing);
  return value.trim() === '' ? { kind: 'none' } : { kind: 'text', text: value };
}

// The value of the node whose text starts at `first`, on lines[at]. Lines below it that are blank or more indented
// belong to it. `aliased` is set when the node was reached through an alias, which may not alias again.
function nodeValue(lines, at, first, indent, aliased) {
  let end = at + 1;
  while (end < lines.length && (!lines[end].trim() || indentOf(lines[end]) > indent)) end++;
  const text = [first, ...lines.slice(at + 1, end)].join('\n').replace(/^\s+/, '')
    .replace(/^(?:[&!]\S*\s+)+/, '') // an anchor or a tag
    .replace(/^#[^\n]*(\n|$)\s*/, ''); // a comment after the key
  if (text === '') return { kind: 'none' };
  if (text[0] === '*') {
    const a = text.match(/^\*([\w-]+)[ \t]*(#.*)?(\n|$)/);
    if (!a) return { kind: 'unreadable', reason: 'unsupported alias' };
    if (aliased) return { kind: 'unreadable', reason: 'an alias to an alias' };
    const anchor = new RegExp(`^(\\s*(?:- +)?[^\\s#&][^#]*?:[ \\t]+)&${a[1]}(?=[ \\t]|$)(.*)$`);
    const j = lines.findIndex((l, i) => i !== at && anchor.test(l));
    if (j < 0) return { kind: 'unreadable', reason: `alias *${a[1]} has no anchor in this file` };
    return nodeValue(lines, j, lines[j].match(anchor)[2], indentOf(lines[j]), true);
  }
  if (/^[|>]/.test(text)) return block(text, indent);
  if (text[0] === '"' || text[0] === "'") {
    const got = quoted(text);
    if (!got) return { kind: 'unreadable', reason: 'unterminated quote or unsupported escape' };
    if (!/^[ \t]*(#.*)?$/.test(text.slice(got.next).split('\n')[0])) return { kind: 'unreadable', reason: 'text follows the closing quote' };
    return got.text.trim() === '' ? { kind: 'none' } : { kind: 'text', text: got.text };
  }
  if (/^[[{]/.test(text)) return { kind: 'unreadable', reason: 'a flow collection is not a string' };
  const value = fold(text.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '').trim()));
  return value === '' || /^(~|null|Null|NULL)$/.test(value) ? { kind: 'none' } : { kind: 'text', text: value };
}

// The description key, plain or quoted as YAML allows.
const KEY = /^(?:description|"description"|'description'):(?=\s|$)/;

// The description: value of a workflow file, read as YAML reads that key: plain, quoted and block scalars, aliases to an
// anchor in the same file, and the spaces and line breaks YAML keeps. It never throws: a value this reader does not
// model returns { kind: 'unreadable', reason }, so the build still succeeds and the map says where to read it.
// shortcut: no YAML parser in the builder, so only the description key and its same-file aliases are read; upgrade if a workflow needs more.
export function workflowDescription(yaml) {
  const lines = yaml.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop(); // the newline that ends the file, not a blank line
  const at = lines.findIndex((l) => KEY.test(l));
  if (at < 0) return { kind: 'none' };
  return nodeValue(lines, at, lines[at].replace(KEY, ''), 0, false);
}

// With a workflow-models.yaml, node lines and per-node skill syntax go into the source before hb_rounds expansion,
// so every round instance inherits its logical node's provider.
function renderWorkflows(manifest, releaseDir, tokens, mapping, agents, stepUsd) {
  const { provider, workflowSkills = [] } = manifest.archon;
  const gates = {};
  const sessions = {};
  const sessionFallbacks = {};
  const descriptions = {};
  const dir = path.join(releaseDir, 'archon/harness');
  const files = walk(dir).filter((x) => x.endsWith('.yaml'));
  const name = (f) => path.basename(f, '.yaml');
  const sources = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')]));
  const models = mapping && resolveModels(mapping, Object.fromEntries(files.map((f) => [name(f), sources[f]])), manifest.archon, agents);
  const jev = manifest.jev === true;
  for (const f of files) {
    for (const m of sources[f].matchAll(/\{\{skill:([\w-]+)\}\}/g)) {
      if (!workflowSkills.includes(m[1])) throw new Error(`${f}: skill ${m[1]} is not in archon.workflowSkills`);
    }
    // A marker sits where its line's own indentation belongs: keep the jev variant or the nojev one,
    // then strip the marker so no rendered workflow contains one.
    let source = inlineSkillRules(sources[f], f, { allowed: workflowSkills, releaseDir }).split('\n')
      .filter((l) => !(jev ? /^[ \t]*#hb-nojev\b/.test(l) : /^[ \t]*#hb-jev\b/.test(l)))
      .map((l) => l.replace(/^([ \t]*)#hb-(?:jev|nojev)\b[ \t]+/, '$1'))
      .join('\n');
    if (models) {
      const fb = sessionFallback(source, models[name(f)]);
      source = applyModels(fb.text, models[name(f)], provider);
      if (fb.fallbacks.length) sessionFallbacks[name(f)] = fb.fallbacks;
    }
    let text = expandRounds(source, f);
    text = text
      .replace(/\{\{skill:([\w-]+)\}\}/g, (_, s) => (provider === 'codex' ? `$${s}` : `the ${s} skill`))
      .replace(/^(\s*)#hb-claude (.*)\n/gm, (_, indent, rest) => (provider === 'claude' ? `${indent}${rest}\n` : ''))
      .replace(/\{\{(\w+)\}\}/g, (all, k) => {
        if (!(k in tokens)) throw new Error(`${f}: unknown token ${all}`);
        return tokens[k];
      });
    text = capSteps(text, provider, stepUsd);
    gates[name(f)] = checkGateRules(f, text);
    sessions[name(f)] = checkSessionRules(f, text);
    descriptions[name(f)] = workflowDescription(text);
    writeFile(path.join(dir, f), text);
  }
  return { gates, models, sessions, sessionFallbacks, descriptions };
}

// guideSources is the test seam for renderGuide: when given, the skill and guide.md are built from its texts, not the builder's documents.
export async function buildRelease(dir, { bump, outDir, recovery = false, guideSources } = {}) {
  // Validates first, so a refused build leaves harness.json as it was.
  if (bump) { loadManifest(dir); bumpVersion(dir, bump); }
  const { manifest, lock, diff } = await lockProject(dir, { write: !recovery });
  const limits = resolveLimits(manifest.limits);
  const id = `${manifest.name}-${manifest.version}`;
  const out = path.resolve(outDir ?? path.join(dir, '.harness/build'), id);
  const tmp = `${out}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });

  const skills = {};
  const plugins = [];
  const tools = {};
  const components = {};
  const agents = manifest.agents ?? ['claude', 'codex'];
  let policy = '';
  let workflows;
  const ruleSets = [];

  for (const [cid, c] of Object.entries(manifest.components)) {
    const entry = lock.components[cid];
    const enabled = c.enabled !== false;
    components[cid] = { kind: c.kind, enabled, version: entry.version, license: entry.license, blockedBy: c.blockedBy };
    if (c.kind === 'tool') {
      tools[cid] = { version: entry.version, assets: entry.assets, bin: c.bin, repo: c.source.repo, tag: entry.tag };
      continue;
    }
    if (!enabled) continue;
    const content = componentContent(c, entry);
    if (c.kind === 'plugin') {
      if (agents.includes('claude')) {
        copyComponent(content, path.join(tmp, 'claude', `hb-${cid}`), c.overlay);
        plugins.push({ id: cid, dir: `hb-${cid}`, name: readJson(path.join(tmp, 'claude', `hb-${cid}`, '.claude-plugin/plugin.json')).name });
      }
      for (const s of c.codexSkills ?? []) {
        const files = content.files.filter((f) => f.startsWith(`skills/${s}/`));
        for (const f of files) copyFile(path.join(content.root, f), path.join(tmp, 'skills', f.slice('skills/'.length)));
        skills[s] = { surfaces: ['codex'], component: cid, reuse: false };
      }
    } else if (c.kind === 'skills') {
      copyComponent(content, path.join(tmp, 'skills'));
      for (const s of new Set(content.files.map((f) => f.split('/')[0]))) {
        skills[s] = { surfaces: agents, component: cid, reuse: c.reuse === 'user-if-identical' };
      }
    } else if (c.kind === 'workflows') {
      // A second workflows component may add workflows but not silently replace one.
      for (const f of content.files) {
        if (exists(path.join(tmp, 'archon/harness', f))) throw new Error(`${cid}: ${f} is already provided by another workflows component; remove or override that component instead`);
      }
      copyComponent(content, path.join(tmp, 'archon/harness'));
      workflows = { ...c, shared: { ...workflows?.shared, ...c.shared } };
    } else if (c.kind === 'backlog') {
      if (exists(path.join(tmp, 'bin'))) throw new Error(`${cid}: only one backlog component is allowed`);
      copyComponent(content, path.join(tmp, 'bin'));
    } else if (c.kind === 'backlog-rules') {
      copyComponent(content, path.join(tmp, 'rules', cid));
      ruleSets.push(cid);
    } else if (c.kind === 'policy') {
      policy = fs.readFileSync(path.join(content.root, 'policy.md'), 'utf8').replace(/\r\n/g, '\n');
    }
  }
  for (const line of manifest.policy?.append ?? []) policy += `\n${line}\n`;
  if (!policy) throw new Error('a policy component is required');
  writeFile(path.join(tmp, 'policy.md'), policy);
  if (agents.includes('claude') && exists(path.join(tmp, 'claude/hb-core'))) writeFile(path.join(tmp, 'claude/hb-core/policy.md'), policy);

  // The half-life the task script reads (hb task optimise list); written before the hash, so changing it makes a new release.
  const halfLife = manifest.optimisation?.halfLifeDays;
  if (halfLife !== undefined && exists(path.join(tmp, 'bin'))) writeJson(path.join(tmp, 'bin/optimisation-setting.json'), { halfLifeDays: halfLife });
  const backlog = exists(path.join(tmp, 'bin')) ? { scriptHash: treeHash(path.join(tmp, 'bin')), rules: ruleSets } : null;
  if (backlog) await checkRuleIds(tmp);

  // In every release, before the hashes, so changing any limit changes the release.
  writeJson(path.join(tmp, LIMITS_FILE), limits);
  // Only with pins: a base that moves changes this file, so it changes the release, even when no installed file does.
  if (lock.bases) writeJson(path.join(tmp, BASES_FILE), lock.bases);
  const builder = builderIdentity();
  let gates = {};
  let sessions = {};
  let sessionFallbacks = {};
  let models;
  let modelSource = null;
  let modelSetIgnored;
  let descriptions = {};
  if (workflows) {
    // A project's own workflow-models.yaml wins over harness.json modelSet.
    const file = readModels(dir);
    const set = manifest.modelSet ?? null;
    const mapping = file ?? (set ? readModelSet(set) : null);
    if (mapping) modelSource = file ? MODELS_FILE : `set:${set}`;
    if (file && set) modelSetIgnored = set;
    for (const [sub, from] of Object.entries(workflows.shared ?? {})) {
      const [cid, rel] = from.split(':');
      const src = componentContent(manifest.components[cid], lock.components[cid]);
      for (const f of src.files.filter((x) => x.startsWith(`${rel}/`))) {
        copyFile(path.join(src.root, f), path.join(tmp, 'archon/harness/.shared', sub, f.slice(rel.length + 1)));
      }
    }
    // Loop nodes ignore systemPrompt, so they read the policy from this file.
    writeFile(path.join(tmp, 'archon/harness/.shared/policy.md'), policy);
    writeJson(path.join(tmp, 'archon/harness/.shared/checks.json'), manifest.checks ?? {});
    writeJson(path.join(tmp, 'archon/harness/.shared/test-budget.json'), manifest.testBudget ?? {});
    writeJson(path.join(tmp, 'archon/harness/.shared/identity.json'), {
      release: id, lockFingerprint: lock.fingerprint, provider: manifest.archon.provider,
      model: manifest.archon.model, effort: manifest.archon.effort, ...(modelSource && { modelSource }),
    });
    // The installed marker that tells `hb task jev-check` this project turned Jev on.
    if (manifest.jev === true) writeJson(path.join(tmp, 'archon/harness/.shared/jev.json'), { enabled: true });
    ({ gates, models, sessions, sessionFallbacks, descriptions } = renderWorkflows(manifest, tmp, {
      provider: manifest.archon.provider, model: manifest.archon.model, effort: manifest.archon.effort,
      releaseId: id, coreDigest: coreDigest(tmp), policy: JSON.stringify(policy),
    }, mapping, agents, limits.stepUsd));
  }

  // The built-in hb-guide skill has no component: nothing enables, disables or versions it. Its files are left out of
  // the content hash below, so rebuilding a release with newer guide documents keeps the same release content.
  if (exists(path.join(tmp, 'skills/hb-guide')) || exists(path.join(tmp, 'claude/hb-guide'))) {
    throw new Error(`a component already provides hb-guide, which the builder reserves for the agent guide; rename that component's skill or plugin`);
  }
  const guideDocs = guideSources ?? readGuideSources();
  const guide = renderGuide({
    id, lockFingerprint: lock.fingerprint, builder: { version: builder.version }, components, gates, descriptions,
    checks: manifest.checks ?? {}, usage: usageBlock(fs.readFileSync(path.join(builderRoot, 'bin/hb.mjs'), 'utf8')),
  }, guideDocs);
  writeFile(path.join(tmp, GUIDE_DIR, 'SKILL.md'), guide.skill);
  if (guideSources) writeFile(path.join(tmp, GUIDE_DIR, 'guide.md'), guide.guide);
  else copyFile(path.join(builderRoot, 'docs/guide.md'), path.join(tmp, GUIDE_DIR, 'guide.md'));
  skills['hb-guide'] = { surfaces: agents, reuse: false };

  const content = treeHash(tmp, walk(tmp).filter((f) => !f.startsWith(GUIDE_DIR)));
  writeJson(path.join(tmp, LOCK), lock);
  writeJson(path.join(tmp, 'release.json'), {
    id, name: manifest.name, version: manifest.version, content, lockFingerprint: lock.fingerprint, builder,
    components, plugins, skills, tools, gates, sessions, sessionFallbacks, agents, backlog,
    archon: models ? { ...manifest.archon, models, modelSource, providers: [...new Set([manifest.archon.provider, ...Object.values(models).flatMap((w) => Object.values(w).map((m) => m.provider))])] } : manifest.archon,
  });
  const source = { ...(modelSource && { modelSource }), ...(modelSetIgnored && { modelSetIgnored }) };
  if (exists(out)) {
    const existing = readJson(path.join(out, 'release.json'));
    // The stored folder is never rewritten, because runs verify against it. Newer guide documents are reported, not copied in.
    const guideDiffers = existing.content === content && !sameGuide(tmp, out);
    fs.rmSync(tmp, { recursive: true, force: true });
    if (existing.content !== content) throw new Error(`${id} already exists with different content; bump the version`);
    return { id, dir: out, diff, unchanged: true, guideDiffers, sessionFallbacks: existing.sessionFallbacks ?? {}, ...source };
  }
  if (!recovery) writeFile(path.join(dir, '.harness/.gitignore'), HARNESS_GITIGNORE);
  fs.renameSync(tmp, out);
  return { id, dir: out, diff, unchanged: false, sessionFallbacks, ...source };
}

// Built-in and component grooming rules share one id space.
async function checkRuleIds(releaseDir) {
  const { BUILTIN } = await import(`${pathToFileURL(path.join(releaseDir, 'bin/lib/groom.mjs')).href}?${Date.now()}`);
  const seen = new Map(BUILTIN.map((r) => [r.id, 'backlog']));
  for (const set of exists(path.join(releaseDir, 'rules')) ? fs.readdirSync(path.join(releaseDir, 'rules')).sort() : []) {
    for (const f of walk(path.join(releaseDir, 'rules', set)).filter((x) => x.endsWith('.mjs'))) {
      const mod = await import(`${pathToFileURL(path.join(releaseDir, 'rules', set, f)).href}?${Date.now()}`);
      for (const rule of [mod.default, ...(mod.rules ?? [])].flat().filter(Boolean)) {
        if (seen.has(rule.id)) throw new Error(`grooming rule ${rule.id} from ${set} duplicates one from ${seen.get(rule.id)}`);
        seen.set(rule.id, set);
      }
    }
  }
}

export async function recoverRelease(project) {
  const active = readJson(path.join(project, '.harness/active.json'), {});
  if (!active.release || exists(path.join(project, '.harness/releases', active.release))) return false;
  if (!active.content) throw new Error('active release has no content hash; reinstall it');
  const saved = readJson(path.join(project, LOCK));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-recovery-'));
  try {
    const result = await buildRelease(project, { outDir: temp, recovery: true });
    const release = readJson(path.join(result.dir, 'release.json'));
    const rebuiltLock = readJson(path.join(result.dir, LOCK));
    if (result.id !== active.release || release.content !== active.content || JSON.stringify(saved) !== JSON.stringify(rebuiltLock)) throw new Error('rebuilt release content or lock mismatch');
    const dest = path.join(project, '.harness/releases', active.release);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const staging = fs.mkdtempSync(path.join(path.dirname(dest), '.rebuild-'));
    try {
      fs.cpSync(result.dir, staging, { recursive: true });
      fs.renameSync(staging, dest);
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
    return true;
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

export function bumpVersion(dir, part) {
  const m = readProjectManifest(dir);
  const v = m.version.split('.').map(Number);
  const i = ['major', 'minor', 'patch'].indexOf(part);
  if (i < 0) throw new Error(`unknown bump ${part}`);
  v[i] += 1;
  v.fill(0, i + 1);
  m.version = v.join('.');
  writeProjectManifest(dir, m);
}
