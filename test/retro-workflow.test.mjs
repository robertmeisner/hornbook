// DH-1458: the shipped builder builds hornbook-retro, whose model step only reads, and hb run takes it without --task.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { makeProject } from './backlog-helpers.mjs';
import { preflightReport } from '../src/archon.mjs';
import { buildRelease } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { install } from '../src/project.mjs';
import { writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const local = (c) => path.join(repoRoot, 'components', c);
const WORKFLOW = 'archon/hornbook/hornbook-retro/hornbook-retro.yaml';
// What a node must never say: a command that writes the backlog, the GitHub CLI, or a push.
const TASK_WRITES = ['new', 'save', 'claim', 'release', 'approve', 'accept', 'reject', 'grill', 'recheck', 'adjudicate', 'lesson', 'improvement',
  'optimise', 'split', 'scope-change', 'paths', 'pause', 'resume', 'fast-lane', 'reopen', 'close', 'interpret', 'delegate', 'init', 'refine'];
const FORBIDDEN = [new RegExp(`\\bhb task (?:${TASK_WRITES.join('|')})\\b`), /task\.mjs (?!path-ownership)\w/, /\bgh\b/, /\bgit push\b/];

let built;
async function release() {
  if (built) return built;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'retro-build-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'retro-fixture', version: '1.0.0', agents: ['claude'],
    archon: { provider: 'claude', model: 'opus', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'ds-ship', 'ds-before-ship', 'hb-project-shape'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') } },
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  built = (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
  return built;
}

test('the shipped builder builds hornbook-retro; its model step reads only, and no node writes the backlog, calls gh or pushes', async () => {
  const dir = await release();
  assert.ok(fs.existsSync(path.join(dir, WORKFLOW)), 'the built release has hornbook-retro');
  assert.ok(fs.existsSync(path.join(dir, 'archon/hornbook/.shared/retro-evidence.mjs')), 'the built release has its evidence script');
  const text = fs.readFileSync(path.join(dir, WORKFLOW), 'utf8');
  const { lines, nodes, owner } = parseNodes(text);
  assert.deepEqual(nodes.map((n) => n.id), ['provenance', 'evidence', 'report', 'save-report', 'final-gate']);
  const models = nodes.filter((n) => n.ai);
  assert.deepEqual(models.map((n) => n.id), ['report']);
  for (const n of models) {
    const value = (key) => lines[n.keys.find((k) => k.name === key)?.line]?.split(':').slice(1).join(':').trim();
    assert.equal(value('mutates_checkout'), 'false', `${n.id} must not change the checkout`);
    assert.equal(value('context'), 'fresh', `${n.id} starts with no earlier context`);
  }
  // The systemPrompt line is the shared harness policy, the same in every workflow, which tells a coordinator how to file
  // friction; every other line of a node is this workflow's own text.
  const policy = new Set(nodes.flatMap((n) => n.keys.filter((k) => k.name === 'systemPrompt').map((k) => k.line)));
  assert.equal(policy.size, 1);
  for (const n of nodes) {
    const own = lines.filter((_, i) => owner[i] === n && !policy.has(i)).join('\n');
    for (const re of FORBIDDEN) assert.doesNotMatch(own, re, `${n.id} says ${re}`);
  }
  // DH-1490: the report reads why a count is empty from coverage, and today's paused tasks from now.pausedTasks.
  const prompt = lines.filter((_, i) => owner[i]?.id === 'report' && !policy.has(i)).join('\n');
  assert.match(prompt, /\bcoverage\b/);
  assert.match(prompt, /now\.pausedTasks/);
  // DH-1917: and why tasks were rejected or paused, from rejectedTasks and the pause reasons.
  assert.match(prompt, /rejectedTasks/);
  // DH-2927: and what stopped reviews, from reviewBlockers.
  assert.match(prompt, /reviewBlockers/);
  const script = fs.readFileSync(path.join(dir, 'archon/hornbook/.shared/retro-evidence.mjs'), 'utf8');
  for (const re of FORBIDDEN) assert.doesNotMatch(script, re, `the evidence script says ${re}`);
  assert.deepEqual([...script.matchAll(/read\('\w+', \['([\w-]+)', '([\w-]+)'/g)].map((m) => `${m[1]} ${m[2]}`).sort(),
    ['metrics --since', 'runs report', 'runs report', 'task history', 'task list'], 'the evidence step runs only hb\'s read commands');
});

test('hb run hornbook-retro --as claude:test passes the run checks with no --task', async () => {
  const { project } = makeProject();
  install(project, await release());
  const report = preflightReport(project, 'hornbook-retro', { actor: 'claude:test', noWorktree: true, env: { ...process.env }, auth: () => ({ claude: true }) });
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.deepEqual(unmet, [], report.lines.join('\n'));
  assert.equal(report.ok, true, report.lines.join('\n'));
  assert.equal(report.lines[0], 'preflight hornbook-retro');
  assert.ok(report.lines.some((l) => l.startsWith('step report: claude/')), report.lines.join('\n'));
});
