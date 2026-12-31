// DH-227, DH-2825: a session whose skill listing omits hb-guide finds the guide from its own checkout, and a workflow step, which
// holds its rules already, is told where the guide is for a refused command and never to read it first.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, nodeCore } from '../src/build.mjs';
import { install } from '../src/project.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { guideText } from './guide-text.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const SKILLS = ['hb-testing', 'hb-engineering', 'ponytail', 'hb-project-shape'];
const SURFACES = ['.claude', '.agents'];
let project;
let installed;
let release;

before(async () => {
  const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh227-'));
  process.env.HB_HOME = path.join(tmp, 'home');
  project = path.join(tmp, 'project');
  writeJson(path.join(project, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: SKILLS },
    components: {
      skills: skillsComponent(path.join(project, 'skills')),
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: components('workflows') }, include: ['.shared', 'hornbook-task'] },
    },
  });
  release = await buildRelease(project);
  installed = path.join(tmp, 'installed');
  fs.mkdirSync(installed);
  install(installed, release.dir);
});

test('AC1 and AC2: the installed policy names the guide paths and the own-surface rule, and sends no step to the guide', () => {
  const policy = fs.readFileSync(path.join(installed, '.archon/workflows/hornbook/.shared/policy.md'), 'utf8');
  assert.equal(policy, fs.readFileSync(path.join(release.dir, 'policy.md'), 'utf8'), 'the workflow policy is the built policy');
  const bullet = policy.split('\n').find((l) => l.startsWith('- Guide: '));
  assert.match(bullet, /load the `hb-guide` skill/);
  assert.match(bullet, /\. If skill discovery omits it, read the installed `SKILL\.md` for the surface you run on/);
  assert.match(bullet, /Claude Code `\.claude\/skills\/hb-guide\/SKILL\.md`/);
  assert.match(bullet, /Codex `\.agents\/skills\/hb-guide\/SKILL\.md`/);
  assert.match(bullet, /surface you run on/);
  assert.match(bullet, /only your own surface's path applies/i);
  assert.match(bullet, /does not configure that surface need not have it/i);
  assert.doesNotMatch(bullet, /in a workflow step|cannot find its guide/i);
});

test('AC3: the installed implement prompt holds the node core and names no policy file, and each stated path holds the guide built for this installation', () => {
  const workflow = fs.readFileSync(path.join(installed, '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), 'utf8');
  const flat = (text) => text.split('\n').map((l) => l.trim()).join('\n');
  const core = nodeCore(fs.readFileSync(path.join(components('policy'), 'policy.md'), 'utf8')).trimEnd();
  assert.ok(flat(workflow).includes(flat(core)), 'the installed workflow holds the node core as text');
  assert.ok(!workflow.includes('.archon/workflows/hornbook/.shared/policy.md'), 'no installed prompt names the policy file');
  const built = fs.readFileSync(path.join(release.dir, 'skills/hb-guide/SKILL.md'), 'utf8');
  const id = readJson(path.join(release.dir, 'release.json')).id;
  for (const surface of SURFACES) {
    const file = path.join(installed, surface, 'skills/hb-guide/SKILL.md');
    assert.equal(fs.readFileSync(file, 'utf8'), built, `${surface} holds the generated guide`);
    assert.ok(built.includes(id), `${surface} guide names this installation`);
  }
});

// DH-3173: a cloud session has the project alone, and the pages stay with hb.
test('the built SKILL.md says how to get hb where none can be called, and its command prints a page from a project folder', () => {
  const skill = fs.readFileSync(path.join(release.dir, 'skills/hb-guide/SKILL.md'), 'utf8');
  assert.match(skill, /`git clone https:\/\/github\.com\/robertmeisner\/hornbook \.\.\/hornbook`/);
  const command = /`node (\.\.\/hornbook\/bin\/hb\.mjs) guide <page>`/.exec(skill);
  assert.ok(command, 'the command with its clone beside the project');
  const run = spawnSync(process.execPath, [command[1].replace('../hornbook', repoRoot), 'guide', 'cloud-session'], { cwd: installed, encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^# Hornbook guide: Cloud sessions and containers\n/);
});

test('AC4: README and docs/guide.md explain the same fallback, and neither stops a step without the guide', () => {
  for (const file of ['docs/readme-reference.md', 'docs/guide.md']) {
    const text = file === 'docs/guide.md' ? guideText() : fs.readFileSync(path.join(repoRoot, file), 'utf8');
    assert.match(text, /If skill discovery omits `hb-guide`, read the installed `SKILL\.md` for the surface you run on/, `${file} gives the fallback`);
    assert.match(text, /Claude Code uses `\.claude\/skills\/hb-guide\/SKILL\.md`/, `${file} names the Claude path`);
    assert.match(text, /Codex uses `\.agents\/skills\/hb-guide\/SKILL\.md`/, `${file} names the Codex path`);
    assert.match(text, /does not configure that surface need not have it/, `${file} does not require an unconfigured surface`);
    assert.doesNotMatch(text, /cannot find its guide stops its assignment/, `${file} stops no step without the guide`);
  }
});
