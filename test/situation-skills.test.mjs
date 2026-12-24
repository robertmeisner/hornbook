// The skills by situation and by role: hb-batch, and one required skill per role (hb-po, hb-owner, hb-coordinator,
// hb-implementer, and hb-review for a reviewer), shipped beside hb-delivery on both surfaces and routed to by the guide.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { readJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const skill = (name) => read(`components/delivery/skills/${name}/SKILL.md`);
const codexSkills = () => readJson(path.join(REPO, 'profiles/default/hornbook.json')).components.delivery.codexSkills;
const ROLES = { 'hb-po': 'product owner', 'hb-owner': 'owner', 'hb-coordinator': 'coordinator', 'hb-implementer': 'implementer', 'hb-review': 'reviewer' };

for (const [name, role] of Object.entries(ROLES)) {
  test(`${name} is required for the ${role}: its description opens with the sentence, and it ships to Codex`, () => {
    const text = skill(name);
    const description = text.match(/^---\nname: ([^\n]+)\ndescription: "([^"\n]*)"\n---\n/);
    assert.ok(description, `${name} front matter`);
    assert.equal(description[1], name);
    assert.ok(description[2].startsWith(`Required: load this skill whenever you act as ${role} in a project that uses the Hornbook harness (hb), and read it again after every hb update. `), description[2].slice(0, 120));
    assert.ok(codexSkills().includes(name), name);
  });
}

for (const name of ['hb-po', 'hb-owner', 'hb-implementer']) {
  test(`${name} is short, names its commands one per line, what it never does and where the detail lives`, () => {
    const text = skill(name);
    assert.ok(Buffer.byteLength(text) <= 4400, `${name} is ${Buffer.byteLength(text)} bytes`);
    for (const part of ['## What you never do', '## Where the detail lives', 'hb-delivery']) assert.ok(text.includes(part), `${name}: ${part}`);
    assert.ok((text.match(/^- .*`hb (task|run|deliver)\b/gm) ?? []).length >= 3, name);
  });
}

test('hb-po puts decline and close side by side, with the close command and its status', () => {
  const text = skill('hb-po');
  for (const s of ['hb task close <id>... --kind declined|duplicate|obsolete|not-a-fit --reason "<one sentence>" [--of <id>]', 'CLOSED', 'hb task reopen', '--decline', 'Decline and close are different']) assert.ok(text.includes(s), s);
  const backlog = read('components/delivery/skills/hb-delivery/backlog.md').split('## Grooming and decline')[1];
  for (const s of ['--decline', 'hb task close', '`CLOSED`', 'hb task reopen']) assert.ok(backlog.includes(s), s);
});

for (const name of ['hb-review', 'hb-batch']) {
  test(`${name} has a load-when description, fits one reading, ships to Codex and is routed to by the guide`, () => {
    const text = skill(name);
    // hb-review's description is quoted and opens with the required sentence; both say when to load them.
    assert.match(text, new RegExp(`^---\\nname: ${name}\\ndescription: "?[^\\n]*\\bLoad it when [^\\n]*\\n---\\n`));
    assert.ok(Buffer.byteLength(text) <= 6500, `${name} is ${Buffer.byteLength(text)} bytes`);
    for (const part of ['## Worked example', '## Refusals']) assert.ok(text.includes(part), `${name}: ${part}`);
    assert.ok(codexSkills().includes(name), name);
    assert.match(read('docs/agent-guide.md'), new RegExp(`\`${name}\` (for|when)`));
  });
}

test('hb-review asks for defects only, with a checklist per kind of change, and asks where an agent meets each new rule', () => {
  const text = skill('hb-review');
  assert.match(text, /\*\*Defects only\.\*\*/);
  const kinds = ['Every change', 'Code that pushes, writes or records evidence', 'Gates and stop conditions', 'Rules that drop, expire or settle something', 'Limits and guards', 'Anything published', 'A file people look at', 'Tests'];
  for (const kind of kinds) assert.ok(text.includes(`- **${kind}`), kind);
  for (const q of ['Where does an agent meet each new rule or command of this change? A rule reachable only by reading a guide is a finding.', 'before it writes', 'after a crash between two of its steps',
    'between the check and its use', 'by accident', 'cannot be read', 'disappear by silence', 'refused that must proceed', 'proceeds that must be refused', 'private text can reach',
    'fail if the rule it covers were removed']) assert.ok(text.includes(q), q);
  assert.equal((text.match(/^ {2}- \[ \] /gm) ?? []).length, 12);
});

test('a fault older than the change has a place that blocks nothing', () => {
  const own = skill('hb-review').split('\n').find((l) => l.startsWith("- **The task's own change only.**"));
  assert.match(own, /never blocks[^.]*not searched for faults/);
  assert.match(own, /`should` finding whose text begins `older than this change:`/);
  const step = read('components/delivery/skills/hb-delivery/coordinator-playbook.md').split('\n').find((l) => l.includes('**Independent review of the whole batch.**'));
  for (const s of ['`older than this change:`', '`hb task findings <id> --subject code`', 'as a task of its own, after looking for an open one']) assert.ok(step.includes(s), s);
});

// Every name an agent could read as a skill to load: "the X skill", "X skill", a backticked hb-* name, and a skill a
// sentence calls shared ("The shared managed-delivery skill ..."), in prose or code spans.
// A shipped skill names other hb-* things only as skills, so there every backticked hb-* name counts; the long guide
// also names step ids and plugins in backticks, so there only the prose forms count.
const skillNames = (text, { spans = true } = {}) => new Set([
  ...[...text.matchAll(/`?\b([a-z][a-z0-9]*(?:-[a-z0-9]+)+)\b`?\s+skill\b/gi)].map((m) => m[1].toLowerCase()),
  ...[...text.matchAll(/\bskills?\s+(?:named\s+|called\s+)?`([a-z][a-z0-9]*(?:-[a-z0-9]+)+)`/gi)].map((m) => m[1].toLowerCase()),
  ...(spans ? [...text.matchAll(/`(hb-[a-z]+(?:-[a-z]+)*)`/g)].map((m) => m[1]) : []),
]);

test('the unshipped-skill check catches the sentence that was shipped once', () => {
  assert.ok(skillNames('The shared managed-delivery skill applies to every task.').has('managed-delivery'));
  assert.ok(skillNames('load the `hb-planner` first').has('hb-planner'));
});

test('no shipped skill, the policy or the guides name a skill the release does not ship, or a task id of the harness backlog', () => {
  // The authoring component ships hb-archon when a project enables it; its text is scanned like the delivery skills'.
  const shipped = new Set([...fs.readdirSync(path.join(REPO, 'components/delivery/skills')), ...fs.readdirSync(path.join(REPO, 'components/authoring')), 'hb-guide', 'hb-core', 'hb-delivery']);
  // Skills of other shipped components (Ponytail, egm, ds, read-guard) and the plugins hb installs are shipped too.
  const profile = JSON.stringify(readJson(path.join(REPO, 'profiles/default/hornbook.json')));
  // hb-rtk is a command hb puts on a step's PATH (DH-778), which the policy's RTK bullet names in backticks, not a skill.
  const known = (name) => name === 'hb-rtk' || shipped.has(name) || profile.includes(name) || /^(hb-(egm|ponytail|read-guard)|ds-[a-z-]+|egm-[a-z-]+|ponytail(-[a-z]+)?)$/.test(name);
  const texts = [
    ...['components/delivery/skills', 'components/authoring'].flatMap((root) => fs.readdirSync(path.join(REPO, root)).flatMap((d) => fs.readdirSync(path.join(REPO, root, d)).filter((f) => f.endsWith('.md')).map((f) => `${root}/${d}/${f}`))),
    'components/policy/policy.md', 'docs/agent-guide.md', 'docs/guide.md',
  ];
  for (const f of texts) {
    const text = f === 'docs/guide.md' ? guideText() : read(f);
    assert.doesNotMatch(text, /managed-delivery/, f);
    for (const name of skillNames(text, { spans: f !== 'docs/guide.md' })) if (!known(name)) assert.fail(`${f} names the skill ${name}, which no release ships`);
  }
  for (const d of ['hb-delivery', 'hb-po', 'hb-owner', 'hb-implementer', 'hb-coordinator', 'hb-review', 'hb-batch']) {
    assert.doesNotMatch(skill(d), /\bDH-\d+\b/, d);
  }
});

test('delivery directly routes roles and recovery without recursive bounded startup', () => {
  const text = skill('hb-delivery');
  assert.ok(text.includes('Read every matching reference **before**'));
  assert.ok(text.includes('A workflow node, bounded subagent or reviewer'));
  assert.ok(text.includes('nested delivery process or review panel'));
  assert.ok(text.includes('outside-workflow native independent reviewer'));
  assert.ok(text.includes('explicitly assigned Grill/review receipt'));
  assert.ok(text.includes('A workflow node only reads the backlog and never writes it'));
  for (const anchor of ['authority-and-identity', 'coordinator-session', 'refine-and-ready', 'foreground-delivery',
    'claims-and-stale-branches', 'run-control-and-stopped-run-recovery', 'recovery-refusal-checklist',
    'acceptance-and-state-recovery', 'safety-and-process-custody']) assert.ok(text.includes('(coordinator-playbook.md#' + anchor + ')'), anchor);
});
