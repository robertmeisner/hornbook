// The hb-coordinator skill: shipped beside hb-delivery on both surfaces, named by the policy and hb-delivery, and never
// given to a workflow node.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { readJson, walk, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const SOURCE = 'components/delivery/skills/hb-coordinator/SKILL.md';
const profile = readJson(path.join(REPO, 'profiles/default/harness.json'));

test('a release ships hb-coordinator byte-identical on the Claude and Codex surfaces', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-coordinator-'));
  const component = (name) => path.join(REPO, 'components', name);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: component('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: component('policy') } },
      // The skills the default profile installs for Codex, so the test fails when the profile stops naming the skill.
      delivery: { kind: 'plugin', source: { type: 'local', path: component('delivery') }, codexSkills: profile.components.delivery.codexSkills },
    },
  });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  for (const surface of ['claude/hb-delivery/skills/hb-coordinator', 'skills/hb-coordinator']) {
    assert.equal(fs.readFileSync(path.join(built.dir, surface, 'SKILL.md'), 'utf8'), read(SOURCE), surface);
  }
  assert.deepEqual(readJson(path.join(built.dir, 'release.json')).skills['hb-coordinator'], { surfaces: ['codex'], component: 'delivery', reuse: false });
});

test('no workflow step gets the skill', () => {
  assert.ok(profile.components.delivery.codexSkills.includes('hb-coordinator'));
  assert.equal(profile.archon.workflowSkills.includes('hb-coordinator'), false);
  const workflows = path.join(REPO, 'components/workflows');
  for (const f of walk(workflows)) assert.equal(fs.readFileSync(path.join(workflows, f), 'utf8').includes('hb-coordinator'), false, f);
});

test('the skill names each duty with its reason and the tools for it', () => {
  const skill = read(SOURCE);
  assert.match(skill, /^---\nname: hb-coordinator\ndescription: [^\n:]*\n---\n/, 'front matter with a one-line description that holds no colon');
  assert.match(skill, /A workflow node never loads it\./);
  const duties = skill.split('\n').filter((l) => l.startsWith('- **'));
  assert.equal(duties.length, 9);
  for (const d of duties) assert.match(d, / Reason: \S/, d.slice(0, 60));
  for (const phrase of [
    'the one goal at the head of `docs/goals.md` and measure your own work against it', 'how what the project builds is structured', 'how it looks and how a person uses it', 'product owner still decides what the product does',
    'hb task goal-fit <id> yes|partly|no', '`docs/goals.md`',
    'triage the open tasks against the goals', 'in groups and not one by one', 'only where you hold the PO role or a recorded PO delegation',
    'where `hb task close` exists', '`CLOSED`', 'hb task ready <id> --channel "<words>" --decline', '`hb task reject` is something else',
    'Build a READY task before you groom another', 'when no task is READY, grooming is the way forward',
    'Where `hb pump` exists', 'otherwise start the next build or groom yourself as soon as a place frees',
    'Where `hb lane` exists', 'otherwise integrate one task at a time',
    'find the structural cause', 'as a report, not as the decision',
  ]) assert.ok(skill.includes(phrase), phrase);
  // Commands that other changes add are named only as "where ... exists", so the skill is true with or without them.
  const later = [...skill.matchAll(/`hb (?:pump|lane|task close)\b[^`]*`/g)];
  assert.equal(later.length, 3);
  for (const m of later) assert.equal(skill.slice(m.index - 6, m.index).toLowerCase(), 'where ', m[0]);
});

test('the policy, hb-delivery and the agent guide point at the skill once and do not copy it', () => {
  const line = "- Coordinator: a coordinating session also loads the `hb-coordinator` skill, which holds the coordinator's duties, and follows it; a workflow node does not load it.";
  assert.equal(read('components/policy/policy.md').split('\n').filter((l) => l === line).length, 1);
  const delivery = read('components/delivery/skills/hb-delivery/SKILL.md');
  assert.equal(delivery.split('hb-coordinator').length - 1, 1);
  const start = delivery.split('## Start of a session')[1].split('\n## ')[0];
  assert.match(start, /A coordinating session also loads the `hb-coordinator` skill/);
  assert.match(read('docs/agent-guide.md'), /`hb-coordinator` for the coordinator's duties/);
  for (const f of ['docs/guide.md', 'README.md']) assert.match(read(f), /`hb-coordinator` skill/, f);
  // The pointer lines and the two paragraphs about the skill name no command; other text of these files may.
  const about = [start.split('\n').find((l) => l.includes('hb-coordinator')), read('docs/agent-guide.md').split('\n').find((l) => l.includes('hb-coordinator')),
    read('docs/guide.md').split("### The coordinator's duties")[1].split('\n### ')[0], read('README.md').split('\n').find((l) => l.includes('`hb-coordinator` skill'))];
  for (const text of [line, ...about]) assert.doesNotMatch(text, /`hb /, text.slice(0, 60));
});
