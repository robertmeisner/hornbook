import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = (kind, dir, include) => ({ kind, source: { type: 'local', path: path.join(root, dir) }, include });

async function render(flow, lean = false) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'lean-code-'));
  const build = flow === 'hornbook-task';
  const skills = build ? ['hb-engineering', 'hb-testing', 'hb-project-shape'] : ['hb-project-shape', 'hb-testing'];
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'opus', effort: 'high', workflowSkills: build ? [...skills, 'ponytail'] : skills },
    leanPrompts: lean ? ['hornbook-task.review'] : [],
    components: {
      policy: local('policy', 'components/policy'),
      backlog: local('backlog', 'components/backlog'),
      deliverySkills: local('skills', 'components/delivery/skills', skills),
      ...(build && { rules: local('skills', '.claude/skills/hb-ponytail/skills', ['ponytail']) }),
      workflows: local('workflows', 'components/workflows', ['.shared', flow]),
    },
  });
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: claude/opus high\n');
  const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const { lines, nodes } = parseNodes(fs.readFileSync(path.join(release.dir, 'archon/hornbook', flow, flow + '.yaml'), 'utf8'));
  return Object.fromEntries(nodes.map((n, i) => [n.id, lines.slice(n.line, nodes[i + 1]?.line).join('\n')]));
}

const full = await render('hornbook-task');
const lean = await render('hornbook-task', true);
const recheck = (await render('hornbook-recheck')).review;

test('compatibility with skill-only builds and rechecks without Ponytail', () => {
  assert.match(full.implement, /You are a lazy senior developer/);
  assert.doesNotMatch(recheck, /You are a lazy senior developer|skill:ponytail|\$ponytail/);
  assert.match(lean['review-r1'], /Tool-call budget: 40/);
  assert.doesNotMatch(full['review-r1'], /Tool-call budget: 40/);
});

test('builders keep one design example with task evidence through continuation and repairs', () => {
  for (const id of ['implement', 'implement-continue', 'fix-r1', 'fix-r2', 'fix-r3']) {
    assert.ok(/task-record\.md.*code and tests only.*small fixes.*one current.*simpler option taken or rejected and why/i.test(full[id]), id + ' lacks a current code example');
  }
});

for (const [mode, nodes] of Object.entries({ full, lean })) {
  test(mode + ' reviews compare the permitted diff with the build record each round', () => {
    for (const id of ['review-r1', 'review-r2', 'review-r3']) {
      assert.ok(/code and tests only.*diff.*task-record\.md.*needless code, duplicate helpers or avoidable dependencies/i.test(nodes[id]), id + ' lacks the comparison');
      assert.ok(/round.*specific.*advice.*none.*missing example/i.test(nodes[id]), id + ' lacks advice limits');
    }
  });
}

test('standalone simplifications respect code scope, covered severity and merge limits', () => {
  assert.ok(/"subject": "code".*code and tests only.*diff.*captured.*needless code, duplicate helpers or avoidable dependencies/.test(recheck), 'missing code-only comparison');
  assert.match(recheck, /at most "should".*mergeScope.*resolution defects/);
  assert.match(recheck, /"covered" severity rule still decides/);
  assert.match(recheck, /When "mergeScope" is set, answer "wholeChangeRead": false/);
});
