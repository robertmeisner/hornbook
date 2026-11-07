import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exists, treeHash } from './util.mjs';

// The agent guide ships as one built-in skill in every release. Its files sit under this folder, which the
// release content hash leaves out, so a rebuilt guide does not change what a release is. That also means the
// content hash does not authenticate the guide: `hb guide` prints the copy in the release folder unchecked.
export const GUIDE_DIR = 'skills/hb-guide/';

const builderRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = { agent: 'docs/agent-guide.md', guide: 'docs/guide.md' };

// Whether two release folders hold the same guide documents. A stored release is never rewritten, because runs verify against it.
export function sameGuide(a, b) {
  const [x, y] = [path.join(a, GUIDE_DIR), path.join(b, GUIDE_DIR)];
  return exists(x) && exists(y) && treeHash(x) === treeHash(y);
}

// The two builder documents the skill is generated from. Throws naming the file that is missing.
export function readGuideSources(root = builderRoot) {
  const out = {};
  for (const [key, rel] of Object.entries(SOURCES)) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) throw new Error(`missing guide source ${rel}; the builder cannot build the hb-guide skill without it`);
    out[key] = fs.readFileSync(file, 'utf8');
  }
  return out;
}

// The text between `const USAGE = \`` and the closing backtick in bin/hb.mjs, so the map lists the commands exactly as hb prints them.
export function usageBlock(binSource) {
  const m = binSource.match(/const USAGE = `([\s\S]*?)`;/);
  if (!m) throw new Error('bin/hb.mjs has no USAGE text to list the commands from');
  return m[1];
}

// The task roles and what each one does; the task file names each by a person or agent, for example human:pat.
const ROLES = [
  ['po', 'the product owner. Decides what the task is, approves it as READY with `hb task ready`, and changes its scope only with `hb task scope-change`.'],
  ['owner', 'accepts or rejects the finished result with `hb task accept` or `hb task reject`. Often the same person as the PO.'],
  ['coordinator', 'moves the task along: adjudicates review findings, integrates the task branch, verifies the integrated result and records delegations.'],
  ['implementer', 'builds the task: claims it with `hb task claim` or `hb task next`, works on its branch and releases it with `hb task release` when it cannot finish.'],
];

const code = (s) => `\`${s}\``;

// A multi-line value in a fence inside its row: indented to the item's text so the list item holds it, and longer
// than any backtick run in it, so the value reads back exactly once the item's indent is removed.
const fenced = (text) => {
  const ticks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return [`${ticks}text`, ...text.split('\n'), ticks].map((l) => (l ? `  ${l}` : '')).join('\n');
};

// The generated part of the skill: built only from the facts passed in, so a changed release changes the map.
function renderMap(facts) {
  const { id, lockFingerprint, builder, components, gates, descriptions, checks, usage } = facts;
  const out = [
    `- Release: ${code(id)}.`,
    `- Lock fingerprint: ${code(lockFingerprint)}.`,
    `- Builder version: ${code(builder.version)}. ${code('release.json')} field ${code('builder')} holds the builder's fingerprint and revision.`,
    '',
    '### Components',
    '',
  ];
  const cids = Object.keys(components);
  if (!cids.length) out.push('None.');
  for (const cid of cids) {
    const c = components[cid];
    out.push(`- ${code(cid)}: ${c.kind}, version ${c.version}, ${c.enabled ? 'enabled' : 'disabled'}.`);
  }
  out.push('', '### Workflows', '');
  const names = Object.keys(gates);
  if (!names.length) out.push('No workflows are installed in this release.');
  for (const name of names) {
    const d = descriptions[name] ?? { kind: 'none' };
    const tail = `Gates: ${gates[name].map(code).join(', ')}. Run: ${code(`hb run ${name}`)}.`;
    if (d.kind === 'text' && !d.text.includes('\n')) out.push(`- ${code(name)}: ${d.text} ${tail}`);
    else if (d.kind === 'text') {
      // A bullet would indent every line of the value, so a multi-line value sits unindented in a fence below it.
      out.push(`- ${code(name)}: The description is in the block below. ${tail}`, '', fenced(d.text), '');
    } else {
      const why = d.kind === 'none' ? 'No description is declared in its workflow file.'
        : `Its \`description:\` is not readable text (${d.reason}); read it in the workflow file.`;
      out.push(`- ${code(name)}: ${why} ${tail}`);
    }
  }
  out.push('', '### Project checks', '');
  const checkNames = Object.keys(checks);
  if (!checkNames.length) out.push(`None. Set ${code('checks')} in ${code('harness.json')}, or the gates that run them will not pass.`);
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
    'Every top-level `hb` command, as this release prints its usage:',
    '',
    '```text',
    usage,
    '```',
  );
  return out.join('\n');
}

// Replaces {{map}} once; any other token is an error, so a typo in the source cannot ship as text.
export function renderGuide(facts, sources = {}) {
  const have = (k) => typeof sources[k] === 'string';
  const { agent, guide } = have('agent') && have('guide') ? sources : { ...readGuideSources(), ...sources };
  if (!agent.includes('{{map}}')) throw new Error(`${SOURCES.agent} must hold {{map}}`);
  const skill = agent.replace(/\{\{([^}]*)\}\}/g, (all, key) => {
    if (key !== 'map') throw new Error(`${SOURCES.agent}: unknown token ${all}`);
    return renderMap(facts);
  });
  return { skill, guide };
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
  if (!fs.existsSync(file)) throw new Error(`release ${path.basename(releaseDir)} has no hb-guide skill; build and activate a new release with this builder (hb upgrade --bump patch)`);
  return guideBody(fs.readFileSync(file, 'utf8'));
}
