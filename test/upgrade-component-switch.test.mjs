// DH-2969: hb's own 3D worlds put no file into a project, so switching them on or off changes only what release.json says
// of the component, and hb upgrade has to count that as a change. The projects are plain folders and nothing is validated.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { manifestPath, statePath } from '../src/names.mjs';
import { readActive, releasePath } from '../src/project.mjs';
import { upgrade } from '../src/upgrade.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
const root = path.resolve(import.meta.dirname, '..');
const local = (kind, folder, more) => ({ kind, source: { type: 'local', path: folder }, ...more });
const ok = () => ({ ok: true, results: [] });
const unasked = () => { throw new Error('must not validate'); };
const record = (p) => readJson(path.join(releasePath(p, readActive(p).release), 'release.json'));

// Changes the settings of one component, as hb component does.
function set(p, id, patch) {
  const manifest = readJson(manifestPath(p));
  Object.assign(manifest.components[id], patch);
  writeJson(manifestPath(p), manifest);
}

// A project with an active release that has the worlds off.
async function project(name) {
  const p = path.join(TEST_TMP, name);
  writeFile(path.join(p, 'mine/note/SKILL.md'), '---\nname: note\ndescription: Use this skill when you test.\n---\nnote\n');
  writeJson(path.join(p, 'hornbook.json'), {
    name: 'worlds', version: '1.0.0', agents: ['claude'], checks: { ok: 'node -e 0' },
    components: {
      'fun-worlds': local('worlds', path.join(root, 'components/fun-worlds'), { enabled: false }),
      mine: local('skills', 'mine'), policy: local('policy', path.join(root, 'components/policy')),
    },
  });
  assert.equal((await upgrade(p, { bump: 'patch', validate: ok })).release, 'worlds-1.0.1');
  return p;
}

async function nothingNewer(p) {
  const { release } = readActive(p);
  const again = await upgrade(p, { validate: unasked });
  assert.equal(again.upToDate, true);
  assert.equal(readActive(p).release, release);
}

for (const locked of [false, true]) {
  test(`switching the worlds on and off each activates a new release, and then nothing is newer${locked ? ', with --locked' : ''}`, async () => {
    const p = await project(`switch-${locked}`), { content } = record(p);
    await nothingNewer(p);
    for (const [enabled, word, id] of [[true, 'on', 'worlds-1.0.2'], [false, 'off', 'worlds-1.0.3']]) {
      set(p, 'fun-worlds', { enabled });
      const result = await upgrade(p, { bump: 'patch', locked, validate: ok });
      assert.equal(result.upToDate, undefined, `switched ${word}: ${result.message}`);
      assert.equal(result.activated, true);
      assert.equal(readActive(p).release, id);
      assert.equal(record(p).components['fun-worlds'].enabled, enabled);
      assert.equal(record(p).content, content, 'no file of the release differs');
      assert.ok(result.message.startsWith(`The component fun-worlds was switched ${word} since the active release. `), result.message);
      await nothingNewer(p);
    }
  });
}

test('a switched component is named also when files of the release differ, and an edited one is not', async () => {
  const p = await project('files');
  const upgraded = async () => (await upgrade(p, { bump: 'patch', validate: ok })).message;
  const { content } = record(p);
  set(p, 'mine', { enabled: false });
  assert.match(await upgraded(), /^The component mine was switched off since the active release\. worlds-1\.0\.2 is active\./);
  assert.notEqual(record(p).content, content, 'files of the release differ');
  set(p, 'mine', { enabled: true });
  set(p, 'fun-worlds', { enabled: true });
  assert.match(await upgraded(), /^The component fun-worlds was switched on since the active release\. The component mine was switched on since the active release\. worlds-1\.0\.3 is active\./);
  fs.appendFileSync(path.join(p, 'mine/note/SKILL.md'), 'more\n');
  assert.match(await upgraded(), /^worlds-1\.0\.4 is active\./);
  await nothingNewer(p);
});

test('a text of a component, and whether its skill may be the person\'s own copy, count as a change too', async () => {
  const p = await project('settings');
  for (const [patch, read] of [[{ description: 'Notes of this project.' }, (r) => r.components.mine.description], [{ reuse: 'user-if-identical' }, (r) => r.skills.note.reuse]]) {
    const before = read(record(p));
    set(p, 'mine', patch);
    const result = await upgrade(p, { bump: 'patch', validate: ok });
    assert.equal(result.activated, true, result.message);
    assert.match(result.message, /^The component mine was changed in its settings since the active release\. /);
    assert.notEqual(read(record(p)), before);
    await nothingNewer(p);
  }
});

test('a release left by a failed upgrade is built again when only the worlds were switched since', async () => {
  const p = await project('left');
  fs.appendFileSync(path.join(p, 'mine/note/SKILL.md'), 'more\n');
  const failed = await upgrade(p, { bump: 'patch', validate: () => ({ ok: false, results: [{ name: 'x', ok: false, detail: 'y' }] }) });
  assert.equal(failed.activated, false);
  assert.ok(fs.existsSync(statePath(p, 'build', 'worlds-1.0.2')));
  set(p, 'fun-worlds', { enabled: true });
  assert.equal((await upgrade(p, { bump: 'patch', validate: ok })).release, 'worlds-1.0.2');
  assert.equal(record(p).components['fun-worlds'].enabled, true);
  await nothingNewer(p);
});
