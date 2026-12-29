// DH-1019: the project goal and the weighing rule reach every workflow step and session as the two policy.append lines
// in hornbook.json, which the builder composes into the policy core as it already does. Offline: the real manifest, goals
// file and policy component are built into a temporary folder.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { POLICY_PARTS_FILE, SESSION_CONTEXT_BUDGET, buildRelease } from '../src/build.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(file, 'utf8');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh1019-'));
process.env.HB_HOME = path.join(tmp, 'home');

const APPEND = readJson(path.join(ROOT, 'hornbook.json')).policy.append;
const GOALS = read(path.join(ROOT, 'docs/goals.md'));
const GOAL_NAMES = ['G1 Speed', 'G2 Quality that holds', 'G3 No stops', 'G4 Cheap', 'G5 Visible', 'G6 Simple to use'];
const POLICY = read(path.join(ROOT, 'components/policy/policy.md'));
const HEAD = `${POLICY.slice(0, POLICY.indexOf('## Further rules')).trimEnd()}\n`;

const component = (dir, kind) => ({ kind, source: { type: 'local', path: dir } });
const project = path.join(tmp, 'project');
writeJson(path.join(project, 'harness.json'), {
  name: 'fixture', version: '1.0.0', agents: ['claude'], policy: { append: APPEND },
  components: { core: component(path.join(ROOT, 'components/core'), 'plugin'), policy: component(path.join(ROOT, 'components/policy'), 'policy') },
});
const release = await buildRelease(project);
const core = read(path.join(release.dir, 'claude/hb-core/policy-core.md'));
const plan = readJson(path.join(release.dir, 'claude/hb-core', POLICY_PARTS_FILE));

test('criterion 1: hornbook.json carries exactly two nonempty policy.append lines under 600 bytes', () => {
  assert.ok(Array.isArray(APPEND), 'hornbook.json policy.append is an array');
  assert.equal(APPEND.length, 2);
  for (const line of APPEND) {
    assert.equal(typeof line, 'string');
    assert.ok(line.trim().length > 0);
    assert.doesNotMatch(line, /\$|\{\{|\}\}/, 'the build refuses a dollar sign or a template token');
  }
  assert.ok(Buffer.byteLength(APPEND.join('\n')) < 600, `${Buffer.byteLength(APPEND.join('\n'))} bytes`);
  assert.match(APPEND[0], /projects that use the harness bring their work to market fast, with top quality and without blocks/);
  for (const name of GOAL_NAMES) assert.ok(APPEND[0].includes(name), name);
  assert.match(APPEND[0], /docs\/goals\.md is the authoritative list to read when a tradeoff needs weighing/);
  assert.match(APPEND[1], /when shaping, building or reviewing, name which goal a tradeoff serves/);
  assert.match(APPEND[1], /a gate or check is added only where its measured value is worth its cost/);
});

test('criterion 1: the build composes both lines into the policy core between the head and the closing line, within budget', () => {
  assert.ok(core.startsWith(HEAD), 'the core starts with the policy above the Further rules heading');
  const lines = `\n${APPEND[0]}\n\n${APPEND[1]}\n`;
  assert.ok(core.startsWith(HEAD + lines), 'both goal lines follow the policy head');
  assert.match(core.slice(HEAD.length + lines.length), /^\nThe rest of the policy/, 'the closing line follows the goal lines');
  assert.ok(!core.includes('## Further rules'));
  assert.ok(Buffer.byteLength(core) <= SESSION_CONTEXT_BUDGET, `${Buffer.byteLength(core)} bytes over ${SESSION_CONTEXT_BUDGET}`);
  assert.equal(plan.omitted, 0);
  assert.equal(plan.text, core, 'the session plan delivers the whole core');
  const whole = read(path.join(release.dir, 'policy.md'));
  for (const line of APPEND) assert.ok(whole.includes(`\n${line}\n`), 'the whole policy holds the line');
});

test('criterion 2: docs/goals.md is the authoritative goals list and its numbered goals are unchanged', () => {
  assert.match(GOALS, /^\*\*The goal: projects that use the harness bring their work to market fast, with top quality and without blocks\.\*\* .*\bbest harness for the people and agents who use it\./m);
  GOAL_NAMES.forEach((name, i) => assert.match(GOALS, new RegExp(`^${i + 1}\\. \\*\\*${name}\\.\\*\\*`, 'm'), name));
});
