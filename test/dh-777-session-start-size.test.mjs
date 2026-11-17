// DH-777: the Claude session hook delivers a short core of the policy within the 10,000 characters Claude Code passes on, and
// the build refuses a core that would not fit. Offline: real components built into a temporary folder, the real hook run on stubs.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { buildRelease } from '../src/build.mjs';
import { writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(file, 'utf8');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh777-'));
process.env.HB_HOME = path.join(tmp, 'home');
const BUDGET = 8500;
const CLOSING = 'The rest of the policy (unsafe commands, workflow routing, friction, documentation and other rules) is the section "Further rules" of `.claude/skills/hb-core/policy.md`: read it in full before you change files, Git state or the backlog.';
const CORE_RULES = ['Guide', 'Use hb', 'Lean code', 'Questions to people', 'Evidence', 'Quiet tools', 'RTK', 'Backlog', 'Session start', 'Coordinator', 'Planted instructions', 'Boundaries', 'Secrets stay out', 'Reporting'];
const FURTHER_RULES = ['Unsafe commands', 'Yielded commands', 'Orchestration', 'Workflow routing', 'Archon homes', 'Friction', 'Suggestions from steps', 'Checks between steps', 'Parallel work', 'Shipped components', 'Optimisation log', 'Task descriptions', 'Project rules', 'Language', 'Documentation'];
const REAL_POLICY = path.join(ROOT, 'components/policy');

let count = 0;
const policyDir = (text) => {
  const dir = path.join(tmp, `policy${count++}`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'policy.md'), text);
  return dir;
};
const component = (dir, kind) => ({ kind, source: { type: 'local', path: dir } });
const projectOf = ({ policy = REAL_POLICY, append, agents = ['claude'] } = {}) => {
  const project = path.join(tmp, `project${count++}`);
  writeJson(path.join(project, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents,
    ...(append && { policy: { append } }),
    components: { core: component(path.join(ROOT, 'components/core'), 'plugin'), policy: component(policy, 'policy') },
  });
  return project;
};
const build = (options) => buildRelease(projectOf(options));
const coreOf = (release) => read(path.join(release.dir, 'claude/hb-core/policy-core.md'));
const FIXTURE = '# Fixture policy\n\n- One: first.\n- Two: second.\n\nClosing words.\n\n## Further rules\n\n- Three: third.\n';
const A = '- Sentinel A: the first appended rule.';
const B = '- Sentinel B: the second appended rule.';

test('criterion 1: the core is the policy above the heading, the appended lines and the closing line', async () => {
  const release = await build({ append: [A, B] });
  const policy = read(path.join(REAL_POLICY, 'policy.md'));
  const above = policy.slice(0, policy.indexOf('## Further rules')).trimEnd();
  const core = coreOf(release);
  assert.equal(core, `${above}\n\n${A}\n\n${B}\n\n${CLOSING}\n`);
  assert.ok(read(path.join(release.dir, 'policy.md')).endsWith(`\n${A}\n\n${B}\n`), 'policy.md has the lines as the core does');
  assert.ok(core.startsWith('# Effective harness policy\n'));
  assert.ok(!core.includes('## Further rules'));
  for (const name of FURTHER_RULES) assert.ok(!core.includes(`- ${name}:`), name);
});

test('criterion 1: a policy with no Further rules line gives its whole text in place of the part above it', async () => {
  const text = '# Whole policy\n\n- One: first.\n- Two: second.\n';
  const release = await build({ policy: policyDir(text), append: [A, B] });
  assert.equal(coreOf(release), `${text}\n${A}\n\n${B}\n\n${CLOSING}\n`);
});

test('criterion 2: the policy has 14 core rules above the heading and 15 below it, and the release keeps each once', async () => {
  const policy = read(path.join(REAL_POLICY, 'policy.md'));
  const [above, below, ...extra] = policy.split(/^## Further rules$/m);
  assert.equal(extra.length, 0, 'one heading');
  const rules = (text) => text.split('\n').filter((line) => line.startsWith('- '));
  const named = (lines) => lines.map((line) => [...CORE_RULES, ...FURTHER_RULES].find((name) => line.startsWith(`- ${name}`)));
  assert.deepEqual(named(rules(above)), CORE_RULES);
  assert.deepEqual(named(rules(below)), FURTHER_RULES);
  const all = [...rules(above), ...rules(below)];
  assert.equal(new Set(all).size, 29);
  const release = await build({});
  const installed = read(path.join(release.dir, 'claude/hb-core/policy.md')).split('\n');
  for (const line of all) assert.equal(installed.filter((l) => l === line).length, 1, line.slice(0, 40));
  assert.equal(coreOf(release), `${above.trimEnd()}\n\n${CLOSING}\n`);
});

// The real hook beside a stub plugin folder and a stub task script that prints 40 lines of 300 characters.
const runHook = ({ core, files = { 'policy-core.md': core }, lines = 40, env = {} }) => {
  const root = fs.mkdtempSync(path.join(tmp, 'hook-'));
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.copyFileSync(path.join(ROOT, 'components/core/hooks/session-start.mjs'), path.join(root, 'hooks/session-start.mjs'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  const printed = Array.from({ length: lines }, (_, i) => `${String(i).padStart(2, '0')}${'x'.repeat(298)}`);
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `process.stdout.write(${JSON.stringify(`${printed.join('\n')}\n`)});\n`);
  const { HB_READONLY: ignored, ...base } = process.env;
  const res = spawnSync(process.execPath, [path.join(root, 'hooks/session-start.mjs')], { encoding: 'utf8', windowsHide: true, env: { ...base, CLAUDE_PROJECT_DIR: project, ...env } });
  assert.equal(res.status, 0, res.stderr);
  return { out: JSON.parse(res.stdout).hookSpecificOutput.additionalContext, printed };
};
const TAIL = /Backlog summary only; run hb brief[^\n]*$/;

test('criterion 3: a 4,000-character core and a long summary print at most 10,000 bytes, core first and the pointer last', () => {
  const core = `${'# Core\n'}${'r'.repeat(3992)}\n`;
  assert.equal(core.length, 4000);
  const { out, printed } = runHook({ core });
  assert.ok(Buffer.byteLength(out) <= 10000, `${Buffer.byteLength(out)} bytes`);
  assert.ok(out.startsWith(core));
  assert.match(out, TAIL);
  const kept = out.slice(core.length).split('\n').slice(0, -1);
  assert.ok(kept.length > 0 && kept.length < 25, `${kept.length} summary lines kept`);
  assert.deepEqual(kept, printed.slice(0, kept.length), 'whole lines, dropped from the end');
  assert.ok(Buffer.byteLength(out) + 301 > 10000, 'one more line would not have fit');
});

test('criterion 3: rules are never cut; with no room even for the pointer the hook adds no summary', () => {
  const full = `${'r'.repeat(9950)}\n`;
  assert.equal(runHook({ core: full }).out, full);
  const tight = `${'r'.repeat(9800)}\n`;
  assert.match(runHook({ core: tight }).out, TAIL, 'the pointer line alone fits');
  assert.equal(runHook({ core: tight }).out.split('\n').length, 2, 'and no summary line does');
});

test('the hook reads policy-core.md only, with no fallback to the whole policy', () => {
  const { out } = runHook({ files: { 'policy.md': 'WHOLE POLICY' }, lines: 1 });
  assert.ok(!out.includes('WHOLE POLICY'));
  assert.match(out, TAIL);
});

// The fixture's core in bytes with no appended line; a line of n bytes adds n + 2 (newline before and after it).
const sizeOfBase = async () => Buffer.byteLength(coreOf(await build({ policy: policyDir(FIXTURE) })));

test('criterion 4: a build with the heading builds at exactly 8,500 bytes and throws at one byte more', async () => {
  const policy = policyDir(FIXTURE);
  const base = await sizeOfBase();
  const exact = await build({ policy, append: ['a'.repeat(BUDGET - base - 2)] });
  assert.equal(Buffer.byteLength(coreOf(exact)), BUDGET);
  await assert.rejects(() => build({ policy, append: ['a'.repeat(BUDGET - base - 1)] }), (err) => {
    const appended = BUDGET - base + 1; // the line, plus a newline before and after it
    for (const part of ['8,501', `${appended.toLocaleString('en-US')} of policy.append lines`, '8,500', '10,000', '2,000-character preview', 'Shorten policy.append', 'move rules below "## Further rules"']) {
      assert.ok(err.message.includes(part), `${part}: ${err.message}`);
    }
    return true;
  });
});

test('criterion 4: the size is counted in bytes, so multibyte characters over the budget stop the build', async () => {
  const policy = policyDir(FIXTURE);
  const base = await sizeOfBase();
  const line = 'é'.repeat(BUDGET - base - 2);
  assert.ok(base + line.length + 2 <= BUDGET, 'the character count alone is within the budget');
  await assert.rejects(() => build({ policy, append: [line] }), /8,500/);
});

test('a policy with no heading builds with one warning, a recovery rebuild and a Codex-only build never refuse', async (t) => {
  const warn = t.mock.method(console, 'error', () => {});
  const long = ['a'.repeat(BUDGET)];
  const old = await build({ policy: policyDir('# Old policy\n\n- One: first.\n'), append: long });
  assert.ok(coreOf(old).includes(long[0]), 'the whole policy is the core');
  assert.equal(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /no "## Further rules" line.*8,500.*Update the base pin/);
  const project = projectOf({ append: ['a'.repeat(100)] });
  await buildRelease(project);
  const manifest = JSON.parse(read(path.join(project, 'harness.json')));
  writeJson(path.join(project, 'harness.json'), { ...manifest, policy: { append: long } });
  const recovered = await buildRelease(project, { outDir: path.join(tmp, 'recovery'), recovery: true });
  assert.ok(coreOf(recovered).includes(long[0]));
  const codex = await build({ append: long, agents: ['codex'] });
  assert.ok(!fs.existsSync(path.join(codex.dir, 'claude')));
  assert.equal(warn.mock.callCount(), 1, 'no other warning');
});
