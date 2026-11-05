import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const components = (c) => path.join(repoRoot, 'components', c);
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');

const POLICY_LINE = '- Workflow routing: outside a workflow node, do project work with an installed workflow that fits it: refine a task with harness-groom; write or change code, tests or docs through a claimed task and harness-task; weigh findings with harness-adjudicate; integrate with harness-integrate where installed, otherwise by hb-delivery stage 9; release with harness-release where installed, otherwise with `hb upgrade`. When none fits, create or change one through a backlog task delivered with harness-task. Where harness-groom or harness-task is missing, follow hb-delivery by hand until a release installs them. hb-delivery lists the work that needs no workflow. A workflow node never starts a workflow.';

const ROUTING_STRINGS = [
  'hb run harness-groom --task <id>',
  'hb run harness-task --task <id>',
  'hb run harness-adjudicate --task <id>',
  'record <id> adjudication',
  'harness-integrate',
  'stage 9',
  'harness-release',
  'hb upgrade',
  '.archon/workflows/harness/',
  '.shared',
  'hb task new',
  'hb task claim <id>',
  'components/workflows/',
  'hb component add <id> workflows --local <dir>',
  'hb:default',
  'hb component set workflows source',
  'harness-groom or harness-task is missing',
  'needs no workflow',
  'native subagent',
  'hb task save',
  'recheck',
  'heartbeat',
  'never starts a workflow',
  'does not check which workflow',
];

function builder() {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-wr-'));
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: components('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: components('policy') } },
      delivery: { kind: 'plugin', source: { type: 'local', path: components('delivery') }, codexSkills: ['hb-delivery'] },
    },
  });
  return dir;
}

let built;
test.before(async () => {
  const dir = builder();
  built = await buildRelease(dir, { outDir: fs.mkdtempSync(path.join(TEST_TMP, 'hb-wr-out-')) });
});

const occurrences = (text) => text.split('\n').filter((line) => line === POLICY_LINE).length;

function routingSection(file) {
  const text = read(file);
  const start = text.indexOf('## Which workflow does each job');
  assert.ok(start >= 0, `${file} has the "## Which workflow does each job" section`);
  const lines = text.slice(start).split('\n');
  const end = lines.findIndex((line, i) => i > 0 && line.startsWith('## '));
  const body = (end === -1 ? lines : lines.slice(0, end)).join('\n');
  assert.ok(body.length > '## Which workflow does each job'.length, `${file} has content in the routing section`);
  return { body, next: end === -1 ? null : lines[end] };
}

test('the built policy carries the workflow routing line exactly once', () => {
  for (const file of ['policy.md', 'claude/hb-core/policy.md']) {
    const lines = read(path.join(built.dir, file)).split('\n');
    assert.equal(occurrences(lines.join('\n')), 1, `${file} carries the routing line once`);
    const at = lines.indexOf(POLICY_LINE);
    assert.ok(at > 0 && lines[at - 1].startsWith('- Orchestration:'), `${file} places the routing line directly after Orchestration:`);
    assert.ok(POLICY_LINE.length <= 700, `${file} routing line is at most 700 characters`);
  }
});

test('both shipped copies of hb-delivery describe which workflow does each job', () => {
  for (const file of ['claude/hb-delivery/skills/hb-delivery/SKILL.md', 'skills/hb-delivery/SKILL.md']) {
    const { body, next } = routingSection(path.join(built.dir, file));
    assert.equal(next, '## Rules that do not bend', `${file} places the routing section directly before "## Rules that do not bend"`);
    const missing = ROUTING_STRINGS.filter((s) => !body.includes(s));
    assert.deepEqual(missing, [], `${file} routing section is missing: ${missing.join(', ')}`);
  }
});

test('the guide explains the routing and the README links to it', () => {
  assert.ok(read(path.join(repoRoot, 'docs/guide.md')).includes('### Which workflow for which job'));
  assert.ok(read(path.join(repoRoot, 'README.md')).includes('docs/guide.md#which-workflow-for-which-job'));
});
