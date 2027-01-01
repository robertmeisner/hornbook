// DH-1423: the installed definition of a workflow, read into the node shape hb ui's step graph draws: each node's id,
// depends_on, trigger_rule, when, loop limit, wait attention, kind (from its keys), and its about and lane (DH-1421).
// DH-1426: also the workflow's about, each AI step's model and effort (its own, else the workflow's) and the list of
// installed definitions, the project's own beside the shipped ones.
// The installed file is canonical and already round-expanded; values are read here, with no YAML dependency.
import fs from 'node:fs';
import path from 'node:path';
import { parseNodes } from './models.mjs';
import { builderRoot } from './identity.mjs';
import { releasePath } from './project.mjs';
import { RELEASE_LOCK, WORKFLOW_RENAMES, statePath, workflowFile, workflowLayout } from './names.mjs';
import { readAbout } from './workflow-about.mjs';

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const KINDS = [['loop', 'loop'], ['approval', 'approval'], ['wait', 'wait'], ['prompt', 'agent'], ['command', 'agent'], ['bash', 'exec'], ['script', 'exec']];

// A plain or quoted scalar; an unquoted one ends at a ` #` comment.
function scalar(text) {
  const t = text.trim();
  if (t.startsWith('"')) { try { return JSON.parse(t.match(/^"(?:\\.|[^"\\])*"/)[0]); } catch { return null; } }
  if (t.startsWith("'")) return t.match(/^'((?:''|[^'])*)'/)?.[1].replaceAll("''", "'") ?? null;
  return t.replace(/\s+#.*$/, '') || null;
}

// An inline (`[a, b]`) or block (`- a`) list of plain or quoted scalars.
function list(text) {
  const t = text.trim();
  const items = t.startsWith('[') ? t.replace(/^\[|\][^\]]*$/g, '').split(',') : t.split('\n').map((l) => l.replace(/^\s*-\s*/, ''));
  return items.map(scalar).filter(Boolean);
}

// { name, about, nodes: [{ id, depends_on, trigger_rule, when, kind, loop, wait, about, lane, model, effort, gate }] }; throws on
// a malformed marker.
export function parseDefinition(text, name = 'workflow') {
  const yaml = text.replace(/\r\n/g, '\n');
  const { lines, nodes, owner } = parseNodes(yaml);
  const { about: marked, steps } = readAbout(yaml, name);
  // DH-1692: a workflow with no `# hb:about` marker, like a project's own, is described by its top-level `description:`.
  const described = yaml.match(/^description:(.*)((?:\n[ \t]+.*)*)/m);
  const about = marked ?? (described && (/^\s*[|>]/.test(described[1]) ? described[2].trim().replace(/\s+/g, ' ') : scalar(described[1]))) ?? null;
  // A workflow's own keys start at column 0; every node line is indented.
  const top = (key) => scalar(yaml.match(new RegExp(`^${key}:(.*)$`, 'm'))?.[1] ?? '');
  const defaults = { model: top('model'), effort: top('effort') };
  return {
    // DH-1669: a release built before DH-1421 has no # hb:about line, only the top-level description: key.
    name, about: about ?? top('description'),
    nodes: nodes.map((node) => {
      const keys = node.keys.filter((k) => !k.claudeOnly);
      // A key's value runs to the node's next key; comment lines inside it are not values.
      const value = (key) => {
        const at = keys.findIndex((k) => k.name === key);
        if (at < 0) return null;
        let to = keys[at].line + 1;
        while (to < (keys[at + 1]?.line ?? lines.length) && owner[to] === node) to++;
        return lines.slice(keys[at].line, to).filter((l) => !l.trimStart().startsWith('#')).join('\n').replace(/^[^:]*:/, '');
      };
      const sub = (key, inner) => scalar(value(key)?.match(new RegExp(`\\b${inner}:([^\\n,}]*)`))?.[1] ?? '');
      const max = Number(sub('loop', 'max_iterations'));
      const kind = KINDS.find(([k]) => keys.some((x) => x.name === k))?.[1] ?? null;
      const ai = kind === 'agent' || kind === 'loop';
      const own = (key) => (ai ? (value(key) === null ? null : scalar(value(key))) ?? defaults[key] : null);
      return {
        id: node.id, depends_on: value('depends_on') === null ? [] : list(value('depends_on')),
        trigger_rule: value('trigger_rule') === null ? null : scalar(value('trigger_rule')), when: value('when') === null ? null : scalar(value('when')),
        kind, ...(kind === 'loop' && { loop: { max_iterations: Number.isInteger(max) && max > 0 ? max : null } }),
        ...(kind === 'wait' && { wait: { attention: sub('wait', 'attention') } }),
        about: steps[node.id]?.about ?? null, lane: steps[node.id]?.lane ?? null, model: own('model'), effort: own('effort'),
        // DH-1839: a gate as src/build.mjs marks it, `# hb:gate` on the step's `- id:` line.
        gate: /# hb:gate/.test(lines[node.line]),
        // DH-3182: a script that starts an agent carries `# hb:agent` beside its about text.
        ...(steps[node.id]?.agent && { startsAgent: true }),
      };
    }),
  };
}

const ROOT = path.join('.archon', 'workflows');
const rel = (dir, file) => path.relative(dir, file).split(path.sep).join('/');
const entries = (folder) => { try { return fs.readdirSync(folder, { withFileTypes: true }); } catch { return []; } };

// The workflow names this hb ships (its `workflows` component), old names included.
const SHIPPED = new Set([...entries(path.join(builderRoot, 'components', 'workflows')).filter((e) => e.isDirectory() && NAME.test(e.name)).map((e) => e.name),
  ...Object.keys(WORKFLOW_RENAMES)]);

// DH-1692: whether the active release installed a workflows component of the project's own into Hornbook's pack, beside
// the shipped `workflows` one.
function ownComponent(dir) {
  try {
    const { release } = JSON.parse(fs.readFileSync(statePath(dir, 'active.json'), 'utf8'));
    const { components } = JSON.parse(fs.readFileSync(path.join(releasePath(dir, release), RELEASE_LOCK), 'utf8'));
    return Object.entries(components).some(([id, c]) => c?.kind === 'workflows' && id !== 'workflows');
  } catch { return false; }
}

// Every installed definition: [{ name, file, source }], `file` relative to `dir`, in each layout Archon runs: every
// `<pack>/<name>/<name>.yaml` under .archon/workflows, the active Hornbook pack's as 'shipped' and any other folder's as
// 'project' (an inactive Hornbook pack is skipped), then each `<name>/<name>.yaml` in its own folder and each
// `<name>.yaml` at the root as 'project'. With a project workflows component installed, a name in the active pack that
// this hb does not ship is that component's, so 'project'.
// shortcut: a name listed twice keeps its first file (shipped first), until a page needs to show both.
// shortcut: a component workflow is told apart by the names this hb ships, so a shipped workflow a newer hb dropped reads
// as 'project'; record each workflow's component in the release when that matters.
export function listDefinitions(dir) {
  const root = path.join(dir, ROOT);
  const active = workflowLayout(dir, 'installed').pack;
  const own = ownComponent(dir);
  const packs = entries(root).filter((e) => e.isDirectory() && !e.name.startsWith('.') && (e.name === active || !['hornbook', 'harness'].includes(e.name)))
    .map((e) => e.name).sort((a, b) => (b === active) - (a === active) || a.localeCompare(b));
  const found = [
    ...packs.flatMap((pack) => entries(path.join(root, pack)).filter((e) => e.isDirectory() && NAME.test(e.name))
      .map((e) => ({ name: e.name, file: path.join(root, pack, e.name, `${e.name}.yaml`), source: pack === active && (!own || SHIPPED.has(e.name)) ? 'shipped' : 'project' }))),
    ...packs.filter((pack) => pack !== active && NAME.test(pack)).map((name) => ({ name, file: path.join(root, name, `${name}.yaml`), source: 'project' })),
    ...entries(root).filter((e) => e.isFile() && /\.yaml$/.test(e.name) && NAME.test(e.name.slice(0, -5)))
      .map((e) => ({ name: e.name.slice(0, -5), file: path.join(root, e.name), source: 'project' })),
  ].filter((d) => fs.existsSync(d.file)).sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set();
  return found.filter((d) => !seen.has(d.name) && seen.add(d.name)).map((d) => ({ ...d, file: rel(dir, d.file) }));
}

// One listed or looked-up file read and parsed: { definition, file, source } or { definition: null, error, file, source }.
function load(dir, file, name, source) {
  const at = rel(dir, file);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { definition: null, error: `${at} is ${e.code === 'ENOENT' ? 'missing' : 'unreadable'}`, file: at, source }; }
  try { return { definition: parseDefinition(text, name), file: at, source }; } catch (e) { return { definition: null, error: `${at} is unreadable: ${e.message}`, file: at, source }; }
}

// Every installed definition, read: [{ name, file, source, definition, error }].
export const readDefinitions = (dir) => listDefinitions(dir).map((d) => ({ name: d.name, ...load(dir, path.join(dir, d.file), d.name, d.source) }));

// The project's installed definition of workflow `name`, found as listDefinitions finds it, else at the active pack's
// path: { definition, file, source } or { definition: null, error } naming the missing or unreadable file.
export function readDefinition(dir, name) {
  if (typeof name !== 'string' || !NAME.test(name)) return { definition: null, error: 'the run names no workflow' };
  const listed = listDefinitions(dir).find((d) => d.name === name);
  return listed ? load(dir, path.join(dir, listed.file), name, listed.source) : load(dir, workflowFile(dir, name, 'installed'), name, 'shipped');
}
