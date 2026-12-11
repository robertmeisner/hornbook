// DH-1436: hb serves projects that are not code. The built hornbook-task prompts say the lean-code, engineering and testing
// rules govern code and tests, give text or data work plain rules of its own, and condition the reproduction rule on code.
// One offline build of the shipped workflows; the prompts read are the text the agents get.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, skillBody } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const SKILLS = ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'];

// A project whose components are the repository's own; ponytail ships from its pinned copy, so no network is needed.
function project() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'kind-'));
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
      workflows: { kind: 'workflows', source: local('workflows'), include: ['.shared', 'hornbook-task'] },
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: codex/gpt-6.1-terra\n');
  return dir;
}

const built = await buildRelease(project(), { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'kind-out-')) });
const yaml = fs.readFileSync(path.join(built.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
const { lines, nodes: parsed } = parseNodes(yaml);
// Each node's own text, whitespace collapsed: from its id line to the next node's.
const nodes = Object.fromEntries(parsed.map((n, i) => [n.id, lines.slice(n.line, parsed[i + 1]?.line ?? lines.length).join('\n').replace(/\s+/g, ' ')]));
// The first line of each skill body as the release holds it: where that skill's inlined rules begin in a prompt.
const starts = SKILLS.map((n) => skillBody(fs.readFileSync(path.join(built.dir, 'skills', n, 'SKILL.md'), 'utf8')).split('\n')[0].trim());
const PROMPTS = ['implement', 'implement-continue', 'review-r1', 'review-r2', 'review-r3', 'fix-r1', 'fix-r2', 'fix-r3'];
const PARAGRAPH = 'Kind of work: the lean-code, engineering and testing rules below govern changes to code and tests.';

test('AC 1: every implement, implement-continue, review and fix prompt holds the Kind-of-work paragraph before its first skill rules, naming the no-code rules', () => {
  for (const id of PROMPTS) {
    const text = nodes[id];
    assert.ok(text, `${id} is a built node`);
    const at = text.indexOf(PARAGRAPH);
    assert.ok(at >= 0, `${id} holds the Kind-of-work paragraph`);
    const first = Math.min(...starts.map((s) => text.indexOf(s)).filter((i) => i >= 0));
    assert.ok(Number.isFinite(first), `${id} holds skill rules`);
    assert.ok(at < first, `${id}: the paragraph comes before the first skill rules`);
    const paragraph = text.slice(at, first);
    assert.match(paragraph, /A change to text or data[^.]*follows these plain rules instead: make the smallest complete change to the text or data, keep each unit in its own file, and give an observable result for each criterion/, id);
  }
});

test('AC 2: the reproduction sentence and the reproduction.json bullets apply to a defect in code in a project with automated checks; a no-code task skips them', () => {
  assert.ok(/For a defect in code, in a project with automated checks, write its reproduction test before changing the code\./.test(nodes.implement), 'implement conditions the reproduction sentence');
  for (const id of PROMPTS) assert.ok(/Kind of work:[^]*Such a change needs no test, no code and no reproduction record\./.test(nodes[id]), `${id}: the paragraph lets a no-code task skip reproduction`);
  for (const id of ['review-r1', 'review-r2', 'review-r3']) {
    assert.ok(/reproduction\.json every round\. For a defect fix in code, in a project with automated checks, the following failures qualify as blockers\./.test(nodes[id]), `${id} conditions the reproduction.json bullets`);
    assert.ok(/A project that declares `checks: none`, or a task that changes no code, needs no reproduction record: skip these checks\./.test(nodes[id]), `${id} lets a no-code task skip the bullets`);
  }
});

test('AC 3: the policy Lean code line and the first line of hb-engineering, hb-testing and the hb-review Tests section say they apply to code and tests', () => {
  const lean = read('components/policy/policy.md').split('\n').find((l) => l.startsWith('- Lean code'));
  assert.match(lean, /apply to code and tests/);
  // The first nonblank line after the skill's first heading.
  const firstUnderHeading = (file) => {
    const all = read(file).split('\n');
    return all.slice(all.findIndex((l) => l.startsWith('# ')) + 1).find((l) => l.trim());
  };
  for (const skill of ['hb-engineering', 'hb-testing']) assert.match(firstUnderHeading(`components/delivery/skills/${skill}/SKILL.md`), /apply to code and tests/, skill);
  const review = read('components/delivery/skills/hb-review/SKILL.md').split('\n');
  const tests = review.findIndex((l) => /^- \*\*Tests\*\*/.test(l));
  assert.ok(tests >= 0, 'hb-review has a Tests section');
  assert.match(review[tests], /apply to code and tests/);
});

// DH-141: a change that makes something people look at is judged by opening it, not only by its diff.
test('DH-141 AC 1: hb-review has a kind of change for made results that says to open the file and how to open a picture, a PDF page, a video and a page', () => {
  const skill = read('components/delivery/skills/hb-review/SKILL.md');
  const section = skill.slice(skill.indexOf('## The questions, by kind of change'));
  const kinds = section.slice(0, section.indexOf('\n## ', 1)).split(/\n(?=- \*\*)/);
  const made = kinds.find((k) => /^- \*\*[^*]*people look at/.test(k));
  assert.ok(made, 'a kind of change for a file people look at');
  const text = made.replace(/\s+/g, ' ');
  assert.match(text, /open the file itself and judge it against the task's criteria/i);
  assert.match(text, /in Claude Code, Read shows a picture or a PDF page/, 'a picture and a PDF page, naming the host');
  assert.match(text, /video[^.]*hb-frames/i, 'a video through hb-frames still frames');
  assert.match(text, /page[^.]*browser at the widths and themes the task names/i, 'a page in a browser');
});
