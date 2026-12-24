// DH-2866: a release of a project on a ready-made harness records its layers and the component of each workflow, and
// `hb guide` names the layer a component's content comes from. A plain project's record and guide stay as they were.
// The Git harness is a local bare repository, so no test reaches the network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { GUIDE_DIR } from '../src/guide.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const HB_VERSION = readJson(path.join(import.meta.dirname, '../package.json')).version;
const local = (kind, dir, more = {}) => ({ kind, source: { type: 'local', path: dir }, ...more });
const skill = (name) => `---\nname: ${name}\ndescription: Does ${name}. Use when a test names it.\n---\n\n# ${name}\n`;
const workflow = (name, description) => `name: ${name}\n# hb:about Runs ${name}.\ndescription: ${description}\nprovider: {{provider}}\nmodel: {{model}}\neffort: {{effort}}\nnodes:\n  - id: start # hb:gate\n    # hb:about Starts.\n    bash: echo start\n`;
const writeAll = (dir, files) => { for (const [file, text] of Object.entries(files)) writeFile(path.join(dir, file), text); };
const archon = { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] };

// The harness at the bottom, kept in a bare Git repository with one commit and its tag.
function gitHarness() {
  const bare = path.join(TEST_TMP, 'core.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { stdio: 'pipe', windowsHide: true });
  const files = {
    'hornbook.json': JSON.stringify({ name: 'core', version: '1.4.0', agents: ['codex'], archon, components: {
      policy: local('policy', 'policy'), notes: local('skills', 'notes'), lint: local('skills', 'lint'), gear: local('skills', 'gear', { enabled: false }),
      'core-flows': local('workflows', 'flows'),
    } }),
    'policy/policy.md': '# Policy\n\nDo the step you are given.\n',
    'notes/core-notes/SKILL.md': skill('core-notes'),
    'lint/core-lint/SKILL.md': skill('core-lint'),
    'gear/core-gear/SKILL.md': skill('core-gear'),
    'flows/core-review/core-review.yaml': workflow('core-review', 'Reviews a change. It has one step.'),
  };
  let s = 'commit refs/heads/main\nmark :1\ncommitter t <t@t> 0 +0000\ndata 6\nv1.4.0\n';
  for (const [file, body] of Object.entries(files)) s += `M 100644 inline ${file}\ndata ${Buffer.byteLength(body)}\n${body}\n`;
  execFileSync('git', ['fast-import', '--quiet'], { cwd: bare, input: `${s}reset refs/tags/v1.4.0\nfrom :1\n\n`, stdio: 'pipe', windowsHide: true });
  return `git:${bare}@1`;
}

async function built(dir) {
  const { dir: out } = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  return { record: readJson(path.join(out, 'release.json')), guide: fs.readFileSync(path.join(out, GUIDE_DIR, 'SKILL.md'), 'utf8') };
}
const guideLine = (guide, id) => guide.split('\n').find((l) => l.startsWith(`- \`${id}\`: `));

let ref;
let film;
before(async () => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  ref = gitHarness();
  writeAll(path.join(TEST_TMP, 'film'), {
    'shots/film-shots/SKILL.md': skill('film-shots'), 'lint/film-lint/SKILL.md': skill('film-lint'),
    'flows/film-cut/film-cut.yaml': workflow('film-cut', 'Cuts a scene. It has one step.'),
  });
  writeJson(path.join(TEST_TMP, 'film/hornbook.json'), { name: 'film', version: '2.1.0', extends: ref, components: {
    shots: local('skills', 'shots'), lint: local('skills', 'lint'), gear: { enabled: true }, notes: null,
    policy: { description: 'The rules of the film work.' }, 'film-flows': local('workflows', 'flows'),
  } });
  const dir = path.join(TEST_TMP, 'my-film');
  writeAll(dir, { 'notes/my-notes/SKILL.md': skill('my-notes') });
  writeJson(path.join(dir, 'hornbook.json'), { name: 'my-film', version: '1.0.0', extends: '../film', components: {
    notes: local('skills', 'notes'), shots: { enabled: false },
  } });
  film = await built(dir);
});

test('the release names its layers, the project first, and what each one does to the components', () => {
  const none = { brings: [], replaces: [], changes: [], switchesOn: [], switchesOff: [], leavesOut: [] };
  assert.deepEqual(film.record.layers, [
    { name: 'my-film', version: '1.0.0', origin: 'project', ...none, brings: ['notes'], switchesOff: ['shots'] },
    { name: 'film', version: '2.1.0', origin: 'folder', ...none, brings: ['shots', 'film-flows'], replaces: ['lint'], changes: ['policy'], switchesOn: ['gear'], leavesOut: ['notes'] },
    { name: 'core', version: '1.4.0', origin: ref, ...none, brings: ['policy', 'notes', 'lint', 'gear', 'core-flows'] },
  ]);
});

test('hb guide names the layers and, per component, the layer whose content is used', () => {
  assert.match(guideLine(film.guide, 'lint') ?? '', /, enabled, from `film`\.$/, 'a replaced component comes from the layer that replaced it');
  assert.match(guideLine(film.guide, 'notes') ?? '', /, enabled, from this project\.$/, 'a component left out below and added again comes from the project');
  assert.match(guideLine(film.guide, 'policy'), /, from `core`\.$/, 'a component a layer only changed keeps its origin');
  assert.match(guideLine(film.guide, 'gear'), /, from `core`\.$/, 'and so does one a layer only switched on');
  assert.ok(film.guide.includes(`\`my-film\` 1.0.0 (this project), \`film\` 2.1.0 (a folder), \`core\` 1.4.0 (\`${ref}\`)`), 'the component list names the layers');
});

test('the project and folder layers hold no path of this computer', () => {
  const values = (film.record.layers ?? []).slice(0, 2).flatMap((layer) => Object.values(layer).flat());
  assert.ok(values.includes('my-film') && values.includes('film'), 'both layers are recorded');
  for (const value of values) assert.ok(!value.includes(TEST_TMP), `${value} holds no folder of this computer`);
});

test('the release names the component and the description of each workflow', () => {
  assert.deepEqual(film.record.workflows, {
    'core-review': { component: 'core-flows', description: 'Reviews a change. It has one step.' },
    'film-cut': { component: 'film-flows', description: 'Cuts a scene. It has one step.' },
  });
});

test('a folder harness without a name on the shipped harness is recorded without one, and the shipped layer has the version of hb', () => {
  writeJson(path.join(TEST_TMP, 'unnamed/hornbook.json'), { extends: 'hb:default', components: { rtk: null } });
  const dir = path.join(TEST_TMP, 'on-unnamed');
  writeJson(path.join(dir, 'hornbook.json'), { name: 'on-unnamed', version: '1.0.0', extends: '../unnamed' });
  const layers = (loadManifest(dir).layers ?? []).map(({ name, version, origin }) => ({ name, version, origin }));
  assert.deepEqual(layers, [
    { name: 'on-unnamed', version: '1.0.0', origin: 'project' },
    { name: null, version: null, origin: 'folder' },
    { name: 'default', version: HB_VERSION, origin: 'shipped' },
  ]);
});

test('a project on hb:default alone keeps its record and guide, whatever it adds or switches on itself', async () => {
  const dir = path.join(TEST_TMP, 'plain');
  writeAll(dir, { 'mine/my-skill/SKILL.md': skill('my-skill'), 'flows/my-flow/my-flow.yaml': workflow('my-flow', 'Runs my flow.') });
  // The shipped components with a source outside this repository are left out, so the build stays offline.
  writeJson(path.join(dir, 'hornbook.json'), { name: 'plain', version: '1.0.0', extends: 'hb:default', archon, components: {
    archon: null, rtk: null, pi: null, ponytail: null, egm: null, workflows: null,
    authoring: { enabled: true }, mine: local('skills', 'mine'), 'my-flows': local('workflows', 'flows'),
  } });
  const { record, guide } = await built(dir);
  assert.equal(record.components.authoring.enabled, true);
  assert.ok(record.gates['my-flow'], 'its own workflow is in the release');
  assert.ok(!('layers' in record) && !('workflows' in record), 'the record has neither field');
  assert.match(guideLine(guide, 'mine'), /^- `mine`: skills, version [\w.-]+, enabled\.$/);
  assert.doesNotMatch(guide.slice(guide.indexOf('### Components'), guide.indexOf('### Workflows')), /layer|, from /);
});
