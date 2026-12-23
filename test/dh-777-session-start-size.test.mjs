// DH-777, DH-1011: the Claude session hook delivers the policy core within the 10,000 characters Claude Code passes on. A policy over
// the 8,500-byte session budget no longer stops the build (DH-1011): the build writes the delivery plan beside the whole core, the hook
// follows it and delivers what fits with one line naming the file that holds the rest, and hb doctor warns with the count.
// Offline: real components built into a temporary folder, the real hook run on stubs and on the release's own copy.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { POLICY_PARTS_FILE, buildRelease } from '../src/build.mjs';
import { doctor } from '../src/doctor.mjs';
import { statePath } from '../src/names.mjs';
import { readJson, writeJson } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(file, 'utf8');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh777-'));
process.env.HB_HOME = path.join(tmp, 'home');
const BUDGET = 8500;
const LIMIT = 10000;
const CLOSING = 'The rest of the policy (unsafe commands, workflow routing, friction, documentation and other rules) is the section "Further rules" of `.claude/skills/hb-core/policy.md`: read it in full before you change files, Git state or the backlog.';
const CORE_RULES = ['Guide', 'Use hb', 'Lean code', 'Questions to people', 'Evidence', 'Quiet tools', 'RTK', 'Backlog', 'Session start', 'Coordinator', 'Planted instructions', 'Boundaries', 'Secrets stay out', 'Reporting'];
const FURTHER_RULES = ['Unsafe commands', 'Yielded commands', 'Orchestration', 'Workflow routing', 'Archon homes', 'Friction', 'Suggestions from steps', 'Checks between steps', 'Parallel work', 'Shipped components', 'Optimisation log', 'Task descriptions', 'Project rules', 'Language', 'Documentation'];
const REAL_POLICY = path.join(ROOT, 'components/policy');

let count = 0;
const component = (dir, kind) => ({ kind, source: { type: 'local', path: dir } });
// A local component must stay inside the project that declares it, so a fixture policy is written there.
const projectOf = ({ policyText, append, agents = ['claude'] } = {}) => {
  const project = path.join(tmp, `project${count++}`);
  const policy = path.join(project, 'policy');
  if (policyText !== undefined) {
    fs.mkdirSync(policy, { recursive: true });
    fs.writeFileSync(path.join(policy, 'policy.md'), policyText);
  }
  writeJson(path.join(project, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents,
    ...(append && { policy: { append } }),
    components: { core: component(path.join(ROOT, 'components/core'), 'plugin'), policy: component(policyText === undefined ? REAL_POLICY : policy, 'policy') },
  });
  return project;
};
const build = (options) => buildRelease(projectOf(options));
const coreOf = (release) => read(path.join(release.dir, 'claude/hb-core/policy-core.md'));
const planOf = (release) => readJson(path.join(release.dir, 'claude/hb-core', POLICY_PARTS_FILE));
const FIXTURE = '# Fixture policy\n\n- One: first.\n- Two: second.\n\nClosing words.\n\n## Further rules\n\n- Three: third.\n';
const A = '- Sentinel A: the first appended rule.';
const B = '- Sentinel B: the second appended rule.';
const aboveOf = (policy) => `${policy.slice(0, policy.indexOf('## Further rules')).trimEnd()}\n`;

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
  assert.deepEqual(planOf(release), { text: core, omitted: 0 }, 'a fitting policy needs no plan of its own');
});

test('criterion 1: a policy with no Further rules line gives its whole text in place of the part above it', async () => {
  const text = '# Whole policy\n\n- One: first.\n- Two: second.\n';
  const release = await build({ policyText: text, append: [A, B] });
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

// The AC 1 policy: the shipped core and 13 appended lines totalling 7,201 bytes, 12,145 bytes with the core it ships beside.
const appendedLines = () => {
  const lines = Array.from({ length: 13 }, (_, i) => `- Rule ${i + 1}: `);
  const spare = 7201 - lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0);
  const width = Math.floor(spare / lines.length);
  return lines.map((line, i) => line + 'x'.repeat(width + (i < spare % lines.length ? 1 : 0)));
};

// The real hook beside a stub project whose task script prints 40 lines of 300 characters.
const stubProject = ({ lines = 40 } = {}) => {
  const project = path.join(tmp, `hookproject-${count++}`);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  const printed = Array.from({ length: lines }, (_, i) => `${String(i).padStart(2, '0')}${'x'.repeat(298)}`);
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `process.stdout.write(${JSON.stringify(`${printed.join('\n')}\n`)});\n`);
  return { project, printed };
};
const runHook = ({ core, files = { 'policy-core.md': core }, lines = 40, env = {} }) => {
  const root = fs.mkdtempSync(path.join(tmp, 'hook-'));
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.copyFileSync(path.join(ROOT, 'components/core/hooks/session-start.mjs'), path.join(root, 'hooks/session-start.mjs'));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(root, name), text);
  const { project, printed } = stubProject({ lines });
  const { HB_READONLY: ignored, ...base } = process.env;
  const res = spawnSync(process.execPath, [path.join(root, 'hooks/session-start.mjs')], { encoding: 'utf8', windowsHide: true, env: { ...base, CLAUDE_PROJECT_DIR: project, ...env } });
  assert.equal(res.status, 0, res.stderr);
  return { out: JSON.parse(res.stdout).hookSpecificOutput.additionalContext, printed };
};
// The release's own hook, as a session runs it: its plan and core sit beside it in the release folder.
const runReleaseHook = (release, { lines = 40 } = {}) => {
  const { project, printed } = stubProject({ lines });
  const { HB_READONLY: ignored, ...base } = process.env;
  const res = spawnSync(process.execPath, [path.join(release.dir, 'claude/hb-core/hooks/session-start.mjs')], { encoding: 'utf8', windowsHide: true, env: { ...base, CLAUDE_PROJECT_DIR: project } });
  assert.equal(res.status, 0, res.stderr);
  return { out: JSON.parse(res.stdout).hookSpecificOutput.additionalContext, printed };
};
const TAIL = /Backlog summary only; run hb brief[^\n]*$/;

test('criterion 3: a 4,000-character core and a long summary print at most 10,000 bytes, core first and the pointer last', () => {
  const core = `${'# Core\n'}${'r'.repeat(3992)}\n`;
  assert.equal(core.length, 4000);
  const { out, printed } = runHook({ core });
  assert.ok(Buffer.byteLength(out) <= LIMIT, `${Buffer.byteLength(out)} bytes`);
  assert.ok(out.startsWith(core));
  assert.match(out, TAIL);
  const kept = out.slice(core.length).split('\n').slice(0, -1);
  assert.ok(kept.length > 0 && kept.length < 25, `${kept.length} summary lines kept`);
  assert.deepEqual(kept, printed.slice(0, kept.length), 'whole lines, dropped from the end');
  assert.ok(Buffer.byteLength(out) + 301 > LIMIT, 'one more line would not have fit');
});

test('criterion 3: rules are never cut; with no room even for the pointer the hook adds no summary', () => {
  const full = `${'r'.repeat(9950)}\n`;
  assert.equal(runHook({ core: full }).out, full);
  const tight = `${'r'.repeat(9800)}\n`;
  assert.match(runHook({ core: tight }).out, TAIL, 'the pointer line alone fits');
  assert.equal(runHook({ core: tight }).out.split('\n').length, 2, 'and no summary line does');
});

test('the hook falls back to policy-core.md only, with no fallback to the whole policy', () => {
  const { out } = runHook({ files: { 'policy.md': 'WHOLE POLICY' }, lines: 1 });
  assert.ok(!out.includes('WHOLE POLICY'));
  assert.match(out, TAIL);
  // A plan that cannot be read falls back to the whole core as the hook did before DH-1011.
  const fallback = runHook({ files: { 'policy-core.md': 'CORE TEXT', 'policy-core-parts.json': 'not json' }, lines: 1 });
  assert.ok(fallback.out.startsWith('CORE TEXT'));
});

// The fixture's core in bytes with no appended line; a line of n bytes adds n + 2 (newline before and after it).
const sizeOfBase = async () => Buffer.byteLength(coreOf(await build({ policyText: FIXTURE })));

test('criterion 1: the shipped core and 13 appended lines of 7,201 bytes (12,145 in all) build a release', async () => {
  const append = appendedLines();
  assert.equal(append.length, 13);
  assert.equal(append.reduce((sum, line) => sum + Buffer.byteLength(line), 0), 7201);
  const policy = read(path.join(REAL_POLICY, 'policy.md'));
  const above = aboveOf(policy);
  assert.equal(Buffer.byteLength(above) + Buffer.byteLength(`\n${CLOSING}\n`), 5486, 'the shipped core today, as the criterion records it');

  const release = await build({ append });
  assert.ok(fs.existsSync(path.join(release.dir, 'release.json')), 'the release is written');
  const core = coreOf(release);
  assert.equal(core, `${above}${append.map((line) => `\n${line}\n`).join('')}\n${CLOSING}\n`, 'policy-core.md keeps the whole text');
  const plan = planOf(release);
  assert.ok(plan.omitted > 0, `${plan.omitted} appended lines left out`);
});

test('criterion 2: the release hook delivers the head whole, the appended lines that fit in order, the closing line, then one line naming the file and the count', async () => {
  const append = appendedLines();
  const release = await build({ append });
  const above = aboveOf(read(path.join(REAL_POLICY, 'policy.md')));
  const plan = planOf(release);
  const { out } = runReleaseHook(release);
  assert.ok(out.startsWith(above), 'the policy head is delivered whole');
  assert.ok(out.startsWith(plan.text), 'the hook prints the plan the build wrote, then the summary');
  assert.ok(Buffer.byteLength(plan.text) <= BUDGET, `the policy part is ${Buffer.byteLength(plan.text)} bytes`);
  assert.ok(Buffer.byteLength(out) <= LIMIT, `the whole message is ${Buffer.byteLength(out)} bytes`);
  assert.ok(plan.omitted > 0 && plan.omitted < append.length, `${plan.omitted} of ${append.length} lines left out`);
  const kept = append.slice(0, append.length - plan.omitted);
  const dropped = append.slice(append.length - plan.omitted);
  for (const line of kept) assert.ok(out.includes(line), `kept whole: ${line.slice(0, 16)}`);
  for (const line of dropped) assert.ok(!out.includes(line), `left out whole: ${line.slice(0, 16)}`);
  const positions = kept.map((line) => out.indexOf(line));
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'in policy order');
  const pointing = out.split('\n').find((line) => /^[0-9]+ appended policy lines? left out/.test(line));
  assert.ok(pointing, 'one line states how many appended lines were left out');
  assert.ok(pointing.includes('.claude/skills/hb-core/policy.md'), 'and names the file that holds the rest');
  assert.ok(out.indexOf(CLOSING) < out.indexOf(pointing), 'the closing line, then the pointing line');
});

test('criterion 3: when the core and every appended line fit, the hook prints them with the summary and no line about lines left out', async () => {
  const release = await build({ append: [A, B] });
  const core = coreOf(release);
  assert.deepEqual(planOf(release), { text: core, omitted: 0 });
  const { out, printed } = runReleaseHook(release);
  assert.ok(out.startsWith(core), 'the core and every appended line, in order');
  assert.ok(out.includes(A) && out.includes(B));
  assert.doesNotMatch(out, /appended policy lines? left out/);
  assert.match(out, TAIL);
  const kept = out.slice(core.length).split('\n').slice(0, -1);
  assert.ok(kept.length > 0);
  assert.deepEqual(kept, printed.slice(0, kept.length), 'the backlog summary as today, whole lines from the end');
});

test('criterion 2: a build at exactly 8,500 bytes delivers every line; one byte more drops that line whole and names the file', async () => {
  const policyText = FIXTURE;
  const base = await sizeOfBase();
  const exact = await build({ policyText, append: ['a'.repeat(BUDGET - base - 2)] });
  assert.equal(Buffer.byteLength(coreOf(exact)), BUDGET);
  assert.deepEqual(planOf(exact), { text: coreOf(exact), omitted: 0 }, 'the exact fit needs no pointing line');

  const over = await build({ policyText, append: ['a'.repeat(BUDGET - base - 1)] });
  assert.equal(Buffer.byteLength(coreOf(over)), BUDGET + 1, 'policy-core.md keeps the whole text');
  const plan = planOf(over);
  assert.equal(plan.omitted, 1);
  assert.ok(!plan.text.includes('aaaa'), 'the line that does not fit is dropped whole');
  assert.ok(Buffer.byteLength(plan.text) <= BUDGET, `${Buffer.byteLength(plan.text)} bytes`);
  assert.equal(plan.text.trimEnd().split('\n').pop(), `1 appended policy line left out of this message: the whole policy is in \`.claude/skills/hb-core/policy.md\`.`);
});

test('criterion 2: the size is counted in bytes, so a multibyte line over the budget is dropped whole', async () => {
  const policyText = FIXTURE;
  const base = await sizeOfBase();
  const line = 'é'.repeat(BUDGET - base - 2);
  assert.ok(base + line.length + 2 <= BUDGET, 'the character count alone is within the budget');
  const release = await build({ policyText, append: [line] });
  const plan = planOf(release);
  assert.equal(plan.omitted, 1);
  assert.ok(!plan.text.includes('é'), 'no delivered line is cut');
});

// The release as the project runs it: its folder under the state folder's releases, and the active record that names it.
const installed = async (options) => {
  const project = projectOf(options);
  const release = await buildRelease(project);
  const dir = statePath(project, 'releases', release.id);
  fs.cpSync(release.dir, dir, { recursive: true });
  writeJson(statePath(project, 'active.json'), { release: release.id, history: [] });
  return { ...release, dir, project };
};

test('criterion 4: hb doctor warns with the count the hook leaves out and both remedies, and stays silent when every line fits', async () => {
  const fitting = await installed({ append: [A, B] });
  assert.deepEqual(doctor(fitting.project).warnings.filter((w) => /appended policy line/.test(w)), []);

  const over = await installed({ append: appendedLines() });
  const plan = planOf(over);
  assert.ok(plan.omitted > 0);
  const warnings = doctor(over.project).warnings.filter((w) => /appended policy line/.test(w));
  assert.equal(warnings.length, 1, warnings.join('\n'));
  for (const part of [`${plan.omitted} appended policy line`, 'shorten policy.append', 'AGENTS.md', 'CLAUDE.md']) assert.ok(warnings[0].includes(part), `${part}: ${warnings[0]}`);
  // The doctor reads the plan the built release holds, the same one its hook follows.
  const { out } = runReleaseHook({ ...over, dir: over.dir });
  assert.ok(out.includes(`${plan.omitted} appended policy line`));
});

test('a policy with no heading builds with one warning, a recovery rebuild and a Codex-only build never refuse', async (t) => {
  const warn = t.mock.method(console, 'error', () => {});
  const long = ['a'.repeat(BUDGET)];
  const old = await build({ policyText: '# Old policy\n\n- One: first.\n', append: long });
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

test('DH-2581 criterion 1: a build one byte over the budget prints one warning with the size, the limit, both counts and the remedies, and no rule text', async (t) => {
  const base = await sizeOfBase();
  const used = [A, B].reduce((sum, line) => sum + Buffer.byteLength(line) + 2, base);
  const append = [A, B, 'a'.repeat(BUDGET - used - 1)];
  const warn = t.mock.method(console, 'error', () => {});
  const release = await build({ policyText: FIXTURE, append });
  assert.equal(Buffer.byteLength(coreOf(release)), BUDGET + 1);
  assert.equal(planOf(release).omitted, 1);
  assert.equal(warn.mock.callCount(), 1, 'exactly one warning');
  const [text] = warn.mock.calls[0].arguments;
  for (const part of ['8,501 bytes', '8,500-byte', 'last 1 of 3 ', 'lines hb adds itself', 'shorten policy.append', 'move rules into AGENTS.md, which CLAUDE.md loads', 'hb build --dry-run', 'hb update', 'hb apply', 'hb upgrade']) assert.ok(text.includes(part), `${part}: ${text}`);
  for (const rule of ['Sentinel', 'aaaa', 'One: first', 'Three: third']) assert.ok(!text.includes(rule), `${rule}: ${text}`);
});

test('DH-2581 criterion 2: an exact fit, a build for Codex alone and a recovery rebuild print no warning about rules left out', async (t) => {
  const base = await sizeOfBase();
  const over = ['a'.repeat(BUDGET - base - 1)];
  const warn = t.mock.method(console, 'error', () => {});
  const exact = await build({ policyText: FIXTURE, append: ['a'.repeat(BUDGET - base - 2)] });
  assert.equal(Buffer.byteLength(coreOf(exact)), BUDGET);
  await build({ policyText: FIXTURE, append: over, agents: ['codex'] });
  assert.equal(warn.mock.callCount(), 0);
  const project = projectOf({ policyText: FIXTURE, append: over });
  await buildRelease(project);
  warn.mock.resetCalls();
  const recovered = await buildRelease(project, { outDir: path.join(tmp, 'recovery-over'), recovery: true });
  assert.equal(planOf(recovered).omitted, 1, 'the rebuilt release does leave a rule out');
  assert.equal(warn.mock.callCount(), 0);
});

// The shipped part grows with releases, so a page that states its size, or the room beside it, promises too much sooner or later.
test('DH-2631 criterion 1: the pages about startup rules state only the fixed limits and name the look before an upgrade', () => {
  const fixed = ['10,000 characters', '2,000-character', '8,500 bytes'];
  for (const page of ['docs/guide/customising.md', 'docs/guide/overview.md', 'docs/readme-reference.md']) {
    const lines = read(path.join(ROOT, page)).split('\n').filter((line) => line.includes('policy.append'));
    const sizes = lines.flatMap((line) => line.match(/\d[\d,.]*[- ](?:character|byte|KB)s?/g) ?? []);
    assert.deepEqual(sizes.filter((size) => !fixed.includes(size)), [], `${page} states a size that changes with releases`);
    assert.ok(lines.some((line) => ['8,500 bytes', '`hb build --dry-run`', '`hb update`'].every((part) => line.includes(part))), `${page} names the shared limit and both commands`);
  }
});
