// DH-1423: the installed definition of a workflow, read into the node shape hb ui's step graph draws: each node's id,
// depends_on, trigger_rule, when, loop limit, wait attention, kind (from its keys), and its about and lane (DH-1421).
// The installed file is canonical and already round-expanded; values are read here, with no YAML dependency.
import fs from 'node:fs';
import path from 'node:path';
import { parseNodes } from './models.mjs';
import { workflowFile } from './names.mjs';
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

// { name, nodes: [{ id, depends_on, trigger_rule, when, kind, loop, wait, about, lane }] }; throws on a malformed marker.
export function parseDefinition(text, name = 'workflow') {
  const yaml = text.replace(/\r\n/g, '\n');
  const { lines, nodes, owner } = parseNodes(yaml);
  const { steps } = readAbout(yaml, name);
  return {
    name,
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
      return {
        id: node.id, depends_on: value('depends_on') === null ? [] : list(value('depends_on')),
        trigger_rule: value('trigger_rule') === null ? null : scalar(value('trigger_rule')), when: value('when') === null ? null : scalar(value('when')),
        kind, ...(kind === 'loop' && { loop: { max_iterations: Number.isInteger(max) && max > 0 ? max : null } }),
        ...(kind === 'wait' && { wait: { attention: sub('wait', 'attention') } }),
        about: steps[node.id]?.about ?? null, lane: steps[node.id]?.lane ?? null,
      };
    }),
  };
}

// The project's installed definition of workflow `name`: { definition, file } or { definition: null, error } naming the
// missing or unreadable file.
export function readDefinition(dir, name) {
  if (typeof name !== 'string' || !NAME.test(name)) return { definition: null, error: 'the run names no workflow' };
  const file = workflowFile(dir, name, 'installed');
  const rel = path.relative(dir, file).split(path.sep).join('/');
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { return { definition: null, error: `${rel} is ${e.code === 'ENOENT' ? 'missing' : 'unreadable'}` }; }
  try { return { definition: parseDefinition(text, name), file: rel }; } catch (e) { return { definition: null, error: `${rel} is unreadable: ${e.message}` }; }
}
