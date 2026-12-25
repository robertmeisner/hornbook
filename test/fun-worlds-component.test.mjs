// DH-2895: the 3D worlds of Fun mode are a component that is off until a project switches it on. Nothing of it is copied
// into a project: the release only records that it is on, and the panel serves the files of its own hb.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { readJson, walk, writeJson } from '../src/util.mjs';

const root = path.resolve(import.meta.dirname, '..');

// A project with the shipped policy and the worlds, as `more` sets them.
function project(name, more) {
  const dir = path.join(TEST_TMP, name);
  writeJson(path.join(dir, 'hornbook.json'), {
    name: 'worlds', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' },
    components: {
      'fun-worlds': { kind: 'worlds', source: { type: 'local', path: path.join(root, 'components/fun-worlds') }, ...more },
      policy: { kind: 'policy', source: { type: 'local', path: path.join(root, 'components/policy') } },
    },
  });
  return dir;
}
const built = async (dir, out) => (await buildRelease(dir, { outDir: path.join(dir, out) })).dir;

test('the default profile offers the worlds and leaves them off', () => {
  const own = readJson(path.join(root, 'profiles/default/hornbook.json')).components['fun-worlds'];
  assert.equal(own?.kind, 'worlds');
  assert.equal(own.enabled, false);
  assert.equal(path.resolve(root, 'profiles/default', own.source.path), path.join(root, 'components/fun-worlds'));
});

test('switched on, the release records it and holds no file of it; switched off again, the record says so', async () => {
  const dir = project('switch', { enabled: true });
  assert.equal(loadManifest(dir).components['fun-worlds'].enabled, true);
  const on = await built(dir, 'on');
  const record = readJson(path.join(on, 'release.json')).components['fun-worlds'];
  assert.equal(record.kind, 'worlds');
  assert.equal(record.enabled, true);
  // The guide has a page about worlds; it comes with every release and is no file of the component.
  assert.deepEqual([...walk(on)].filter((file) => !file.startsWith('skills/hb-guide/') && /three|frame\.html|STATE\.md|_template|fun-worlds/.test(file)), []);

  project('switch', { enabled: false });
  assert.equal(readJson(path.join(await built(dir, 'off'), 'release.json')).components['fun-worlds'].enabled, false);
});

test('a kind nobody knows is refused as before', () => {
  assert.throws(() => loadManifest(project('unknown', { kind: 'planets' })), /fun-worlds: unknown kind planets/);
});
