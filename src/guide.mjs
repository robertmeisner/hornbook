import fs from 'node:fs';
import path from 'node:path';
import { exists, treeHash } from './util.mjs';
import { nearest } from '../components/backlog/lib/nearest.mjs';
import { builderRoot } from './identity.mjs';
import { guideSection, linksAsCommands } from './guide-index.mjs';

// The agent guide ships as one built-in skill in every release: SKILL.md and the user guide's index, guide.md. The guide's topic
// pages stay with hb, and `hb guide <page>` prints them (DH-3173). The skill's files sit under this folder, which the
// release content hash leaves out, so a rebuilt guide does not change what a release is. That also means the
// content hash does not authenticate the guide: `hb guide` prints the copy in the release folder unchecked.
export const GUIDE_DIR = 'skills/hb-guide/';

const SOURCES = { agent: 'docs/agent-guide.md', guide: 'docs/guide.md' };
const TOPICS = 'docs/guide';

// Whether two release folders hold the same guide documents. A stored release is never rewritten, because runs verify against it.
export function sameGuide(a, b) {
  const [x, y] = [path.join(a, GUIDE_DIR), path.join(b, GUIDE_DIR)];
  return exists(x) && exists(y) && treeHash(x) === treeHash(y);
}

// The two builder documents the skill is generated from, and the topic files beside guide.md (`topics`: the `.md` files
// directly inside docs/guide/, name to text, sorted by name; empty when the folder is absent). Throws naming the file that is missing.
export function readGuideSources(root = builderRoot) {
  const out = {};
  for (const [key, rel] of Object.entries(SOURCES)) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) throw new Error(`missing guide source ${rel}; the builder cannot build the hb-guide skill without it`);
    out[key] = fs.readFileSync(file, 'utf8');
  }
  out.topics = readTopics(root);
  return out;
}

const pageFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name).sort() : []);

// The topic files of readGuideSources alone; prepareSource rebuilds the guide's Topics list from them (DH-1783).
export function readTopics(root = builderRoot) {
  const dir = path.join(root, TOPICS);
  return Object.fromEntries(pageFiles(dir).map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]));
}

// The text between `const USAGE = \`` and the closing backtick in bin/hb.mjs: the commands exactly as hb prints them.
// The guide no longer copies it; the test that checks every command the guide names exists reads it.
export function usageBlock(binSource) {
  const m = binSource.match(/const USAGE = `([\s\S]*?)`;/);
  if (!m) throw new Error('bin/hb.mjs has no USAGE text to list the commands from');
  return m[1];
}

// The task roles and what each one does; the task file names each by a person or agent, for example human:pat.
const ROLES = [
  ['po', 'approves with `hb task ready`, changes scope only with `hb task scope-change`.'],
  ['owner', 'decides with `hb task accept` or `hb task reject`.'],
  ['coordinator', 'integrates, verifies, records delegations.'],
  ['implementer', 'builds: `hb task claim` or `hb task next`, then `hb task release` when it cannot finish.'],
];

const code = (s) => `\`${s}\``;

// DH-2866: where a layer comes from, in words; a Git harness is its reference.
const ORIGIN = { project: 'this project', folder: 'a folder', shipped: 'shipped with hb' };
const layerName = (l) => (l.name ? code(l.name) : 'a harness without a name');
// The layer whose content a component has: the first one, the project first, that brings or replaces it. '' for the
// shipped one and for a release without layers.
function fromLayer(layers, id) {
  const l = layers?.find((x) => x.brings.includes(id) || x.replaces.includes(id));
  return !l || l.origin === 'shipped' ? '' : `, from ${l.origin === 'project' ? ORIGIN.project : layerName(l)}`;
}

// The generated part of the skill: built only from the facts passed in, so a changed release changes the map.
function renderMap(facts) {
  const { id, lockFingerprint, builder, components, gates, descriptions, checks, checksNone, layers } = facts;
  const out = [
    `- Release: ${code(id)}.`,
    `- Lock fingerprint: ${code(lockFingerprint)}.`,
    `- Builder version: ${code(builder.version)}. ${code('release.json')} field ${code('builder')} holds the builder's fingerprint and revision.`,
    '',
    '### Components',
    '',
  ];
  if (layers) {
    out.push(`The layers, each building on the next: ${layers.map((l) => `${layerName(l)}${l.version ? ` ${l.version}` : ''} (${ORIGIN[l.origin] ?? code(l.origin)})`).join(', ')}. A component that names no layer is shipped with hb.`, '');
  }
  const cids = Object.keys(components);
  if (!cids.length) out.push('None.');
  for (const cid of cids) {
    const c = components[cid];
    out.push(`- ${code(cid)}: ${c.kind}, version ${c.version}, ${c.enabled ? 'enabled' : 'disabled'}${fromLayer(layers, cid)}.`);
  }
  out.push('', '### Workflows', '');
  const names = Object.keys(gates);
  if (!names.length) out.push('No workflows are installed in this release.');
  // One bullet per workflow. A description is carried verbatim, so its own line breaks are not indented.
  for (const name of names) {
    const text = descriptions[name] ?? 'No description is declared in its workflow file.';
    out.push(`- ${code(name)}: ${text}`, `  Gates: ${gates[name].map(code).join(', ')}. Run: ${code(`hb run ${name}`)}.`);
  }
  out.push('', '### Project checks', '');
  const checkNames = Object.keys(checks);
  if (checksNone) out.push(`None. ${code(checksNone.file)} declares ${code(checksNone.line)}, so no internal check runs; the project's checks are judged outside the harness.`);
  else if (!checkNames.length) out.push(`None. Set ${code('checks')} in the project's manifest, or the gates that run them will not pass.`);
  for (const k of checkNames) out.push(`- ${code(k)}: ${code(checks[k])}`);
  out.push(
    '',
    '### Backlog and task roles',
    '',
    `- The task prefix lives in ${code('backlog/config.yml')} on the ${code('hb/backlog')} ledger. Read it with ${code('git show hb/backlog:config.yml')}; in a project with no ledger yet, run ${code('hb task init')}. The prefix is not copied here, because it can change without a new release.`,
    '- The four roles, each named by a person or agent such as `human:pat` or `claude:coordinator`:',
    ...ROLES.map(([role, what]) => `  - ${code(role)}: ${what}`),
    '',
    '### Commands',
    '',
    // The usage text is not copied: the guide would grow with every command, and `hb help` prints the release's own.
    '`hb help` lists every command. `hb help <command>` prints one command\'s usage and an example, `hb help task <command>` one backlog command\'s, and `hb task help` every backlog command.',
  );
  return out.join('\n');
}

// SKILL.md and guide.md as a release holds them. Replaces {{map}} once; any other token is an error, so a typo in the source cannot ship as text.
export function renderGuide(facts, sources = {}) {
  const have = (k) => typeof sources[k] === 'string';
  const { agent, guide, topics = {} } = have('agent') && have('guide') ? sources : { ...readGuideSources(), ...sources };
  if (!agent.includes('{{map}}')) throw new Error(`${SOURCES.agent} must hold {{map}}`);
  const skill = agent.replace(/\{\{([^}]*)\}\}/g, (all, key) => {
    if (key !== 'map') throw new Error(`${SOURCES.agent}: unknown token ${all}`);
    return renderMap(facts);
  });
  const installed = (text) => linksAsCommands(text, 'guide.md', Object.keys(topics));
  return { skill: installed(skill), guide: installed(guide) };
}

// The body of SKILL.md: everything after the front matter's closing ---.
export function guideBody(skill) {
  const m = skill.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  if (!m) throw new Error('the hb-guide skill has no front matter');
  return skill.slice(m[0].length);
}

// Prints from an installed release. Throws naming the step when the release has no guide.
export function readGuide(releaseDir) {
  const file = path.join(releaseDir, GUIDE_DIR, 'SKILL.md');
  try {
    const body = guideBody(fs.readFileSync(file, 'utf8'));
    if (!body.trim()) throw new Error('empty guide body');
    return body;
  } catch (error) {
    const why = error.code === 'ENOENT' ? 'has no hb-guide skill' : `has unreadable hb-guide (${error.code ?? error.message})`;
    throw new Error(`release ${path.basename(releaseDir)} ${why}; build and activate a new release with this builder (hb upgrade --bump patch)`);
  }
}

// The user guide's page that `name` names (`models`, `docs/guide/models.md`, `models#spend-limits`; `guide` is the index), from this
// hb's own documents whatever release the project has. A section the page lacks gives the whole page.
export function readGuidePage(name) {
  const [file, ...rest] = name.split('#');
  const page = file.split(/[\\/]/).at(-1).replace(/\.md$/, '');
  const docs = path.join(builderRoot, 'docs');
  // A copy of hb kept for runs may lack the guide (src/host.mjs): that is no wrong page name.
  if (!exists(path.join(docs, 'guide.md'))) {
    throw Object.assign(new Error(`this copy of hb (${builderRoot}) came without the user guide; a complete one prints the page: git clone https://github.com/robertmeisner/hornbook ../hornbook, then node ../hornbook/bin/hb.mjs guide ${name}`), { oneLine: true });
  }
  const topics = pageFiles(path.join(docs, 'guide'));
  const pages = new Map(['guide.md', ...topics.map((f) => `guide/${f}`)].map((rel) => [path.basename(rel, '.md'), rel]));
  if (!pages.has(page)) {
    const near = nearest(page, [...pages.keys()]);
    throw Object.assign(new Error(`the guide has no page '${page}'; ${near ? `run hb guide ${near}` : `its pages: ${[...pages.keys()].sort().join(', ')}`}`), { oneLine: true });
  }
  const text = fs.readFileSync(path.join(docs, pages.get(page)), 'utf8');
  return linksAsCommands(guideSection(text, rest.join('#')) ?? text, pages.get(page), topics);
}
