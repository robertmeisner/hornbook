// DH-2227: workflows a pinned git base supplies, which the project cannot edit, are summed up in one `# hb:about` line per
// base, while the project's own workflow keeps its per-workflow warning. The base is a local bare repository.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test, { before } from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeFile, writeJson } from '../src/util.mjs';

const json = (data) => `${JSON.stringify(data, null, 2)}\n`;
const workflow = (name, about) => [
  `name: ${name}`,
  ...(about ? [`# hb:about ${about}`] : []),
  `description: ${name} workflow.`,
  'provider: {{provider}}',
  'model: {{model}}',
  'effort: {{effort}}',
  'nodes:',
  '  - id: start # hb:gate',
  ...(about ? ['    # hb:about Starts.'] : []),
  '    bash: echo start',
  '',
  '  - id: undescribed',
  '    depends_on: [start]',
  '    bash: echo work',
  '',
].join('\n');

// One fast-import stream writes the base's one commit and its v1.0.0 tag.
function base() {
  const bare = path.join(TEST_TMP, 'base.git');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { stdio: 'pipe', windowsHide: true });
  const files = {
    'harness.json': json({ name: 'base', version: '1.0.0', components: { workflows: { kind: 'workflows', source: { type: 'local', path: 'workflows' } } } }),
    'workflows/alpha/alpha.yaml': workflow('alpha'),
    'workflows/beta/beta.yaml': workflow('beta'),
  };
  let s = 'commit refs/heads/main\nmark :1\ncommitter t <t@t> 0 +0000\ndata 6\nv1.0.0\n';
  for (const [file, body] of Object.entries(files)) s += `M 100644 inline ${file}\ndata ${Buffer.byteLength(body)}\n${body}\n`;
  execFileSync('git', ['fast-import', '--quiet'], { cwd: bare, input: `${s}reset refs/tags/v1.0.0\nfrom :1\n\n`, stdio: 'pipe', windowsHide: true });
  return bare;
}

let ref;
let lines;
before(async () => {
  process.env.HB_HOME = path.join(TEST_TMP, 'home');
  ref = `git:${base()}@1`;
  const dir = path.join(TEST_TMP, 'project');
  writeFile(path.join(dir, 'policy/policy.md'), '# Policy\n\nDo the step you are given.\n');
  writeFile(path.join(dir, 'own/mine/mine.yaml'), workflow('mine', 'A project workflow.'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', extends: ref, agents: ['codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    components: {
      policy: { kind: 'policy', source: { type: 'local', path: 'policy' } },
      own: { kind: 'workflows', source: { type: 'local', path: 'own' } },
    },
  });
  const calls = [];
  const original = console.error;
  console.error = (...args) => calls.push(args.join(' '));
  try {
    const release = await buildRelease(dir, { outDir: path.join(dir, 'out') });
    assert.ok(release.dir, 'the build succeeds');
  } finally {
    console.error = original;
  }
  lines = calls.filter((l) => l.includes('hb:about'));
});

test('the pinned base is summed up in one line naming its reference, version and workflows', () => {
  const baseLines = lines.filter((l) => l.includes(ref));
  assert.equal(baseLines.length, 1, `one line for the base:\n${lines.join('\n')}`);
  assert.equal(baseLines[0], `hb: 2 workflows of the pinned base ${ref} (1.0.0) have no # hb:about lines (alpha, beta); a newer pin of that base may have them.`);
  assert.deepEqual(lines.filter((l) => /^hb: (alpha|beta) has no/.test(l)), [], 'no per-workflow line for base workflows');
});

test("the project's own workflow keeps its per-workflow warning", () => {
  assert.deepEqual(lines.filter((l) => l.startsWith('hb: mine ')), [
    'hb: mine has no # hb:about line for step undescribed; the hb-archon skill says how to write one.',
  ]);
});
