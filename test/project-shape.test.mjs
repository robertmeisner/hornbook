// DH-1435: the shipped hb-project-shape skill says how to shape a project so parallel agents work well, and the groom's drafter
// and grill reviewers, the build's implement, review and fix steps and the recheck step get its body in their prompts.
// DH-2365: the groom's drafter and grill reviewers and the recheck step get the hb-testing body too.
// One offline build of the groom, task and recheck workflows, shared by the cases; the prompts read are the text the agents get.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, skillBody } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8').replace(/\r\n/g, '\n');
const SKILL = 'components/delivery/skills/hb-project-shape/SKILL.md';
const SKILLS = ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'];
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'project-shape-'));
after(() => removeFolder(tmp));

test('AC 1: the skill file has its name, at most 40 lines, a phrase of each rule, two automated-check rules and no task id', () => {
  const text = read(SKILL);
  assert.match(text, /^---\nname: hb-project-shape\n/);
  assert.ok(text.trimEnd().split('\n').length <= 40, 'at most 40 lines');
  const phrases = ['unit of work', 'central file', 'keyed', '1,500', 'own page', 'wall clock', 'runs alone', 'should finding'];
  assert.deepEqual(phrases.filter((p) => !text.includes(p)), [], 'every rule phrase is there');
  assert.equal(text.split('\n').filter((l) => l.startsWith('- ') && l.includes('Where a project has automated checks')).length, 2);
  assert.ok(!text.includes('DH-'), 'names no task id');
});

test('AC 2: the default profile lists the skill as a workflow skill and ships it with the delivery component', () => {
  const profile = JSON.parse(read('profiles/default/hornbook.json'));
  assert.ok(profile.archon.workflowSkills.includes('hb-project-shape'), 'archon.workflowSkills');
  assert.ok(profile.components.delivery.codexSkills.includes('hb-project-shape'), 'delivery codexSkills');
});

// A project whose components are the repository's own; ponytail ships from its pinned copy, so no network is needed.
function project() {
  const dir = path.join(tmp, 'project');
  const ponytail = path.join(dir, 'skill-plugin');
  writeJson(path.join(ponytail, '.claude-plugin/plugin.json'), { name: 'ponytail', version: '0.0.1' });
  writeFile(path.join(ponytail, 'skills/ponytail/SKILL.md'), read('.claude/skills/hb-ponytail/skills/ponytail/SKILL.md'));
  const local = (c) => ({ type: 'local', path: path.join(REPO, 'components', c) });
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex', 'pi'],
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: SKILLS },
    components: {
      core: { kind: 'plugin', source: local('core') },
      policy: { kind: 'policy', source: local('policy') },
      backlog: { kind: 'backlog', source: local('backlog') },
      delivery: { kind: 'plugin', source: local('delivery'), codexSkills: ['hb-testing', 'hb-engineering', 'hb-project-shape'] },
      ponytail: { kind: 'plugin', source: { type: 'local', path: ponytail }, codexSkills: ['ponytail'] },
      workflows: { kind: 'workflows', source: local('workflows'), include: ['.shared', 'hornbook-groom', 'hornbook-task', 'hornbook-recheck'] },
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: codex/gpt-6.1-terra\n');
  return dir;
}

// The one build, made on first use; each node's own text, whitespace collapsed: from its id line to the next node's.
let builtOnce;
const built = () => (builtOnce ??= buildRelease(project(), { outDir: path.join(tmp, 'out') }));
async function nodesOf(workflow) {
  const { lines, nodes } = parseNodes(fs.readFileSync(path.join((await built()).dir, 'archon/hornbook', workflow, `${workflow}.yaml`), 'utf8'));
  return Object.fromEntries(nodes.map((n, i) => [n.id, lines.slice(n.line, nodes[i + 1]?.line ?? lines.length).join('\n').replace(/\s+/g, ' ')]));
}

test('AC 3: each of the eight steps holds the whole skill body in its built prompt', async () => {
  const body = skillBody(read(SKILL)).replace(/\s+/g, ' ');
  const groom = await nodesOf('hornbook-groom');
  const task = await nodesOf('hornbook-task');
  const recheck = await nodesOf('hornbook-recheck');
  const steps = {
    'groom draft': groom['draft-r1'], 'grill-structure': groom['grill-structure-r1'], 'grill-risk': groom['grill-risk-r1'],
    implement: task.implement, 'implement-continue': task['implement-continue'], review: task['review-r1'], fix: task['fix-r1'],
    recheck: recheck.review,
  };
  for (const [step, text] of Object.entries(steps)) {
    assert.ok(text, `${step} is a built step`);
    assert.ok(text.includes(body), `${step} holds the whole skill body`);
  }
});

test('DH-2365 AC 1: the groom draft, both grills and the recheck hold the whole hb-testing body in their built prompts', async () => {
  const body = skillBody(read('components/delivery/skills/hb-testing/SKILL.md')).replace(/\s+/g, ' ');
  const groom = await nodesOf('hornbook-groom');
  const recheck = await nodesOf('hornbook-recheck');
  const steps = { 'groom draft': groom['draft-r1'], 'grill-structure': groom['grill-structure-r1'], 'grill-risk': groom['grill-risk-r1'], recheck: recheck.review };
  for (const [step, text] of Object.entries(steps)) {
    assert.ok(text, `${step} is a built step`);
    assert.ok(text.includes(body), `${step} holds the whole hb-testing body`);
  }
});

test('AC 4: the coordinator and PO skills name the skill, and the central-file guidance speaks of a unit of work', () => {
  for (const role of ['hb-coordinator', 'hb-po']) {
    const text = read(`components/delivery/skills/${role}/SKILL.md`);
    assert.ok(text.includes('hb-project-shape'), `${role} names hb-project-shape`);
    assert.ok(text.includes('unit of work'), `${role} says unit of work`);
  }
  const groom = read('components/workflows/hornbook-groom/hornbook-groom.yaml');
  assert.ok(groom.split('\n').some((l) => l.includes("in that feature's own file") && l.includes('unit of work')), 'the groom draft sentence');
  const split = read('components/delivery/skills/hb-delivery/coordinator-playbook.md').split('\n').find((l) => l.startsWith('   - Split a file that keeps conflicting:'));
  assert.ok(split?.includes('unit of work'), 'the playbook bullet');
  const files = read('docs/guide/parallel.md').split('\n').find((l) => l.startsWith('- **Files that keep conflicting:**'));
  assert.ok(files?.includes('unit of work'), 'the parallel guide bullet');
});
