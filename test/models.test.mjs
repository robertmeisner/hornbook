import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';

const FIXTURE = path.join(import.meta.dirname, 'fixtures/models');
const GOLDEN = path.join(FIXTURE, 'golden');
process.env.HB_HOME = fs.mkdtempSync(path.join(TEST_TMP, 'home-'));

const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');

// A copy of the fixture project with harness.json patched and, when given, a workflow-models.yaml.
function project({ archon = {}, agents, models } = {}) {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'models-'));
  fs.cpSync(FIXTURE, dir, { recursive: true, filter: (src) => path.resolve(src) !== GOLDEN });
  const m = readJson(path.join(dir, 'harness.json'));
  Object.assign(m.archon, archon);
  if (agents) m.agents = agents;
  writeJson(path.join(dir, 'harness.json'), m);
  if (models !== undefined) writeFile(path.join(dir, 'workflow-models.yaml'), models);
  return dir;
}

const build = async (dir) => (await buildRelease(dir, { outDir: path.join(dir, 'out') })).dir;

// The files the golden copies hold: rendered workflows, identity.json with the lock fingerprint masked, release.json archon.
const outputs = (rel) => ({
  'fixture-flow.yaml': read(path.join(rel, 'archon/harness/fixture-flow/fixture-flow.yaml')),
  'fixture-bash.yaml': read(path.join(rel, 'archon/harness/fixture-bash/fixture-bash.yaml')),
  'identity.json': `${JSON.stringify({ ...readJson(path.join(rel, 'archon/harness/.shared/identity.json')), lockFingerprint: '<masked>' }, null, 2)}\n`,
  'archon.json': `${JSON.stringify(readJson(path.join(rel, 'release.json')).archon, null, 2)}\n`,
});

const PROVIDERS = { claude: { provider: 'claude', model: 'opus' }, codex: { provider: 'codex', model: 'gpt-6.1-sol' } };

test('without workflow-models.yaml the build equals the golden copies', async () => {
  for (const [name, archon] of Object.entries(PROVIDERS)) {
    const got = outputs(await build(project({ archon })));
    for (const [f, text] of Object.entries(got)) {
      const golden = path.join(GOLDEN, name, f);
      if (process.env.UPDATE_GOLDEN) writeFile(golden, text);
      assert.equal(text, read(golden), `${name}/${f}`);
    }
  }
});
