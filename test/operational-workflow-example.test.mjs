// DH-2391: the worked example on docs/guide/operational-workflows.md is a workflow hb's own build accepts, built the way
// the page says: in a workflows component of the project's own, beside the shipped one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { readJson, writeFile, writeJson } from '../src/util.mjs';
import { readAbout } from '../src/workflow-about.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { skillsComponent } from './skill-fixtures.mjs';
import { OFFLINE_COMPONENTS } from './offline-components.mjs';

const PAGE = path.resolve(import.meta.dirname, '../docs/guide/operational-workflows.md');

test('the example on the operational workflows page builds into a release as a project workflow', async (t) => {
  const page = fs.readFileSync(PAGE, 'utf8').replace(/\r\n/g, '\n');
  const example = page.match(/\n```yaml\n([\s\S]*?)\n```\n/)?.[1];
  assert.ok(example, 'the page holds a yaml example');
  const name = example.match(/^name: (\S+)$/m)?.[1];
  assert.ok(name, 'the example names its workflow');
  assert.match(example, /# hb:gate/, 'the example marks a gate');
  assert.doesNotMatch(example, /^\s+(prompt|loop|command):/m, 'the example is bash-only');

  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-ops-workflow-'));
  t.after(() => removeFolder(dir));
  writeFile(path.join(dir, 'harness/ops-workflows', name, `${name}.yaml`), `${example}\n`);
  // The skills the removed ponytail component would ship, as local stand-ins, for the rules the shipped workflows inline.
  const standIns = skillsComponent(path.join(dir, 'skill-stand-ins'), ['ponytail']);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', extends: 'hb:default',
    components: {
      ...OFFLINE_COMPONENTS, workflows: { shared: {} }, 'skill-stand-ins': standIns,
      'ops-workflows': { kind: 'workflows', source: { type: 'local', path: 'harness/ops-workflows' } },
    },
  });
  const errors = t.mock.method(console, 'error', () => {});
  const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });

  const built = path.join(release.dir, 'archon/hornbook', name, `${name}.yaml`);
  assert.ok(fs.existsSync(built), `the release holds ${name}`);
  const text = fs.readFileSync(built, 'utf8');
  assert.doesNotMatch(text, /\{\{/, 'the build replaced every token');
  const { gates } = readJson(path.join(release.dir, 'release.json'));
  assert.ok(gates[name]?.length > 0, 'the release declares the example gates');
  assert.ok(gates['hornbook-task']?.length > 0, 'the shipped workflows stay beside it');
  // Every step says what it does, so hb ui can show it and the build warns about nothing in it.
  const about = readAbout(text, name);
  assert.ok(about.about, 'the workflow says what it is for');
  for (const [id, step] of Object.entries(about.steps)) assert.ok(step.about, `step ${id} says what it does`);
  const warned = errors.mock.calls.map((c) => c.arguments.join(' ')).filter((l) => l.includes(name));
  assert.deepEqual(warned, [], 'the build warns about nothing in the example');
});
