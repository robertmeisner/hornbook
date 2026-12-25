// DH-1391: a component may carry a short description, a rationale and its potential effect. The manifest refuses a
// value that is not a nonblank string, the build copies the texts into the release record, and the shipped default
// profile gives all three to every component it ships.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');
const FIELDS = ['description', 'rationale', 'effect'];
const INFO = { description: 'A sample plugin.', rationale: 'It shows the texts.', effect: 'Without it nothing is shown.' };

// A project with a local plugin and the shipped policy; `sample` gets the given extra fields.
function project(name, sample = {}) {
  const dir = path.join(TEST_TMP, name);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'info', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' },
    components: {
      sample: { kind: 'plugin', source: { type: 'local', path: 'plugin' }, ...sample },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    },
  });
  writeJson(path.join(dir, 'plugin/.claude-plugin/plugin.json'), { name: 'sample', version: '1.0.0' });
  writeFile(path.join(dir, 'plugin/README.md'), 'sample plugin\n');
  return dir;
}

test('manifest case: a description, rationale or effect that is not a nonblank string is refused, naming the component and the field', () => {
  assert.throws(() => loadManifest(project('number', { description: 7 })), /^Error: harness\.json: sample: description must be a nonblank string$/);
  assert.throws(() => loadManifest(project('blank', { effect: '  ' })), /^Error: harness\.json: sample: effect must be a nonblank string$/);
  assert.equal(loadManifest(project('texts', INFO)).components.sample.rationale, INFO.rationale);
  assert.doesNotThrow(() => loadManifest(project('none')));
});

test('build case: the release record carries the three texts of a component that has them, and no such key for one without', async () => {
  const dir = project('build', INFO);
  const { dir: release } = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const { components } = readJson(path.join(release, 'release.json'));
  for (const f of FIELDS) assert.equal(components.sample[f], INFO[f], f);
  for (const f of FIELDS) assert.equal(Object.hasOwn(components.policy, f), false, `policy has no ${f}`);
});

test('shipped text case: every component of the default profile carries the three texts as nonblank single-line strings of at most 300 characters', () => {
  const { components } = readJson(path.join(root, 'profiles/default/hornbook.json'));
  assert.equal(Object.keys(components).length, 14);
  for (const [id, c] of Object.entries(components)) {
    for (const f of FIELDS) {
      const v = c[f];
      assert.ok(typeof v === 'string' && v.trim() && !/\n/.test(v) && v.length <= 300, `${id}.${f} is a nonblank single line of at most 300 characters: ${JSON.stringify(v)}`);
    }
  }
});
