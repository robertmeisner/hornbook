// DH-98: the `jev` setting, its rendering into hornbook-adjudicate, and the release marker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { buildRelease } from '../src/build.mjs';
import { loadManifest, validate } from '../src/manifest.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const local = (c) => path.join(repoRoot, 'components', c);

function manifest(jev) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'jev-build-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'jev-fixture',
    version: '1.0.0',
    ...(jev === undefined ? {} : { jev }),
    agents: ['claude'],
    archon: { provider: 'claude', model: 'm', effort: 'low', workflowSkills: ['hb-engineering', 'ponytail', 'hb-testing', 'ds-ship', 'ds-before-ship', 'hb-project-shape'] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: local('policy') } },
      workflows: { kind: 'workflows', source: { type: 'local', path: local('workflows') } },
      skills: skillsComponent(path.join(dir, 'skills')),
    },
  });
  return dir;
}

async function build(jev) {
  const dir = manifest(jev);
  return (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;
}

const read = (release, ...p) => fs.readFileSync(path.join(release, ...p), 'utf8');
const yamlFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? yamlFiles(path.join(dir, e.name)) : e.name.endsWith('.yaml') ? [path.join(dir, e.name)] : []));

test('harness.json accepts jev true or false and refuses anything else', () => {
  const base = { name: 'x', version: '1.0.0', components: {} };
  validate({ ...base, jev: true });
  validate({ ...base, jev: false });
  validate(base);
  assert.throws(() => validate({ ...base, jev: 'yes' }, 'harness.json'), { message: 'harness.json: jev must be true or false' });
  assert.throws(() => validate({ ...base, jev: 1 }, 'harness.json'), { message: 'harness.json: jev must be true or false' });
});

test('a project inherits jev from its profile and may override it', () => {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'jev-extends-'));
  writeJson(path.join(root, 'profile/harness.json'), { name: 'profile', version: '1.0.0', jev: true, components: {} });
  const project = (own) => {
    const dir = fs.mkdtempSync(path.join(root, 'p-'));
    writeJson(path.join(dir, 'harness.json'), { extends: '../profile', components: {}, ...own });
    return dir;
  };
  assert.equal(loadManifest(project({})).jev, true);
  assert.equal(loadManifest(project({ jev: false })).jev, false);
  fs.mkdirSync(path.join(root, 'broken'), { recursive: true });
  writeFile(path.join(root, 'broken/harness.json'), JSON.stringify({ extends: '../profile', jev: 'on', components: {} }));
  assert.throws(() => loadManifest(path.join(root, 'broken')), { message: 'harness.json: jev must be true or false' });
});

test('with jev off, no Jev node, marker or release file is rendered', async () => {
  const off = await build(false);
  const kube = read(off, 'archon/hornbook/hornbook-adjudicate/hornbook-adjudicate.yaml');
  assert.ok(!kube.includes('- id: propose-jev'), 'propose-jev is rendered with jev off');
  assert.ok(!kube.includes('save-proposal-jev'), 'the Jev save node is rendered with jev off');
  assert.match(kube, /- id: propose\n(?:\s*#.*\n)*\s+depends_on: \[load\]/);
  assert.ok(!fs.existsSync(path.join(off, 'archon/hornbook/.shared/jev.json')));
  for (const file of yamlFiles(off)) assert.ok(!/#hb-(?:jev|nojev)\b/.test(fs.readFileSync(file, 'utf8')), `${file} keeps a jev marker`);
});

test('with jev on, propose-jev runs first and the agent proposal runs only on its fallback', async () => {
  const off = await build(false);
  const on = await build(true);
  assert.deepEqual(JSON.parse(read(on, 'archon/hornbook/.shared/jev.json')), { enabled: true });
  assert.ok(!fs.existsSync(path.join(off, 'archon/hornbook/.shared/jev.json')));
  const kube = read(on, 'archon/hornbook/hornbook-adjudicate/hornbook-adjudicate.yaml');
  assert.match(kube, /- id: propose-jev\n(?:\s*#.*\n)*\s+depends_on: \[load\]/);
  assert.match(kube, /- id: propose\n(?:\s*#.*\n)*\s+depends_on: \[propose-jev\]\n\s+when: "\$propose-jev\.output == 'agent'"/);
  assert.match(kube, /- id: save-proposal\n(?:\s*#.*\n)*\s+depends_on: \[propose\]/);
  assert.match(kube, /- id: save-proposal-jev\n(?:\s*#.*\n)*\s+depends_on: \[propose-jev\]\n\s+when: "\$propose-jev\.output == 'jev'"/);
  assert.match(kube, /- id: final-gate # hb:gate\n(?:\s*#.*\n)*\s+depends_on: \[save-proposal, save-proposal-jev\]\n\s+trigger_rule: all_done/);
  for (const file of yamlFiles(on)) assert.ok(!/#hb-(?:jev|nojev)\b/.test(fs.readFileSync(file, 'utf8')), `${file} keeps a jev marker`);
  // The adjudication workflow changes, and hornbook-task only by its Jev advice lines (DH-2314); groom stays the same.
  const groom = 'hornbook-groom/hornbook-groom.yaml';
  assert.equal(read(on, 'archon/hornbook', groom), read(off, 'archon/hornbook', groom), `${groom} differs between the two builds`);
  const task = 'hornbook-task/hornbook-task.yaml';
  const withoutAdvice = (text) => text.split('\n').filter((l) => !/jev-(?:ready|advice)/.test(l)).join('\n');
  assert.notEqual(read(on, 'archon/hornbook', task), read(off, 'archon/hornbook', task), 'hornbook-task has no Jev advice lines with Jev on');
  assert.equal(withoutAdvice(read(on, 'archon/hornbook', task)), read(off, 'archon/hornbook', task), 'hornbook-task differs by more than its Jev advice lines');
});
