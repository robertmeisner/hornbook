// DH-1677: the shipped builder builds hornbook-maintain, the pinned Archon accepts it as hb validate checks it, its model
// step only reads, and hb run takes it without --task.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { makeProject } from './backlog-helpers.mjs';
import { pinnedEngine, preparedProviderReceipt, requirePrepared } from './archon-fixtures.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { buildRelease } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { install } from '../src/project.mjs';
import { storeDir, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const local = (c) => path.join(repoRoot, 'components', c);
const WORKFLOW = 'archon/hornbook/hornbook-maintain/hornbook-maintain.yaml';
const SCRIPTS = ['maintain-evidence.mjs', 'maintain-upkeep.mjs', 'maintain-guard.mjs', 'maintain-report.mjs'];
// What a node or script must never say: a command that writes the backlog, the GitHub CLI, or a push (as test/retro-workflow.test.mjs).
const TASK_WRITES = ['new', 'save', 'claim', 'release', 'approve', 'accept', 'reject', 'grill', 'recheck', 'adjudicate', 'lesson', 'improvement',
  'optimise', 'split', 'scope-change', 'paths', 'pause', 'resume', 'fast-lane', 'reopen', 'close', 'interpret', 'delegate', 'init', 'refine'];
const FORBIDDEN = [new RegExp(`\\bhb task (?:${TASK_WRITES.join('|')})\\b`), /task\.mjs (?!path-ownership)\w/, /\bgh\b/, /\bgit push\b/];

let built;
async function release() {
  if (built) return built;
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'maintain-build-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'maintain-fixture', version: '1.0.0', agents: ['claude'],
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

test('the shipped builder builds hornbook-maintain; its model step reads only, and no node or maintain script writes the backlog, calls gh or pushes', async () => {
  const dir = await release();
  assert.ok(fs.existsSync(path.join(dir, WORKFLOW)), 'the built release has hornbook-maintain');
  const text = fs.readFileSync(path.join(dir, WORKFLOW), 'utf8');
  const { lines, nodes, owner } = parseNodes(text);
  assert.deepEqual(nodes.map((n) => n.id), ['provenance', 'evidence', 'report', 'save', 'guard', 'render', 'final-gate']);
  const models = nodes.filter((n) => n.ai);
  assert.deepEqual(models.map((n) => n.id), ['report']);
  for (const n of models) {
    const value = (key) => lines[n.keys.find((k) => k.name === key)?.line]?.split(':').slice(1).join(':').trim();
    assert.equal(value('mutates_checkout'), 'false', `${n.id} must not change the checkout`);
    assert.equal(value('context'), 'fresh', `${n.id} starts with no earlier context`);
  }
  // The systemPrompt line is the shared harness policy, the same in every workflow; every other line is this workflow's own.
  const policy = new Set(nodes.flatMap((n) => n.keys.filter((k) => k.name === 'systemPrompt').map((k) => k.line)));
  assert.equal(policy.size, 1);
  for (const n of nodes) {
    const own = lines.filter((_, i) => owner[i] === n && !policy.has(i)).join('\n');
    for (const re of FORBIDDEN) assert.doesNotMatch(own, re, `${n.id} says ${re}`);
  }
  // The report prompt names every proposal kind's tier, so the model knows what the guard will keep.
  const prompt = lines.filter((_, i) => owner[i]?.id === 'report' && !policy.has(i)).join('\n');
  for (const word of ['lossless', 'regenerable', 'orphan', 'judgment', 'topWriters', 'sourceFixes', '.hb-keep']) assert.ok(prompt.includes(word), word);
  for (const name of SCRIPTS) {
    const file = path.join(dir, 'archon/hornbook/.shared', name);
    assert.ok(fs.existsSync(file), `the built release has ${name}`);
    const script = fs.readFileSync(file, 'utf8');
    for (const re of FORBIDDEN) assert.doesNotMatch(script, re, `${name} says ${re}`);
  }
});

// hb validate runs `archon validate workflows <name>` on the pinned engine for each workflow and fails on any warning.
test('the pinned Archon validates hornbook-maintain without a warning', async () => {
  const pin = pinnedEngine();
  const bin = path.join(storeDir({ HB_HOME: process.env.HB_TEST_REAL_HOME }), 'tools/archon', pin.version, pin.assets[`${process.platform}-${process.arch}`].name);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'maintain-validate-'));
  assert.equal(spawnSync('git', ['init', '-q', dir], { windowsHide: true }).status, 0);
  fs.cpSync(path.join(await release(), 'archon/hornbook'), path.join(dir, '.archon/workflows/hornbook'), { recursive: true });
  const receipt = path.join(process.env.ARCHON_HOME, 'plugins/installed/coleam00/Archon/plugins/provider-claude/receipt.json');
  fs.mkdirSync(path.dirname(receipt), { recursive: true });
  fs.copyFileSync(requirePrepared(preparedProviderReceipt(pin.version), `the Archon ${pin.version} Claude provider receipt`), receipt);
  const r = spawnSync(bin, ['validate', 'workflows', 'hornbook-maintain', '--cwd', dir, '--workflow-source', dir], { encoding: 'utf8', env: { ...process.env, DO_NOT_TRACK: '1', NODE_OPTIONS: '' }, windowsHide: true });
  const out = `${r.stdout} ${r.stderr} ${r.error ?? ''}`;
  assert.equal(r.status, 0, out);
  assert.doesNotMatch(out, /\bWARN(ING)?\b/);
});

test('hb run hornbook-maintain --as claude:test passes the run checks with no --task', async () => {
  const { project } = makeProject();
  install(project, await release());
  const report = preflightReport(project, 'hornbook-maintain', { actor: 'claude:test', noWorktree: true, env: { ...process.env }, auth: () => ({ claude: true }) });
  const unmet = report.lines.filter((l) => l.startsWith('unmet:'));
  assert.deepEqual(unmet, [], report.lines.join('\n'));
  assert.equal(report.ok, true, report.lines.join('\n'));
  assert.equal(report.lines[0], 'preflight hornbook-maintain');
  assert.ok(report.lines.some((l) => l.startsWith('step report: claude/')), report.lines.join('\n'));
});
