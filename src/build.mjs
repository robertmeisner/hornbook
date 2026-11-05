import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LOCK, loadManifest, readProjectManifest, writeProjectManifest } from './manifest.mjs';
import { componentContent, diffLocks, lockFingerprint, resolveComponent } from './resolve.mjs';
import { MODELS_FILE, applyModels, readModelSet, readModels, resolveModels } from './models.mjs';
import { HARNESS_GITIGNORE, copyFile, exists, git, hashFile, readJson, sha256, treeHash, walk, writeFile, writeJson } from './util.mjs';

export const builderRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const builderVersion = () => readJson(path.join(builderRoot, 'package.json')).version;

export function builderIdentity() {
  const files = walk(builderRoot).filter((f) => /^(bin|src)\/|^package\.json$/.test(f));
  const head = git(builderRoot, 'rev-parse', 'HEAD');
  const clean = head.ok && git(builderRoot, 'status', '--porcelain', '--', 'bin', 'src', 'package.json').stdout.trim() === '';
  return { version: builderVersion(), fingerprint: treeHash(builderRoot, files), revision: clean ? head.stdout.trim() : null };
}

export async function lockProject(dir, { refresh = false, only, write = true } = {}) {
  const manifest = loadManifest(dir);
  const file = path.join(dir, LOCK);
  const before = readJson(file, { components: {} }).components;
  const components = {};
  for (const [id, c] of Object.entries(manifest.components)) {
    const reresolve = refresh && (!only?.length || only.includes(id));
    components[id] = await resolveComponent(id, c, before[id], reresolve);
  }
  const diff = diffLocks(before, components);
  const lock = { lockVersion: 1, name: manifest.name, fingerprint: lockFingerprint(components), components };
  if (write) writeJson(file, lock);
  return { manifest, lock, diff };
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
  for (const f of walk(shared)) entries.push([`.archon/workflows/harness/.shared/${f}`, path.join(shared, f)]);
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
        const body2 = n.lines.slice(1).filter((l) => !/^    depends_on: \[/.test(l)).map((l) => ref(l, r).replace(/\{\{round\}\}/g, String(r)));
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
  return out.join('\n');
}

// With a workflow-models.yaml, node lines and per-node skill syntax go into the source before hb_rounds expansion,
// so every round instance inherits its logical node's provider.
function renderWorkflows(manifest, releaseDir, tokens, mapping, agents) {
  const { provider, workflowSkills = [] } = manifest.archon;
  const gates = {};
  const dir = path.join(releaseDir, 'archon/harness');
  const files = walk(dir).filter((x) => x.endsWith('.yaml'));
  const name = (f) => path.basename(f, '.yaml');
  const sources = Object.fromEntries(files.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n')]));
  const models = mapping && resolveModels(mapping, Object.fromEntries(files.map((f) => [name(f), sources[f]])), manifest.archon, agents);
  for (const f of files) {
    for (const m of sources[f].matchAll(/\{\{skill:([\w-]+)\}\}/g)) {
      if (!workflowSkills.includes(m[1])) throw new Error(`${f}: skill ${m[1]} is not in archon.workflowSkills`);
    }
    let text = expandRounds(models ? applyModels(sources[f], models[name(f)], provider) : sources[f], f);
    text = text
      .replace(/\{\{skill:([\w-]+)\}\}/g, (_, s) => (provider === 'codex' ? `$${s}` : `the ${s} skill`))
      .replace(/^(\s*)#hb-claude (.*)\n/gm, (_, indent, rest) => (provider === 'claude' ? `${indent}${rest}\n` : ''))
      .replace(/\{\{(\w+)\}\}/g, (all, k) => {
        if (!(k in tokens)) throw new Error(`${f}: unknown token ${all}`);
        return tokens[k];
      });
    gates[name(f)] = checkGateRules(f, text);
    writeFile(path.join(dir, f), text);
  }
  return { gates, models };
}

export async function buildRelease(dir, { bump, outDir, recovery = false } = {}) {
  if (bump) bumpVersion(dir, bump);
  const { manifest, lock, diff } = await lockProject(dir, { write: !recovery });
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

  const backlog = exists(path.join(tmp, 'bin')) ? { scriptHash: treeHash(path.join(tmp, 'bin')), rules: ruleSets } : null;
  if (backlog) await checkRuleIds(tmp);

  const builder = builderIdentity();
  let gates = {};
  let models;
  let modelSource = null;
  let modelSetIgnored;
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
    ({ gates, models } = renderWorkflows(manifest, tmp, {
      provider: manifest.archon.provider, model: manifest.archon.model, effort: manifest.archon.effort,
      releaseId: id, coreDigest: coreDigest(tmp), policy: JSON.stringify(policy),
    }, mapping, agents));
  }

  const content = treeHash(tmp);
  writeJson(path.join(tmp, LOCK), lock);
  writeJson(path.join(tmp, 'release.json'), {
    id, name: manifest.name, version: manifest.version, content, lockFingerprint: lock.fingerprint, builder,
    components, plugins, skills, tools, gates, agents, backlog,
    archon: models ? { ...manifest.archon, models, modelSource, providers: [...new Set([manifest.archon.provider, ...Object.values(models).flatMap((w) => Object.values(w).map((m) => m.provider))])] } : manifest.archon,
  });
  const source = { ...(modelSource && { modelSource }), ...(modelSetIgnored && { modelSetIgnored }) };
  if (exists(out)) {
    const existing = readJson(path.join(out, 'release.json'));
    fs.rmSync(tmp, { recursive: true, force: true });
    if (existing.content !== content) throw new Error(`${id} already exists with different content; bump the version`);
    return { id, dir: out, diff, unchanged: true, ...source };
  }
  if (!recovery) writeFile(path.join(dir, '.harness/.gitignore'), HARNESS_GITIGNORE);
  fs.renameSync(tmp, out);
  return { id, dir: out, diff, unchanged: false, ...source };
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
