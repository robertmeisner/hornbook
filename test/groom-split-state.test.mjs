// The split-state gate records whether a task may be split, and the built groom prompts and the documents bind it.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { guideText } from './guide-text.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const GATE = path.join(repoRoot, 'components/workflows/.shared/gate.mjs');

// One disposable repository for every verdict case: an integration ref at the base commit, a task branch at the base
// with no commit of its own, and another with one commit of its own.
const root = fs.mkdtempSync(path.join(TEST_TMP, 'hb-split-state-'));
const repo = path.join(root, 'repo');
fs.mkdirSync(repo);
const git = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'Test');
git('config', 'user.email', 'test@example.test');
fs.writeFileSync(path.join(repo, 'base'), 'base');
git('add', 'base');
git('commit', '-qm', 'base');
const base = git('rev-parse', 'HEAD');
fs.writeFileSync(path.join(repo, 'own'), 'own');
git('add', 'own');
git('commit', '-qm', 'own');
const own = git('rev-parse', 'HEAD');
git('update-ref', 'refs/remotes/origin/hb/task/DH-2', base);
git('update-ref', 'refs/remotes/origin/hb/task/T-2', own);
git('update-ref', 'refs/remotes/origin/hb/task/T-3', base);
test.after(() => removeFolder(root));

const taskOf = (id, derived = {}, meta = {}) => ({
  id,
  meta: { id, integration: 'hb/task/DH-2', ...meta },
  derived: { id, claim: null, batchBaseline: null, inputs: { taskBranch: null }, ...derived },
});

function run(task) {
  const art = fs.mkdtempSync(path.join(TEST_TMP, 'art-'));
  fs.writeFileSync(path.join(art, 'task.json'), JSON.stringify(task));
  const res = spawnSync(process.execPath, [GATE, 'split-state', art], { cwd: repo, encoding: 'utf8', windowsHide: true });
  const file = path.join(art, 'split-state.json');
  return { res, state: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null };
}

function verdict(task, fixed, reason) {
  const { res, state } = run(task);
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(Object.keys(state).sort(), ['fixed', 'reason']);
  assert.equal(state.fixed, fixed);
  assert.match(state.reason, reason);
  assert.equal(res.stdout.trim(), `split-state: ${fixed ? 'fixed' : 'open'} (${state.reason})`);
}

test('a claimed task is fixed, whatever its branch records', () => {
  verdict(taskOf('T-1', { claim: { actor: { id: 'claude:test' } } }), true, /claimed by claude:test/);
});

test('an unclaimed task with a commit of its own beyond its batch baseline or integration branch is fixed', () => {
  verdict(taskOf('T-2', { batchBaseline: base }), true, /holds 1 commit\(s\) of its own beyond/);
  verdict(taskOf('T-2'), true, /holds 1 commit\(s\) of its own beyond refs\/remotes\/origin\/hb\/task\/DH-2/);
});

test('an unclaimed task with no branch or a branch at the base is open', () => {
  verdict(taskOf('T-4', { batchBaseline: base }), false, /does not exist/);
  verdict(taskOf('T-3', { batchBaseline: base }), false, /no commit of its own beyond/);
});

test('a branch or comparison that cannot be read is fixed', () => {
  verdict(taskOf('T-2', { batchBaseline: 'f'.repeat(40) }), true, /cannot compare/);
  verdict(taskOf('T-4', { batchBaseline: base, inputs: { taskBranch: own } }), true, /cannot be read/);
});

test('the built groom prompts read split-state.json and bind its fixed value', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'build-'));
  const skills = path.join(dir, 'skills');
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'hb-project-shape'] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: path.join(repoRoot, 'components/core') } },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(repoRoot, 'components/policy') } },
      backlog: { kind: 'backlog', source: { type: 'local', path: path.join(repoRoot, 'components/backlog') } },
      skills: skillsComponent(skills),
      workflows: { kind: 'workflows', source: { type: 'local', path: path.join(repoRoot, 'components/workflows') }, include: ['.shared', 'hornbook-groom'] },
    },
  });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const groom = fs.readFileSync(path.join(built.dir, 'archon/hornbook/hornbook-groom/hornbook-groom.yaml'), 'utf8').replace(/\s+/g, ' ');
  const draft = groom.slice(groom.indexOf('- id: draft'), groom.indexOf('- id: check-proposal'));
  const grill = groom.slice(groom.indexOf('- id: grill-structure'), groom.indexOf('- id: grill-risk'));
  for (const prompt of [draft, grill]) {
    assert.match(prompt, /\$ARTIFACTS_DIR\/split-state\.json/);
    assert.match(prompt, /`fixed` value.{0,80}binding/);
  }
  assert.match(draft, /A fixed task is never split and never turned into a parent/);
  assert.match(grill, /a proposal, split draft or finding that splits it is a blocker/);
});

test('the rules, the handoff and the documents carry the fixed exception and the no-handoff rule', () => {
  assert.match(fs.readFileSync(path.join(repoRoot, 'components/delivery/skills/hb-delivery/SKILL.md'), 'utf8'), /coordinator-playbook\.md#refine-and-ready/);
  const read = (f) => (f === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, f), 'utf8')).replace(/\s+/g, ' ');
  for (const f of ['docs/coordinator-rules.md', 'docs/readme-reference.md', 'docs/guide.md', 'docs/workflows.md', 'components/workflows/.shared/task-fields.md', 'components/delivery/skills/hb-delivery/coordinator-playbook.md', 'components/delivery/skills/hb-delivery/backlog.md']) {
    const text = read(f);
    assert.match(text, /fixed/, f);
    assert.match(text, /never split/, f);
    assert.match(text, /never turned into children/, f);
  }
  for (const f of ['docs/coordinator-rules.md', 'docs/readme-reference.md', 'docs/guide.md', 'docs/workflows.md', 'components/delivery/skills/hb-delivery/coordinator-playbook.md', 'components/delivery/skills/hb-delivery/backlog.md']) {
    assert.match(read(f), /SPLIT-FIXED/, f);
  }
});
