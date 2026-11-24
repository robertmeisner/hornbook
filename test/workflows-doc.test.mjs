// docs/workflows.md must keep one section per shipped workflow, with a node table that matches its YAML.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { guideText } from './guide-text.mjs';

const root = path.join(import.meta.dirname, '..');
const indent = (l) => l.match(/^ */)[0].length;
const NODE = /^(\s*)- id:\s*([\w-]+)/;
// A build-time marker sits where its line's own indentation belongs: `  #hb-jev - id: x` is the node at
// two spaces, `    #hb-nojev depends_on: [load]` the key at four. Strip it before reading the YAML.
const MARKER = /^([ \t]*)#hb-(?:jev|nojev)\b[ \t]+/;
const stripMarker = (l) => l.replace(MARKER, '$1');

// Node id -> kind, read line by line without a YAML library. Nodes inside hb_rounds count too;
// schema properties such as `id: { type: string }` have no dash and do not.
function yamlNodes(yaml) {
  const lines = yaml.split(/\r?\n/).map(stripMarker);
  const nodes = new Map();
  lines.forEach((line, i) => {
    const m = line.match(NODE);
    if (!m) return;
    const own = m[1].length;
    let end = i + 1;
    while (end < lines.length && !(NODE.test(lines[end]) && indent(lines[end]) <= own)) end++;
    const body = [];
    // Text inside a `|` or `>` block scalar (bash, prompt text) is not a key, so it never decides the kind.
    let scalar = -1;
    for (const l of lines.slice(i + 1, end)) {
      if (scalar >= 0 && (!l.trim() || indent(l) > scalar)) continue;
      scalar = /^\s*[\w-]+:\s*[|>][-+]?\s*$/.test(l) ? indent(l) : -1;
      body.push(l);
    }
    const key = ' '.repeat(own + 2);
    const kind = /# hb:gate/.test(line) ? 'gate'
      : body.some((l) => l.startsWith(`${key}hb_rounds:`)) ? 'rounds'
        : body.some((l) => /^\s+prompt:/.test(l)) ? 'model' : 'script';
    nodes.set(m[2], kind);
  });
  return nodes;
}

function section(page, name) {
  const lines = page.split(/\r?\n/);
  const start = lines.findIndex((l) => l.startsWith(`## \`${name}\``));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines.slice(start, end < 0 ? undefined : end);
}

// The first Markdown table whose header starts with Node: id -> kind, or null when there is none.
function nodeTable(lines) {
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/`/g, ''));
  const start = lines.findIndex((l) => l.trim().startsWith('|') && cells(l)[0] === 'Node');
  if (start < 0) return null;
  const rows = new Map();
  for (const l of lines.slice(start + 2)) {
    if (!l.trim().startsWith('|')) break;
    const [id, kind] = cells(l);
    rows.set(id, (kind ?? '').toLowerCase());
  }
  return rows;
}

export function workflowDocProblems(pageText, yamlByName, readmeText, guideText) {
  const problems = [];
  for (const [name, yaml] of Object.entries(yamlByName)) {
    const lines = section(pageText, name);
    if (!lines) { problems.push(`${name}: no section`); continue; }
    if (!lines.some((l) => l.trim() === '```mermaid')) problems.push(`${name}: section has no mermaid diagram`);
    const table = nodeTable(lines);
    if (!table) { problems.push(`${name}: section has no node table`); continue; }
    if (!table.size) { problems.push(`${name}: node table is empty`); continue; }
    const nodes = yamlNodes(yaml);
    for (const id of table.keys()) if (!nodes.has(id)) problems.push(`${name}: node ${id} is in the table but not in ${name}.yaml`);
    for (const [id, kind] of nodes) {
      if (!table.has(id)) problems.push(`${name}: node ${id} is missing from the table`);
      else if (table.get(id) !== kind) problems.push(`${name}: node ${id} is ${table.get(id)} in the table but ${kind} in ${name}.yaml`);
    }
  }
  if (!/\]\(docs\/workflows\.md[#)]/.test(readmeText)) problems.push('README.md has no link to docs/workflows.md');
  if (!/\]\(workflows\.md[#)]/.test(guideText)) problems.push('docs/guide.md has no link to workflows.md');
  return problems;
}

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// The "## Jev mode" inventory: one row per model node of the shipped workflows and per coordinator check,
// with what it outputs, whether Jev or an agent answers, and why.
const TABLE = (l) => l.trim().startsWith('|') && l.trim().replace(/^\||\|$/g, '').split('|')[0].trim() === 'Model step or check';
const JEV_STEPS = new Set(['hornbook-adjudicate.propose', 'coordinator.adjudication', 'coordinator.acceptance']);
export function jevInventoryProblems(pageText, yamlByName) {
  const problems = [];
  const lines = pageText.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === '## Jev mode');
  if (start < 0) return ['docs/workflows.md has no "## Jev mode" section'];
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  const section = lines.slice(start, end < 0 ? undefined : end);
  const head = section.findIndex(TABLE);
  if (head < 0) return ['the Jev mode section has no inventory table'];
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim().replace(/`/g, ''));
  const rows = new Map();
  for (const l of section.slice(head + 2)) {
    if (!l.trim().startsWith('|')) break;
    const [name, output, who, reason] = cells(l);
    rows.set(name, { output, who, reason });
  }
  for (const [name, row] of rows) {
    if (!['Jev', 'agent'].includes(row.who)) problems.push(`${name}: expected Jev or agent in the Jev or agent column, got ${row.who || 'nothing'}`);
    else if (JEV_STEPS.has(name) !== (row.who === 'Jev')) problems.push(`${name} says ${row.who}, but only hornbook-adjudicate.propose, coordinator.adjudication and coordinator.acceptance run on Jev`);
  }
  for (const [workflow, yaml] of Object.entries(yamlByName)) {
    for (const [id, kind] of yamlNodes(yaml)) {
      if (kind === 'model' && !rows.has(`${workflow}.${id}`)) problems.push(`${workflow}.${id} is a model node with no Jev mode row`);
    }
  }
  for (const name of ['coordinator.adjudication', 'coordinator.acceptance']) if (!rows.has(name)) problems.push(`${name} has no Jev mode row`);
  return problems;
}

const real = () => {
  const dir = path.join(root, 'components/workflows');
  const yamls = Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.'))
    .map((e) => [e.name, fs.readFileSync(path.join(dir, e.name, `${e.name}.yaml`), 'utf8')]));
  return { page: read('docs/workflows.md'), yamls, readme: read('README.md'), guide: guideText() };
};

test('docs/workflows.md has a section, a diagram and a matching node table for every workflow', () => {
  const { page, yamls, readme, guide } = real();
  assert.ok(Object.keys(yamls).length >= 4, 'found the shipped workflows');
  assert.deepEqual(workflowDocProblems(page, yamls, readme, guide), []);
});

test('the Jev mode inventory covers every model node and names only the Jev steps', () => {
  const { page, yamls } = real();
  assert.deepEqual(jevInventoryProblems(page, yamls), []);
  const removed = page.replace(/^\| `hornbook-task\.implement` \|.*$/m, '');
  assert.notEqual(removed, page);
  assert.ok(jevInventoryProblems(removed, yamls).includes('hornbook-task.implement is a model node with no Jev mode row'));
  const wrong = page.replace(/^(\| `hornbook-groom\.draft` \|[^|]*\|) agent \|/m, '$1 Jev |');
  assert.notEqual(wrong, page);
  assert.ok(jevInventoryProblems(wrong, yamls).some((p) => p.startsWith('hornbook-groom.draft says Jev')));
});

test('the node kinds come from the YAML', () => {
  const { yamls } = real();
  assert.deepEqual(Object.fromEntries(yamlNodes(yamls['hornbook-selftest'])),
    { provenance: 'gate', 'required-check': 'gate', structured: 'script', 'verdict-gate': 'gate', 'final-gate': 'gate' });
  const task = yamlNodes(yamls['hornbook-task']);
  assert.equal(task.get('implement'), 'model', 'a loop prompt is a model step');
  assert.equal(task.get('review-cycle'), 'rounds');
  assert.equal(task.get('save-review'), 'script');
  assert.equal(task.has('id'), false, 'schema properties are not nodes');
});

test('the check fails when the page or a YAML goes stale', () => {
  const { page, yamls, readme, guide } = real();
  const has = (problems, ...parts) => assert.ok(problems.some((p) => parts.every((x) => p.includes(x))), `expected a problem naming ${parts.join(', ')}; got ${JSON.stringify(problems)}`);

  const noSelftest = page.replace(/^## `hornbook-selftest`[\s\S]*?(?=^## )/m, '');
  assert.notEqual(noSelftest, page);
  has(workflowDocProblems(noSelftest, yamls, readme, guide), 'hornbook-selftest', 'no section');

  const renamed = { ...yamls, 'hornbook-task': yamls['hornbook-task'].replace('- id: save-review', '- id: store-review') };
  const p = workflowDocProblems(page, renamed, readme, guide);
  has(p, 'hornbook-task', 'save-review', 'not in hornbook-task.yaml');
  has(p, 'hornbook-task', 'store-review', 'missing from the table');

  const wrongKind = page.replace(/^\| `verdict-gate` \| gate \|/m, '| `verdict-gate` | script |');
  assert.notEqual(wrongKind, page);
  has(workflowDocProblems(wrongKind, yamls, readme, guide), 'hornbook-selftest', 'verdict-gate', 'script in the table but gate');

  const noDiagram = page.replace(/(^## `hornbook-groom`[\s\S]*?)```mermaid/m, '$1```text');
  has(workflowDocProblems(noDiagram, yamls, readme, guide), 'hornbook-groom', 'mermaid');

  const noTable = page.replace(/(^## `hornbook-adjudicate`[\s\S]*?)^\| Node \|/m, '$1| Step |');
  has(workflowDocProblems(noTable, yamls, readme, guide), 'hornbook-adjudicate', 'no node table');

  has(workflowDocProblems(page, yamls, readme.replaceAll('docs/workflows.md', 'docs/x.md'), guide), 'README.md');
  has(workflowDocProblems(page, yamls, readme, guide.replaceAll('workflows.md', 'x.md')), 'docs/guide.md');
});
