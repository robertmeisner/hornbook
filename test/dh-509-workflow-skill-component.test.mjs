import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { install, readActive, verify } from '../src/project.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { statePath } from '../src/names.mjs';
import { guideText } from './guide-text.mjs';

const repo = path.resolve(import.meta.dirname, '..');
const cli = path.join(repo, 'bin/hb.mjs');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const pluginSentence = (id) => `Component ${id} is a plugin, so this replaces its Claude plugin hb-${id}; if its hooks or agents are used, add the original plugin as a separate component with codexSkills '[]'.`;
const projectText = '---\nname: ponytail\ndescription: our own copy\n---\nOur project keeps its own ponytail rules.\n';
const pluginText = '---\nname: ponytail\ndescription: shipped by the plugin\n---\nThe plugin ponytail rules.\n';

// The disable message prints the three commands with .agents/skills by default; a collision uses the surface it saw.
const routeCommands = (surface = '.agents/skills') => [
  `hb component set ponytail kind '"skills"'`,
  `hb component set ponytail source '{"type":"local","path":"${surface}"}'`,
  `hb component set ponytail include '["ponytail"]'`,
];

function fixtureBase() {
  const dir = path.join(TEST_TMP, 'base');
  writeFile(path.join(dir, 'ponytail/.claude-plugin/plugin.json'), '{"name":"ponytail"}\n');
  writeFile(path.join(dir, 'ponytail/skills/ponytail/SKILL.md'), pluginText);
  writeFile(path.join(dir, 'other/other-skill/SKILL.md'), '---\nname: other-skill\ndescription: not a workflow skill\n---\nOther.\n');
  writeFile(path.join(dir, 'policy/policy.md'), '# Policy\n\nDo the step you are given.\n');
  writeFile(path.join(dir, 'workflows/mini/mini.yaml'), [
    'name: mini',
    'description: Mini workflow that inlines the ponytail skill.',
    'provider: {{provider}}',
    'model: {{model}}',
    'effort: {{effort}}',
    'nodes:',
    '  - id: start # hb:gate',
    '    bash: echo start',
    '',
    '  - id: implement',
    '    depends_on: [start]',
    '    context: fresh',
    '    prompt: |',
    '      {{skill-rules:ponytail}}',
    '',
    '  - id: final-gate # hb:gate',
    '    depends_on: [implement]',
    '    trigger_rule: all_done',
    '    bash: echo done',
    '',
  ].join('\n'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'mini-base', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['ponytail'] },
    components: {
      ponytail: { kind: 'plugin', source: { type: 'local', path: 'ponytail' }, codexSkills: ['ponytail'] },
      other: { kind: 'skills', source: { type: 'local', path: 'other' } },
      policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'workflows' } },
    },
  });
  return dir;
}

let baseDir;
let baseRelease;

function consumer(name, { own = true } = {}) {
  const dir = path.join(TEST_TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'harness.json'), {
    name, version: '0.1.0', extends: baseDir, agents: ['claude', 'codex'], checks: { test: 'true' },
  });
  if (own) writeFile(path.join(dir, '.agents/skills/ponytail/SKILL.md'), projectText);
  return dir;
}

function gitProject(dir) {
  const remote = path.join(TEST_TMP, `${path.basename(dir)}-remote.git`);
  git(TEST_TMP, 'init', '--bare', '-q', remote);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'remote', 'add', 'origin', remote);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'initial');
}

const hb = (cwd, ...args) => spawnSync(process.execPath, [cli, ...args, '--project', cwd], { cwd, encoding: 'utf8', windowsHide: true });
function hbOk(cwd, ...args) {
  const r = hb(cwd, ...args);
  assert.equal(r.status, 0, `hb ${args.join(' ')} failed:\n${r.stderr}${r.stdout}`);
  return r;
}
function refused(fn) {
  try { fn(); } catch (err) { return err.message; }
  return assert.fail('expected a refusal');
}

const harnessFile = (dir) => path.join(dir, 'harness.json');
const messageHasRoute = (message, surface = '.agents/skills') => {
  for (const command of routeCommands(surface)) assert.ok(message.includes(command), `message is missing: ${command}`);
  assert.ok(message.includes('hb build --bump patch'), 'message is missing the build step');
  assert.ok(message.includes('hb apply (or hb upgrade)'), 'message is missing the apply or upgrade step');
};

before(async () => {
  baseDir = fixtureBase();
  baseRelease = (await buildRelease(baseDir)).dir;
});

test('a collision on the project own workflow skill names the component and prints the route', () => {
  const dir = consumer('collide-skill');
  const message = refused(() => install(dir, baseRelease));
  assert.match(message, /collision: \.agents\/skills\/ponytail\/SKILL\.md exists and is not owned by the harness/);
  assert.match(message, /component ponytail supplies the workflow skill ponytail/);
  messageHasRoute(message);
  assert.ok(message.includes(pluginSentence('ponytail')));
  assert.equal(fs.readFileSync(path.join(dir, '.agents/skills/ponytail/SKILL.md'), 'utf8'), projectText);
});

test('an extra file inside the project own skill folder gets the same note', () => {
  const dir = consumer('collide-extra', { own: false });
  writeFile(path.join(dir, '.agents/skills/ponytail/extra.md'), 'extra\n');
  const message = refused(() => install(dir, baseRelease));
  assert.match(message, /collision: \.agents\/skills\/ponytail\/extra\.md is not owned by the harness/);
  assert.match(message, /component ponytail supplies the workflow skill ponytail/);
  messageHasRoute(message);
  assert.ok(message.includes(pluginSentence('ponytail')));
});

test('other collisions keep today message without the note', () => {
  const other = consumer('collide-other', { own: false });
  writeFile(path.join(other, '.agents/skills/other-skill/SKILL.md'), 'other copy\n');
  const otherMessage = refused(() => install(other, baseRelease));
  assert.match(otherMessage, /collision: \.agents\/skills\/other-skill\/SKILL\.md exists and is not owned by the harness/);
  assert.ok(!otherMessage.includes('To use the files your project already has'));
  assert.ok(!otherMessage.includes('component other supplies'));

  const plugin = consumer('collide-plugin', { own: false });
  writeFile(path.join(plugin, '.claude/skills/hb-ponytail/mine.md'), 'mine\n');
  const pluginMessage = refused(() => install(plugin, baseRelease));
  assert.match(pluginMessage, /collision: \.claude\/skills\/hb-ponytail\/mine\.md is not owned by the harness/);
  assert.ok(!pluginMessage.includes('To use the files your project already has'));
});

test('a disable is refused from the active release and leaves harness.json byte-identical', () => {
  const dir = consumer('active-refusal', { own: false });
  install(dir, baseRelease);
  assert.equal(readActive(dir).release, 'mini-base-1.0.0');
  const before = fs.readFileSync(harnessFile(dir));
  for (const args of [['component', 'disable', 'ponytail'], ['component', 'set', 'ponytail', 'enabled', 'false']]) {
    const r = hb(dir, ...args);
    assert.equal(r.status, 1, `hb ${args.join(' ')} was not refused`);
    const message = r.stderr + r.stdout;
    assert.match(message, /component ponytail/);
    assert.match(message, /workflow skill ponytail/);
    assert.match(message, /archon\.workflowSkills/);
    messageHasRoute(message);
    assert.ok(message.includes(pluginSentence('ponytail')));
    assert.ok(message.includes('Your own version of a workflow skill'));
    assert.deepEqual(fs.readFileSync(harnessFile(dir)), before);
  }
});

test('enable, remove and set for other keys still work on a required and an optional component', () => {
  const dir = consumer('edits', { own: false });
  install(dir, baseRelease);
  const written = () => readJson(harnessFile(dir)).components;
  hbOk(dir, 'component', 'enable', 'ponytail');
  assert.equal(written().ponytail.enabled, true);
  hbOk(dir, 'component', 'set', 'ponytail', 'enabled', 'true');
  assert.equal(written().ponytail.enabled, true);
  hbOk(dir, 'component', 'set', 'ponytail', 'codexSkills', '["ponytail"]');
  assert.deepEqual(written().ponytail.codexSkills, ['ponytail']);
  hbOk(dir, 'component', 'remove', 'ponytail');
  assert.equal(written().ponytail, null);
  hbOk(dir, 'component', 'disable', 'other');
  assert.equal(written().other.enabled, false);
  hbOk(dir, 'component', 'enable', 'other');
  assert.equal(written().other.enabled, true);
  hbOk(dir, 'component', 'set', 'other', 'kind', '"skills"');
  assert.equal(written().other.kind, 'skills');
});

test('a failed apply leaves the candidate that the disable refusal reads', () => {
  const dir = consumer('failed-apply');
  gitProject(dir);
  const applied = hb(dir, 'apply');
  assert.equal(applied.status, 1, 'the apply should be refused by the collision');
  assert.match(applied.stderr, /collision: \.agents\/skills\/ponytail\/SKILL\.md exists and is not owned by the harness/);
  assert.ok(fs.existsSync(statePath(dir, 'build/failed-apply-0.1.0/release.json')));
  assert.equal(readActive(dir).release, null);
  const before = fs.readFileSync(harnessFile(dir));
  const r = hb(dir, 'component', 'disable', 'ponytail');
  assert.equal(r.status, 1);
  const message = r.stderr + r.stdout;
  assert.match(message, /component ponytail/);
  assert.match(message, /workflow skill ponytail/);
  assert.match(message, /archon\.workflowSkills/);
  messageHasRoute(message);
  assert.ok(message.includes(pluginSentence('ponytail')));
  assert.deepEqual(fs.readFileSync(harnessFile(dir)), before);
});

test('the documented route adopts the kept copy and hb upgrade keeps the edit', async () => {
  const dir = consumer('route');
  gitProject(dir);
  hbOk(dir, 'component', 'set', 'ponytail', 'kind', '"skills"');
  hbOk(dir, 'component', 'set', 'ponytail', 'source', '{"type":"local","path":".agents/skills"}');
  hbOk(dir, 'component', 'set', 'ponytail', 'include', '["ponytail"]');
  hbOk(dir, 'build', '--bump', 'patch');

  const built = statePath(dir, 'build/route-0.1.1');
  assert.equal(fs.readFileSync(path.join(built, 'skills/ponytail/SKILL.md'), 'utf8'), projectText);
  assert.match(fs.readFileSync(path.join(built, 'archon/hornbook/mini/mini.yaml'), 'utf8'), /Our project keeps its own ponytail rules\./);

  hbOk(dir, 'apply');
  assert.equal(readActive(dir).release, 'route-0.1.1');
  const kept = path.join(dir, '.agents/skills/ponytail/SKILL.md');
  assert.equal(fs.readFileSync(kept, 'utf8'), projectText);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/ponytail/SKILL.md'), 'utf8'), projectText);
  assert.ok(readJson(statePath(dir, 'ledger.json')).preexisting['.agents/skills/ponytail/SKILL.md']);
  assert.deepEqual(verify(dir), []);

  const edited = `${projectText}One more rule.\n`;
  writeFile(kept, edited);
  const result = await upgrade(dir, { validate: () => ({ ok: true, results: [] }) });
  assert.equal(result.activated, true);
  assert.equal(readActive(dir).release, 'route-0.2.0');
  assert.equal(fs.readFileSync(kept, 'utf8'), edited);
  assert.equal(fs.readFileSync(path.join(dir, '.claude/skills/ponytail/SKILL.md'), 'utf8'), edited);
  assert.deepEqual(verify(dir), []);
});

test('the guide, README and capabilities document the route', () => {
  const guide = guideText();
  assert.ok(guide.includes('### Your own version of a workflow skill'));
  const release = readJson(path.join(baseRelease, 'release.json'));
  assert.equal(release.skills.ponytail.component, 'ponytail');
  for (const command of routeCommands()) assert.ok(guide.includes(command), `guide is missing: ${command}`);
  assert.ok(guide.includes('hb build --bump patch'));
  assert.ok(guide.includes('hb upgrade'));
  assert.ok(guide.includes(pluginSentence('ponytail')));

  const readme = fs.readFileSync(path.join(repo, 'docs/readme-reference.md'), 'utf8');
  assert.match(readme, /cannot be disabled/);
  assert.ok(readme.includes('guide/customising.md#your-own-version-of-a-workflow-skill'));

  const capabilities = fs.readFileSync(path.join(repo, 'docs/capabilities.md'), 'utf8');
  assert.match(capabilities, /workflow skill.*dh-509-workflow-skill-component\.test\.mjs/s);
});
