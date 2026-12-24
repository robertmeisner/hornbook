import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject, stageSetup } from '../src/apply.mjs';
import { dryRunBuild } from '../src/build.mjs';
import { readJson, walk, writeFile, writeJson } from '../src/util.mjs';

// The setup list of hb build --dry-run (DH-2567): each case compares it with what hb apply then really writes.
process.env.HB_HOME = path.join(TEST_TMP, 'home');
const root = path.resolve(import.meta.dirname, '..');
const project = path.join(TEST_TMP, 'shop');
const manifest = path.join(project, 'hornbook.json');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true });
const skill = (text) => `---\nname: sample\ndescription: Use when testing.\n---\n${text}\n`;
const local = (dir) => ({ type: 'local', path: dir });
const apply = () => applyProject(project, { installTools: async () => ({}), doctor: () => ({ manual: [] }), actor: 'claude:test' });

// Every project file with its bytes, without what the list says it does not count: this computer's own files and the ledger checkout.
const OWN = /^(\.codex\/|backlog\/|\.hornbook\/(local|providers)\.json$)/;
const snapshot = () => new Map(walk(project).filter((rel) => !OWN.test(rel)).map((rel) => [rel, fs.readFileSync(path.join(project, rel))]));
const byPath = (list) => list.sort((a, b) => (a.rel < b.rel ? -1 : 1));

function difference(before, after) {
  const out = [];
  for (const [rel, data] of after) {
    if (!before.has(rel)) out.push({ rel, kind: 'add', bytes: data.length });
    else if (!before.get(rel).equals(data)) out.push({ rel, kind: 'change', bytes: data.length });
  }
  for (const [rel, data] of before) if (!after.has(rel)) out.push({ rel, kind: 'remove', bytes: data.length });
  return byPath(out);
}

async function preview() {
  const before = snapshot();
  const { setup } = await dryRunBuild(project);
  assert.deepEqual(difference(before, snapshot()), [], 'the dry run changed the project');
  assert.ok(setup, 'the dry run gives no list of what setup would add');
  return setup;
}

// The preview, then the apply it describes: both must name the same files, kinds and sizes.
async function previewThenApply() {
  const setup = await preview();
  const before = snapshot();
  const result = await apply();
  assert.deepEqual(byPath(setup.files), difference(before, snapshot()));
  return { ...setup, result };
}

const line = (setup, name) => setup.lines.find((l) => l.startsWith(`${name} (`));
const edit = (change) => { const m = readJson(manifest); change(m); writeJson(manifest, m); };

test('a new project: the list names the files, sizes and folders hb apply then writes, and which of them Git saves', async () => {
  fs.mkdirSync(project);
  git(TEST_TMP, 'init', '--bare', '-q', 'remote.git');
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'config', 'user.name', 'Test');
  git(project, 'config', 'user.email', 'test@example.com');
  git(project, 'remote', 'add', 'origin', path.join(TEST_TMP, 'remote.git'));
  writeJson(manifest, {
    name: 'shop', version: '1.0.0', agents: ['claude', 'codex'], checks: { test: 'true' },
    integration: { allow: [{ target: 'main', actors: ['claude:test'] }] },
    archon: { provider: 'claude', model: 'opus', effort: 'low', workflowSkills: ['x'] },
    components: {
      workflows: { kind: 'workflows', source: local(path.join(root, 'test/fixtures/models/workflows')) },
      skills: { kind: 'skills', source: local('skills') },
      policy: { kind: 'policy', source: local(path.join(root, 'components/policy')) },
      backlog: { kind: 'backlog', source: local(path.join(root, 'components/backlog')) },
    },
  });
  writeFile(path.join(project, 'skills/sample/SKILL.md'), skill('one'));
  writeFile(path.join(project, 'skills/sample/extra.md'), 'extra\n');
  writeFile(path.join(project, '.gitignore'), '.claude/\n');
  git(project, 'add', '-A');
  git(project, 'commit', '-qm', 'initial');

  const setup = await previewThenApply();
  assert.deepEqual(setup.refused, []);
  const claude = setup.files.filter((f) => f.rel.startsWith('.claude/skills/'));
  const bytes = claude.reduce((sum, f) => sum + f.bytes, 0).toLocaleString('en-US');
  assert.equal(line(setup, 'Claude skills'), `Claude skills (.claude/skills): add ${claude.length} files (${bytes} bytes); Git saves them`);
  for (const name of ['Codex skills', 'Workflows', "hb's own scripts", 'Release copy', 'Manifest and state files']) assert.match(line(setup, name) ?? '', /: add .*; Git saves them$/, name);
  assert.match(line(setup, 'Build copy'), /: add .*; they stay on this computer$/);

  // Git's own answer: the staging hb apply prints saves every listed file but the build copy, the hidden .claude/ included.
  assert.ok(stageSetup(project, setup.result.setup).ok);
  const tracked = new Set(git(project, 'ls-files', '-z').split('\0'));
  for (const { rel } of setup.files) assert.equal(tracked.has(rel), !rel.startsWith('.hornbook/build/'), rel);
  git(project, 'commit', '-qm', 'setup');
});

test('no change: the list says that nothing would change', async () => {
  const setup = await previewThenApply();
  assert.deepEqual([setup.files, setup.lines, setup.refused], [[], ['Nothing would change.'], []]);
});

test('a changed component: only the difference is listed, and a missing version bump is named', async () => {
  writeFile(path.join(project, 'skills/sample/SKILL.md'), skill('two'));
  const unbumped = await preview();
  assert.match(unbumped.refused.join('\n'), /shop-1\.0\.0 already exists with different content.*--bump patch/);
  await assert.rejects(apply(), /shop-1\.0\.0 already exists with different content/);

  edit((m) => { m.version = '1.0.1'; });
  const setup = await previewThenApply();
  assert.deepEqual(setup.refused, []);
  const skills = setup.files.filter((f) => f.rel.includes('/skills/sample/') && !/\/(releases|build)\//.test(f.rel));
  assert.deepEqual(skills.map(({ rel, kind }) => [rel, kind]), [['.agents/skills/sample/SKILL.md', 'change'], ['.claude/skills/sample/SKILL.md', 'change']]);
});

test('a removed component: its files are listed as removals', async () => {
  edit((m) => { m.version = '1.0.2'; delete m.components.skills; });
  const setup = await previewThenApply();
  assert.deepEqual(setup.files.filter((f) => f.kind === 'remove').map((f) => f.rel), ['.agents/skills/sample/SKILL.md', '.agents/skills/sample/extra.md', '.claude/skills/sample/SKILL.md', '.claude/skills/sample/extra.md']);
  assert.match(line(setup, 'Codex skills'), /remove 2 files \(\d+ bytes\)/);
});

test('a release hb apply stops on: the dry run names the error instead of a list', async () => {
  edit((m) => { m.version = '1.0.3'; m.components.skills = { kind: 'skills', source: local('skills') }; });
  writeFile(path.join(project, 'skills/README.md'), 'Not a skill.\n');
  const setup = await preview();
  assert.deepEqual(setup.files, []);
  assert.match(setup.lines.join('\n'), /^No list: hb apply would stop/);
  assert.match(setup.refused.join('\n'), /shop-1\.0\.3.skills.README\.md/);
  assert.ok(!setup.refused.join('\n').includes('hb-dry-run-'), setup.refused.join('\n'));
  await assert.rejects(apply(), /README\.md/);
  fs.rmSync(path.join(project, 'skills/README.md'));
});

test('files setup would not overwrite: they are named and not counted, and hb apply refuses the same ones', async () => {
  edit((m) => { m.version = '1.0.4'; });
  writeFile(path.join(project, '.claude/skills/sample/SKILL.md'), 'mine\n');
  const edited = readJson(path.join(project, '.hornbook/ledger.json')).files;
  const script = Object.keys(edited).find((rel) => rel.startsWith('.hornbook/bin/'));
  const own = fs.readFileSync(path.join(project, script));
  fs.appendFileSync(path.join(project, script), '\n// mine\n');
  const setup = await preview();
  assert.equal(setup.refused.length, 2, setup.refused.join('\n'));
  assert.ok(setup.refused.some((l) => l.startsWith('collision: .claude/skills/sample/SKILL.md ')) && setup.refused.some((l) => l.startsWith(`modified: ${script} `)), setup.refused.join('\n'));
  assert.ok(!setup.files.some((f) => f.rel === script || f.rel === '.claude/skills/sample/SKILL.md'));

  // hb apply stops at the edited file first and at the collision once that is solved: together it names the files the list names.
  const paths = (text) => [...text.matchAll(/^\s*(?:collision|modified): (\S+)/gm)].map((m) => m[1]);
  const stopped = () => apply().then(() => assert.fail('hb apply did not refuse'), (e) => paths(e.message));
  const first = await stopped();
  assert.deepEqual(first, [script]);
  fs.writeFileSync(path.join(project, script), own);
  assert.deepEqual([...first, ...await stopped()].sort(), paths(setup.refused.join('\n')).sort());
});
