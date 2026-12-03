// DH-1421: the `# hb:about` and `# hb:lane` markers that say what a workflow and each step are for, and the build warning
// that names the parts without one.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { aboutProblems, readAbout } from '../src/workflow-about.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const described = [
  'name: mini',
  '# hb:about Turns a request into a checked change.',
  'description: Mini workflow.',
  'nodes:',
  '  - id: start # hb:gate',
  '    # hb:about Checks the release before anything runs.',
  '    bash: echo start',
  '',
  '  - id: implement',
  '    # hb:lane Drafter',
  '    # hb:about Writes the change.',
  '    depends_on: [start]',
  '    # hb:about A stray line inside the step, not directly under its id.',
  '    prompt: do it',
  '',
  '  # hb:about A stray line between steps.',
  '  #hb-jev - id: propose-jev',
  '    #hb-jev # hb:about Proposes with the jev variant.',
  '    #hb-jev bash: echo jev',
  '',
].join('\n');

test('reads markers', () => {
  assert.deepEqual(readAbout(described), {
    about: 'Turns a request into a checked change.',
    steps: {
      start: { about: 'Checks the release before anything runs.', lane: null },
      implement: { about: 'Writes the change.', lane: 'Drafter' },
      'propose-jev': { about: 'Proposes with the jev variant.', lane: null },
    },
  });
});

test('refuses', () => {
  const empty = 'name: x\nnodes:\n  - id: load\n    # hb:about   \n    bash: echo\n';
  assert.throws(() => readAbout(empty, 'x'), /x: step load has an empty # hb:about marker/);
  const twice = 'name: x\nnodes:\n  - id: load\n    # hb:about One.\n    # hb:about Two.\n    bash: echo\n';
  assert.throws(() => readAbout(twice, 'x'), /x: step load has two # hb:about markers/);
});

test('warns', () => {
  assert.deepEqual(aboutProblems('mini', described), []);
  const bare = described.replace('# hb:about Turns a request into a checked change.\n', '')
    .replace('    # hb:about Writes the change.\n', '');
  assert.deepEqual(aboutProblems('mini', bare), ['the workflow', 'step implement']);
});

test('build', async (t) => {
  const dir = path.join(TEST_TMP, 'about-build');
  writeFile(path.join(dir, 'policy/policy.md'), '# Policy\n\nDo the step you are given.\n');
  writeFile(path.join(dir, 'workflows/mini/mini.yaml'), [
    'name: mini',
    '# hb:about A fixture workflow.',
    'description: Mini workflow.',
    'provider: {{provider}}',
    'model: {{model}}',
    'effort: {{effort}}',
    'nodes:',
    '  - id: start # hb:gate',
    '    # hb:about Starts.',
    '    bash: echo start',
    '',
    '  - id: undescribed',
    '    depends_on: [start]',
    '    bash: echo work',
    '',
  ].join('\n'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'about-fixture', version: '1.0.0', agents: ['codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
      workflows: { kind: 'workflows', source: { type: 'local', path: 'workflows' } },
    },
  });
  const errors = t.mock.method(console, 'error', () => {});
  const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  assert.ok(release.dir, 'the build succeeds');
  const lines = errors.mock.calls.map((c) => c.arguments.join(' ')).filter((l) => l.includes('hb:about'));
  assert.equal(lines.length, 1, `one warning for the one workflow:\n${lines.join('\n')}`);
  assert.match(lines[0], /^hb: mini\b.*step undescribed/);
  assert.doesNotMatch(lines[0], /the workflow|step start/);
});
