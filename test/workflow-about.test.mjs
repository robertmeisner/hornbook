// DH-1421: the `# hb:about` and `# hb:lane` markers that say what a workflow and each step are for, and the build warning
// that names the parts without one.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease, expandRounds } from '../src/build.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { applyModels, parseModels, resolveModels } from '../src/models.mjs';
import { aboutProblems, readAbout } from '../src/workflow-about.mjs';
import { parseDefinition } from '../src/workflow-definitions.mjs';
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

// DH-2242 (issue 268): markers at the dash's indent pass the check and must survive the model lines the build adds.
test('model lines go below markers at the dash indent', () => {
  const text = 'name: demo\n# hb:about Demo.\nnodes:\n  - id: think\n  # hb:about Thinks about the question.\n  # hb:lane Thinker\n    prompt: think\n';
  assert.deepEqual(aboutProblems('demo', text), []);
  const built = applyModels(text, { think: { provider: 'claude', model: 'opus', effort: 'high' } }, 'claude');
  assert.deepEqual(readAbout(built, 'demo').steps.think, { about: 'Thinks about the question.', lane: 'Thinker' });
  assert.match(built, /# hb:lane Thinker\n {4}provider: claude\n/);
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
    '  - id: think',
    '  # hb:about Thinks about the question.',
    '  # hb:lane Thinker',
    '    depends_on: [start]',
    '    context: fresh',
    '    prompt: think',
    '',
  ].join('\n'));
  // Without a mapping the build skips applyModels; with one it gives `think` its model lines.
  writeFile(path.join(dir, 'workflow-models.yaml'), 'default: codex/m\n');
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
  assert.doesNotMatch(lines[0], /the workflow|step start|step think/);
  const flow = parseDefinition(fs.readFileSync(path.join(release.dir, 'archon/hornbook/mini/mini.yaml'), 'utf8'), 'mini');
  const think = flow.nodes.find((n) => n.id === 'think');
  assert.equal(think.model, 'm', 'the build gave the step its model');
  assert.deepEqual([think.about, think.lane], ['Thinks about the question.', 'Thinker']);
});

// DH-1486: the build writes model lines and round wiring after a step's leading comments, so the markers survive.
test('built release keeps descriptions', () => {
  const root = path.resolve(import.meta.dirname, '..');
  const manifest = loadManifest(root);
  const dir = path.join(root, 'components/workflows');
  const sources = Object.fromEntries(fs.readdirSync(dir).filter((w) => fs.existsSync(path.join(dir, w, `${w}.yaml`)))
    .map((w) => [w, fs.readFileSync(path.join(dir, w, `${w}.yaml`), 'utf8').replace(/\r\n/g, '\n')]));
  assert.ok(sources['hornbook-task'], 'the shipped workflows are read');
  for (const [provider, pick] of [['claude', 'claude/opus'], ['codex', 'codex/m'], ['pi', 'pi/openai/m']]) {
    for (const jev of [true, false]) {
      // The variant render the build does before applyModels.
      const rendered = Object.fromEntries(Object.entries(sources).map(([w, text]) => [w, text.split('\n')
        .filter((l) => !(jev ? /^[ \t]*#hb-nojev\b/.test(l) : /^[ \t]*#hb-jev\b/.test(l)))
        .map((l) => l.replace(/^([ \t]*)#hb-(?:jev|nojev)\b[ \t]+/, '$1')).join('\n')]));
      const models = resolveModels(parseModels(`default: ${pick}\n`, 'workflow-models.yaml'), rendered, manifest.archon, [provider]);
      for (const [w, text] of Object.entries(rendered)) {
        const source = readAbout(text, w);
        const built = readAbout(expandRounds(applyModels(text, models[w] ?? {}, provider), w), w);
        const at = `${w} on ${provider}${jev ? ' (jev)' : ''}`;
        assert.equal(built.about, source.about, at);
        for (const [id, got] of Object.entries(built.steps)) {
          const round = id.replace(/-(?:fresh-)?r\d+$/, '');
          const logical = round in source.steps ? round : round.replace(/-check$/, '');
          assert.ok(logical in source.steps, `${at}: built step ${id} has a source step`);
          assert.deepEqual(got, source.steps[logical], `${at}: step ${id}`);
        }
      }
    }
  }
});
