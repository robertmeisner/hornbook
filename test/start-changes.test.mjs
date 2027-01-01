// What hb start puts into an agent's context after an update (DH-717): the count on the first line, the changed text
// of the policy, workflows, task commands, hooks and skills under the 15,000-character cap, and the numbered list of
// files to read in full, last; a first start lists the files and prints none of them (DH-3064). Each case runs the real hb in a project whose history holds two installed releases.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { changesText, hbId, releaseChanges, startChanges, startScreen, thisHb } from '../src/changes.mjs';
import { markOriented } from '../src/session.mjs';
import { activate, readActive } from '../src/project.mjs';
import { hashFile, sha256, treeHash, walk } from '../src/util.mjs';
import { fixtures, task } from './backlog-helpers.mjs';
import { noHbPath } from './path-tools.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const HB = path.join(ROOT, 'bin/hb.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `hb-start-${name}-`));
const READ = 'read each of these in full now, before your next write';
const R1 = 'fx-1.0.0';
const R2 = 'fx-2.0.0';
const HASH = (c) => c.repeat(64);

// A process tree under a fake /proc (the seams count only under the test runner): an agent whose command runs hb.
function fakeProc(chain) {
  const root = tmp('proc');
  for (const [pid, ppid, argv, start] of chain) {
    fs.mkdirSync(path.join(root, String(pid)));
    fs.writeFileSync(path.join(root, String(pid), 'cmdline'), `${argv.join('\0')}\0`);
    fs.writeFileSync(path.join(root, String(pid), 'stat'), `${pid} (${path.basename(argv[0])}) ${['S', String(ppid), ...Array(17).fill('0'), String(start)].join(' ')} 0 0\n`);
  }
  return root;
}
const AGENT = { pid: 200, start: '777' };
const agentTree = fakeProc([[300, 200, ['bash', '-c', 'hb x'], 9], [200, 1, ['claude'], 777]]);
const scriptTree = fakeProc([[300, 250, ['bash'], 9], [250, 1, ['node', 'script.mjs'], 8]]);
const envOf = (tree, home = tmp('home')) => {
  const env = { ...process.env, NODE_TEST_CONTEXT: 'child', HB_PROC_ROOT: tree, HB_PROC_START: '300', HB_HOME: home };
  for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT']) delete env[name];
  return env;
};
const hbIn = (project, env) => (...args) => spawnSync(process.execPath, [HB, ...args, '--no-fetch', '--project', project], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
const gitIn = (cwd) => (...args) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }); assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };

// As the generated guide has it: the header, and a Components line whose hash moves with every release.
const GUIDE = (release, body = 'Guide body.\n') => `- Release: ${release}\n- Lock fingerprint: ${HASH('a')}\n- Builder version: 0.8.0\n${body}\n### Components\n\n- \`delivery\`: plugin, version local-${sha256(release).slice(0, 12)}, enabled.\n`;
const WORKFLOW = (release, prompt, extra = '') => `name: hornbook-task\nnodes:\n  - id: provenance # hb:gate\n    bash: |\n      node gate.mjs verify ${release} ${HASH(release.endsWith('1.0.0') ? 'b' : 'c')}\n  - id: implement\n    prompt: |\n      ${prompt}\n      More of the prompt.\n${extra}`;
const HOOKS = (extra = {}) => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/session-start.mjs'] }] }], ...extra } });
const PLUGIN = { '.claude/skills/hb-core/.claude-plugin/plugin.json': '{}', '.claude/skills/hb-delivery/.claude-plugin/plugin.json': '{}' };
const skillBoth = (name, text) => ({ [`.claude/skills/hb-delivery/skills/${name}/SKILL.md`]: text, [`.agents/skills/${name}/SKILL.md`]: text });
const guideBoth = (release) => ({ '.claude/skills/hb-guide/SKILL.md': GUIDE(release), '.agents/skills/hb-guide/SKILL.md': GUIDE(release) });

const FIRST = { ...PLUGIN,
  '.claude/skills/hb-core/policy.md': '# Policy\n\nIntro.\n\n- Guide: read it\n- Keep: stays\n',
  '.claude/skills/hb-core/hooks/hooks.json': HOOKS(), '.claude/skills/hb-core/hooks/session-start.mjs': 'hook v1',
  '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml': WORKFLOW(R1, 'Implement the task.'),
  ...skillBoth('hb-coordinator', 'Duty one.\nDuty two.\n'), ...skillBoth('hb-testing', 'Testing rules.\n'), ...guideBoth(R1) };
const SECOND = { ...FIRST,
  '.claude/skills/hb-core/policy.md': '# Policy\n\nIntro.\n\n- Guide: read it, then follow it\n- Keep: stays\n',
  '.claude/skills/hb-core/hooks/hooks.json': HOOKS({ PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/hooks/guard.mjs'] }] }] }),
  '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml': WORKFLOW(R2, 'Implement the approved task.', '  - id: review\n    bash: |\n      echo review the change\n'),
  ...skillBoth('hb-coordinator', 'Duty one.\nDuty two, changed.\n'), ...guideBoth(R2) };

// A project whose history holds two installed releases (the install ledger committed with each), the second active.
// The task script of the second has one more usage line; the project's real script is the first's.
function twoReleases(first = FIRST, second = SECOND) {
  const { project } = fixtures.ready();
  const git = gitIn(project);
  const script = path.join(project, '.harness/bin/task.mjs');
  const real = fs.readFileSync(script, 'utf8');
  const me = thisHb();
  const install = (release, previous, files, task) => {
    const all = { ...files, '.harness/bin/task.mjs': task };
    for (const rel of ['.claude', '.agents', '.archon']) fs.rmSync(path.join(project, rel), { recursive: true, force: true });
    for (const [rel, text] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(project, rel)), { recursive: true }); fs.writeFileSync(path.join(project, rel), text); }
    fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release, files: Object.fromEntries(Object.keys(all).map((rel) => [rel, hashFile(path.join(project, rel))])), preexisting: {}, reused: {} }));
    fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release, previous, builder: me, activatedBy: me }));
    git('add', '.harness', '.claude', '.agents', '.archon');
    git('commit', '-qm', release);
  };
  install(R1, null, first, real);
  install(R2, R1, second, real.replace('usage: task.mjs <command> [args]\n', 'usage: task.mjs <command> [args]\n  frobnicate <id>                      a new command that frobnicates the task\n'));
  return project;
}

// The session has run hb start at `release` with this hb (or at none).
const marked = (env, project, release, hb = hbId(thisHb())) => { if (release) markOriented(AGENT, { project, hb, release, actor: 'claude:coord', env }); };
// The block after the "now knows" line, and the list at the end.
const afterKnows = (text) => text.split(/^this agent session now knows .*\n/m)[1] ?? '';
const listOf = (text) => text.split(`${READ}\n`)[1].trimEnd().split('\n');

// One project, built once: the cases below read it and never write it, each with its own hb home.
const project = twoReleases();
// The same start gives the same answer, so each different one runs once and the cases share it.
const answers = new Map();
const run = (actor, { mark = R1, tree = agentTree, args = [], hb } = {}) => {
  const key = JSON.stringify([actor, mark, tree, args, hb]);
  if (!answers.has(key)) {
    const env = envOf(tree);
    marked(env, project, mark, hb);
    answers.set(key, hbIn(project, env)('start', '--as', actor, ...args));
  }
  return answers.get(key);
};

test('a release that changed a skill and a policy rule: each changed file with its added lines, then the list, last', () => {
  const res = run('claude:coord');
  assert.equal(res.status, 0, res.stderr);
  const rest = afterKnows(res.stdout);
  assert.match(rest, /^what changed since fx-1\.0\.0, which this session knew:\n--- \.claude\/skills\/hb-core\/policy\.md\n- Guide: read it, then follow it\n/);
  // The changed skill lines, printed once under the Claude path though the Codex copy has the same text; its unchanged line is not.
  assert.match(rest, /\n--- \.claude\/skills\/hb-delivery\/skills\/hb-coordinator\/SKILL\.md\nDuty two, changed\.\n/);
  assert.equal(rest.includes('--- .agents/skills/hb-coordinator'), false);
  assert.equal(rest.split(`${READ}\n`)[0].includes('Duty one.'), false);
  // Only the generated header and a component's hash moved in the guide, so none of its lines is printed.
  assert.equal(rest.includes('Lock fingerprint'), false);
  assert.equal(rest.includes('--- .claude/skills/hb-guide'), false);
  // The list is the last thing, numbered, without a duplicate; the changed files first, and no file that did not change.
  assert.ok(res.stdout.trimEnd().endsWith(listOf(res.stdout).at(-1)));
  const list = listOf(res.stdout);
  assert.deepEqual(list.map((l) => l.replace(/^\d+\. /, '')), [
    '.claude/skills/hb-core/policy.md', '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml', '.claude/skills/hb-core/hooks/hooks.json',
    '.claude/skills/hb-delivery/skills/hb-coordinator/SKILL.md']);
  assert.deepEqual(list.map((l) => l.split('.')[0]), ['1', '2', '3', '4']);
  // The command help is no file: a line above the list names it, and `hb help` too when the hb changed since the mark.
  const above = (text) => text.split(`\n${READ}\n`)[0].split('\n').at(-1);
  assert.match(above(res.stdout), /^commands may have changed.*: hb task help$/);
  assert.match(above(run('claude:coord', { hb: '0.0.1 (old)' }).stdout), /^commands may have changed.*: hb task help, hb help$/);
  // The coordinator's skill is in the list, so its rules are not printed as a role card too.
  assert.doesNotMatch(res.stdout, /role card:|\n--- hb-coordinator \(/);
});

test('the first line names how many policy rules, skills, workflow files, hooks and task commands changed; under --json it is the first line on stderr', () => {
  // The rule, the Claude and the Codex copy of the skill, the workflow file, the added hook and the added usage line.
  const sentence = '6 policy rules, skills, workflow files, hooks and task commands changed since fx-1.0.0';
  const text = run('claude:coord');
  assert.match(text.stdout.split('\n')[0], new RegExp(`^hb .*; ${sentence}$`));
  const json = run('claude:coord', { args: ['--json'] });
  assert.equal(json.status, 0, json.stderr);
  JSON.parse(json.stdout);
  const lines = json.stderr.trimEnd().split('\n');
  assert.equal(lines[0], sentence);
  assert.equal(lines.at(-1).replace(/^\d+\. /, ''), '.claude/skills/hb-delivery/skills/hb-coordinator/SKILL.md');
  assert.equal(lines.includes(READ), true);
});

test('a session that knows this release, or none found: today\'s screen, with no count, no changed text and no list', () => {
  for (const res of [run('claude:coord', { mark: R2 }), run('claude:coord', { tree: scriptTree })]) {
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /policy rules, skills, workflow files|what changed since|read each of these/);
    assert.match(res.stdout.split('\n')[0], /^hb \d[^;]*; /);
  }
  assert.match(run('claude:coord', { mark: R2 }).stdout, /this agent session now knows/);
});

test('with no mark every file is new: the count covers all, and the list holds the policy, the guide and the role skills, none of them printed', () => {
  const res = run('claude:coord', { mark: null });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout.split('\n')[0], /; \d+ policy rules, skills, workflow files, hooks and task commands changed since none$/);
  const rest = afterKnows(res.stdout);
  assert.match(rest, /^this session has not run hb start in this project/);
  assert.doesNotMatch(res.stdout, /\n--- \.claude|# Policy|Guide body|Duty one|role card:/);
  // A skill nobody asked for is named, not printed; no workflow, hook or command text is printed or listed.
  assert.match(rest, /\nother skills this release has, by name only: hb-testing\n/);
  assert.doesNotMatch(rest, /hornbook-task\.yaml|hooks\.json|frobnicate|Testing rules/);
  const list = listOf(res.stdout);
  assert.deepEqual(list, ['1. .claude/skills/hb-core/policy.md', '2. .claude/skills/hb-delivery/skills/hb-coordinator/SKILL.md', '3. .claude/skills/hb-guide/SKILL.md']);
});

test('a marked release the history holds no ledger of: everything counts as new, said so', () => {
  const res = run('claude:coord', { mark: 'fx-0.5.0' });
  assert.match(res.stdout.split('\n')[0], /changed since fx-0\.5\.0$/);
  assert.match(res.stdout, /what changed since fx-0\.5\.0, which this session knew \(the project's history holds no install record of it, so all of it counts as new\):\n/);
  assert.equal(listOf(res.stdout)[0], '1. .claude/skills/hb-core/policy.md');
  assert.doesNotMatch(afterKnows(res.stdout), /hornbook-task\.yaml\n|frobnicate/);
});

test('an install ledger that does not record the active release: one line and the list of the required skills, no count', () => {
  const broken = twoReleases();
  const ledger = JSON.parse(fs.readFileSync(path.join(broken, '.harness/ledger.json'), 'utf8'));
  fs.writeFileSync(path.join(broken, '.harness/ledger.json'), JSON.stringify({ ...ledger, release: 'fx-9.0.0' }));
  const env = envOf(agentTree);
  marked(env, broken, R1);
  const res = hbIn(broken, env)('start', '--as', 'claude:coord');
  assert.equal(res.status, 0, res.stderr);
  assert.doesNotMatch(res.stdout.split('\n')[0], /policy rules, skills/);
  const rest = afterKnows(res.stdout);
  assert.match(rest, /^what changed since fx-1\.0\.0 cannot be listed \(the install ledger \(\.harness\/ledger\.json\) does not record fx-2\.0\.0; run hb doctor\); run hb changes\n/);
  assert.deepEqual(listOf(res.stdout).map((l) => l.replace(/^\d+\. /, '')).slice(0, 1), ['.claude/skills/hb-guide/SKILL.md']);
  assert.doesNotMatch(rest, /\n--- /);
});

test('a coordinator and an implementer see the workflow step, the usage line and the hook, and read the workflow file; the unchanged guide is not read again', () => {
  for (const actor of ['claude:coord', 'codex:w1']) {
    const rest = afterKnows(run(actor).stdout);
    // After the policy and before any skill text, in the order policy, workflows, task commands, hooks, skills.
    const at = (s) => rest.indexOf(s);
    assert.ok(at('--- .claude/skills/hb-core/policy.md') < at('--- .archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), actor);
    assert.ok(at('--- .archon/workflows') < at('--- .harness/bin/task.mjs') && at('--- .harness/bin/task.mjs') < at('--- .claude/skills/hb-core/hooks/hooks.json') && at('--- .claude/skills/hb-core/hooks/hooks.json') < at('--- .claude/skills/hb-delivery'), actor);
    assert.match(rest, /\n {2}step review added: echo review the change\n {2}step implement changed: Implement the approved task\.\n/);
    assert.doesNotMatch(rest, /step provenance/, 'a new release id alone is no change');
    assert.match(rest, /\n--- \.harness\/bin\/task\.mjs\n {2}frobnicate <id> {22}a new command that frobnicates the task\n/);
    assert.match(rest, /\n--- \.claude\/skills\/hb-core\/hooks\/hooks\.json\n {2}hook added: PreToolUse \[Read\]: node \$\{CLAUDE_PLUGIN_ROOT\}\/hooks\/guard\.mjs\n/);
    const list = listOf(rest).map((l) => l.replace(/^\d+\. /, ''));
    assert.ok(list.includes('.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml'), actor);
    assert.equal(list.some((l) => l.includes('/hb-guide/')), false, actor);
  }
});

test('a session that acted under another name before also gets the unchanged skills of its new roles, once and not as a card', () => {
  const both = { ...FIRST, ...skillBoth('hb-owner', 'Owner duty.\n') };
  const moved = twoReleases(both, { ...both, '.claude/skills/hb-core/policy.md': SECOND['.claude/skills/hb-core/policy.md'] });
  const start = (before) => {
    const env = envOf(agentTree);
    markOriented(AGENT, { project: moved, hb: hbId(thisHb()), release: R1, actor: before, env });
    const res = hbIn(moved, env)('start', '--as', 'claude:coord');
    assert.equal(res.status, 0, res.stderr);
    return { out: res.stdout, list: listOf(res.stdout).map((l) => l.replace(/^\d+\. /, '')) };
  };
  const policy = '.claude/skills/hb-core/policy.md', same = start('claude:coord'), other = start('claude:else');
  assert.deepEqual(same.list, [policy]);
  assert.match(same.out, /\n--- hb-coordinator \(/, 'the same actor gets the rules as a card');
  assert.deepEqual(other.list, [policy, '.claude/skills/hb-delivery/skills/hb-coordinator/SKILL.md']);
  assert.doesNotMatch(other.out, /role card:|\n--- hb-coordinator \(/);
});

test('a skill the release took out, and a file it took out of a skill, has one line each, so the closing line is true', () => {
  const coordinator = (rel) => Object.fromEntries(['.claude/skills/hb-delivery/skills', '.agents/skills'].map((dir) => [`${dir}/hb-coordinator/${rel}`, 'Old page.\n']));
  const { '.claude/skills/hb-delivery/skills/hb-testing/SKILL.md': none, '.agents/skills/hb-testing/SKILL.md': nor, ...left } = FIRST;
  const smaller = twoReleases({ ...FIRST, ...coordinator('old.md') }, left);
  const env = envOf(agentTree);
  marked(env, smaller, R1);
  const res = hbIn(smaller, env)('start', '--as', 'claude:coord');
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(res.stdout.match(/^ {2}removed: .*$/gm), ['  removed: hb-testing', '  removed: hb-coordinator/old.md']);
  assert.match(res.stdout, /\nno file has to be read in full now: what changed is printed above\n$/);
  // The skill and the page are installed in two places: with one copy gone, an agent still has both, so nothing was removed.
  const one = '.agents/skills/hb-testing/SKILL.md', page = '.agents/skills/hb-coordinator/old.md';
  const both = { ...FIRST, ...coordinator('old.md') };
  const kept = twoReleases(both, Object.fromEntries(Object.entries(both).filter(([rel]) => rel !== one && rel !== page)));
  marked(env, kept, R1);
  const still = hbIn(kept, env)('start', '--as', 'claude:coord');
  assert.equal(still.status, 0, still.stderr);
  assert.deepEqual(still.stdout.match(/^ {2}removed: .*$/gm), null);
  assert.equal(startChanges(kept, { since: R1 }).n, 2, 'only the new task command and the folder that lost a page count');
});

test('the changed block never exceeds the cap: printing stops at the first file that does not fit and the rest are listed by path', () => {
  const big = Array.from({ length: 180 }, (_, i) => `Line ${i} ${'x'.repeat(90)}`).join('\n');
  const first = { ...FIRST, ...skillBoth('hb-aaa', 'a\n'), ...skillBoth('hb-bbb', 'b\n') };
  const second = { ...SECOND, ...skillBoth('hb-aaa', `a\n${big}\n`), ...skillBoth('hb-bbb', 'b\nsmall change\n') };
  const capped = twoReleases(first, second);
  const env = envOf(agentTree);
  marked(env, capped, R1);
  const res = hbIn(capped, env)('start', '--as', 'codex:w1');
  assert.equal(res.status, 0, res.stderr);
  const block = afterKnows(res.stdout).split('\n').slice(1).join('\n').split(`${READ}\n`)[0];
  assert.ok(block.length <= 15000, `${block.length} characters`);
  assert.match(block, /--- \.claude\/skills\/hb-core\/policy\.md\n/);
  assert.equal(block.includes('--- .claude/skills/hb-delivery/skills/hb-aaa/SKILL.md'), false, 'the over-cap file is not printed in part');
  assert.equal(block.includes('small change'), false, 'a smaller file after it is not printed either');
  const list = listOf(res.stdout).map((l) => l.replace(/^\d+\. /, ''));
  assert.ok(list.includes('.claude/skills/hb-delivery/skills/hb-aaa/SKILL.md') && list.includes('.claude/skills/hb-delivery/skills/hb-bbb/SKILL.md'));
  assert.ok(list.indexOf('.claude/skills/hb-delivery/skills/hb-aaa/SKILL.md') < list.indexOf('.claude/skills/hb-delivery/skills/hb-bbb/SKILL.md'));
  // The same through the function, with a cap of its own: a file is whole or not at all.
  const c = startChanges(capped, { since: R1 });
  const screen = startScreen(c, { required: ['hb-guide'], pathOf: () => undefined, cap: 60 });
  assert.equal(screen.lines.some((l) => l.startsWith('--- ')), false);
});

test('the whole output after an update stays below 30,000 characters beside a long role card: a policy that does not fit is listed, not printed', () => {
  const lines = (word, n) => Array.from({ length: n }, (_, i) => `- ${word} ${i} ${'x'.repeat(85)}`);
  const policy = `# Policy\n\n${lines('Rule', 140).join('\n')}\n`; // about 14,000 characters: within the cap of the changed text
  const start = (n) => {
    const duties = lines('Duty', n);
    // The skill did not change, so its rules are printed; the policy is a file the older release did not have.
    const { '.claude/skills/hb-core/policy.md': none, ...first } = { ...FIRST, ...skillBoth('hb-coordinator', `${duties.join('\n')}\n`) };
    const updated = twoReleases(first, { ...first, '.claude/skills/hb-core/policy.md': policy }), env = envOf(agentTree);
    marked(env, updated, R1);
    const res = hbIn(updated, env)('start', '--as', 'claude:coord');
    assert.equal(res.status, 0, res.stderr);
    assert.ok(res.stdout.includes(`\n${duties.join('\n')}\n`), 'the card is whole');
    return { out: res.stdout, listed: /^\d+\. \.claude\/skills\/hb-core\/policy\.md$/m.test(res.stdout) };
  };
  const long = start(200);
  assert.ok(long.out.length < 30000, `${long.out.length} characters`);
  assert.equal(long.out.includes('- Rule 0 '), false);
  assert.ok(long.listed);
  const short = start(20);
  assert.ok(short.out.includes('- Rule 139 '), 'with a short card the policy is printed');
  assert.equal(short.listed, false);
  assert.match(short.out, /\nno file has to be read in full now: [^\n]+\n$/);
});

test('the guide\'s index and topic pages stay out of the list: one line above it says where they are, or which of them changed', () => {
  // Each page is longer than the printing limit, as the real guide is, in the Claude and the Codex folder.
  const long = (word) => `${`${word} ${'x'.repeat(90)}\n`.repeat(180)}`;
  const pages = (runs) => Object.fromEntries(['.claude', '.agents'].flatMap((s) => [[`${s}/skills/hb-guide/guide.md`, long('Index')], [`${s}/skills/hb-guide/guide/runs.md`, long(runs)]]));
  const split = twoReleases({ ...FIRST, ...pages('Runs') }, { ...SECOND, ...pages('Runs, changed') });
  const start = (release) => {
    const env = envOf(agentTree);
    marked(env, split, release);
    const res = hbIn(split, env)('start', '--as', 'claude:coord');
    assert.equal(res.status, 0, res.stderr);
    return { list: listOf(res.stdout).map((l) => l.replace(/^\d+\. /, '')), above: res.stdout.split(`\n${READ}\n`)[0].split('\n').at(-1) };
  };
  const fresh = start(null);
  assert.deepEqual(fresh.list.filter((p) => /\/hb-guide\/guide/.test(p)), [], 'a new session');
  assert.match(fresh.above, /^guide pages.*: 1;.* \.claude\/skills\/hb-guide\/guide\.md$/);
  const updated = start(R1);
  assert.deepEqual(updated.list.filter((p) => /\/hb-guide\/guide/.test(p)), [], 'after an update');
  assert.ok(updated.list.includes('.claude/skills/hb-delivery/skills/hb-coordinator/SKILL.md'));
  assert.match(updated.above, /^guide pages that changed.* \.claude\/skills\/hb-guide\/: guide\/runs\.md$/);
  // A changed page that was printed is not named again.
  const printed = startScreen(startChanges(split, { since: R1 }), { required: [], pathOf: () => undefined, cap: 100000 }).lines;
  assert.ok(printed.includes('--- .claude/skills/hb-guide/guide/runs.md'));
  assert.equal(printed.some((l) => l.startsWith('guide pages')), false);
  // DH-3173: a release without page files. The update that takes them out names none of them.
  const index = Object.fromEntries(Object.entries(pages('')).filter(([rel]) => rel.endsWith('/guide.md')).map(([rel]) => [rel, long('Index with commands')]));
  const dropped = twoReleases({ ...FIRST, ...pages('Runs') }, { ...SECOND, ...index });
  for (const since of [R1, null]) {
    const env = envOf(agentTree);
    marked(env, dropped, since);
    const res = hbIn(dropped, env)('start', '--as', 'claude:coord');
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(res.stdout.split('\n').filter((l) => /guide\/runs|removed: hb-guide/.test(l)), [], `since ${since}`);
    const about = res.stdout.split(`\n${READ}\n`)[0].split('\n').filter((l) => l.includes('hb guide <page>'));
    assert.equal(about.length, 1, `since ${since}`);
    assert.match(about[0], /index.* \.claude\/skills\/hb-guide\/guide\.md/);
  }
  assert.doesNotMatch(hbIn(dropped, envOf(agentTree))('changes').stdout, /guide\/runs/);
});

test('hb changes and the text after an activation end with the instruction to run hb start and read each listed file', () => {
  const text = changesText(releaseChanges(project));
  assert.equal(text.split('\n').at(-1), 'every agent session runs `hb start --as <host>:<name>` and reads each file it lists in full before its next write');
  const res = hbIn(project, envOf(scriptTree))('changes');
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trimEnd().split('\n').at(-1), text.split('\n').at(-1));
});

test('the hb-coordinator skill tells the coordinator to check each agent session after an update', () => {
  const duty = fs.readFileSync(path.join(ROOT, 'components/delivery/skills/hb-coordinator/SKILL.md'), 'utf8').split('\n').find((l) => l.startsWith('- **After an update'));
  assert.ok(duty?.includes('`hb start`'), 'the duty line names hb start');
  assert.match(duty, / Reason: \S/);
});

// DH-3064: an agent reads each rule once. The texts hb ships, for the usual setup: an agent coordinates, decides as product
// owner and may build, a person is the owner.
const component = (rel) => fs.readFileSync(path.join(ROOT, 'components', rel), 'utf8');
const SHIPPED = (release, extra = {}) => ({ ...PLUGIN, '.claude/skills/hb-core/policy.md': component('policy/policy.md'),
  '.archon/workflows/hornbook/hornbook-task/hornbook-task.yaml': WORKFLOW(release, 'Implement the task.'),
  ...Object.assign({}, ...['hb-coordinator', 'hb-po', 'hb-implementer'].map((name) => skillBoth(name, component(`delivery/skills/${name}/SKILL.md`)))), ...guideBoth(release), ...extra });
const words = (text) => text.split(/\s+/).filter(Boolean).length;

test('with the shipped texts a first start prints at most 600 words above its list, and an update that changed one skill lists that one file', () => {
  const po = '.claude/skills/hb-delivery/skills/hb-po/SKILL.md';
  const shipped = twoReleases(SHIPPED(R1), SHIPPED(R2, skillBoth('hb-po', `${component('delivery/skills/hb-po/SKILL.md').split('\n## Where the detail lives')[0]}\n- **A new duty.** Its rule.\n`)));
  task(shipped, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents', '--channel', 'chat: the roles'], { as: 'human:robert' });
  const start = (release) => {
    const env = envOf(agentTree), hb = hbIn(shipped, env);
    marked(env, shipped, release);
    const write = hb('task', 'new', 'Too early', '--as', 'claude:coord');
    assert.equal(write.status, 1, 'a command that writes refuses before the start');
    assert.match(write.stderr, /has not read how the harness works/);
    const res = hb('start', '--as', 'claude:coord');
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(hb('task', 'record', 'DH-1', 'grill', '--as', 'claude:coord').stderr, /has not read how the harness works/, 'after it, it does not');
    const [above] = res.stdout.split(`${READ}\n`);
    return { above, list: listOf(res.stdout).map((l) => l.replace(/^\d+\. /, '')) };
  };
  const first = start(null);
  const update = start(R1);
  assert.ok(words(first.above) <= 600, `${words(first.above)} words above the list:\n${first.above}`);
  for (const rel of ['.claude/skills/hb-core/policy.md', '.claude/skills/hb-guide/SKILL.md', po, po.replace('hb-po', 'hb-coordinator'), po.replace('hb-po', 'hb-implementer')]) assert.ok(first.list.includes(rel), rel);
  assert.deepEqual(update.list, [po]);
  // The rules of the roles whose skill did not change are not in the list, so they are printed; the changed one is not printed twice.
  assert.match(update.above, /\n- \*\*Answer for the project's goal\.\*\*/);
  assert.match(update.above, /\n--- hb-implementer \(/);
  assert.doesNotMatch(update.above.split('\nthis agent session now knows')[0], /A new duty/);
  // Command help is no file: a line above the list names it.
  assert.match(update.above, /hb task help/);
});

function navigationProject(oldBuilder = { version: '0.0.1', fingerprint: HASH('d') }) {
  const guide = (id, answer) => {
    const text = '---\nname: hb-guide\ndescription: Fixture installed guidance.\n---\n' + GUIDE(id, answer + '\n');
    return { '.claude/skills/hb-guide/SKILL.md': text, '.agents/skills/hb-guide/SKILL.md': text };
  };
  const role = (answer) => ({
    ...skillBoth('hb-coordinator', answer + '\nRead [recovery](recovery.md) when recovery applies.\n'),
    '.claude/skills/hb-delivery/skills/hb-coordinator/recovery.md': answer + ' recovery.\n',
    '.agents/skills/hb-coordinator/recovery.md': answer + ' recovery.\n',
  });
  const first = { ...FIRST, ...guide(R1, 'Old installed answer.'), ...role('Old role answer.') };
  const second = { ...SECOND, ...guide(R2, 'Current installed answer.'), ...role('Current role answer.') };
  const project = twoReleases(first, second);
  const git = gitIn(project);
  const newerScript = fs.readFileSync(path.join(project, '.harness/bin/task.mjs'), 'utf8');
  git('checkout', '-q', '--detach', 'HEAD^');
  const old = JSON.parse(fs.readFileSync(path.join(project, '.harness/active.json')));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({
    ...old, builder: oldBuilder, activatedBy: oldBuilder,
    history: [{ release: R1, action: 'activate', at: '2000-01-01T00:00:00.000Z' }],
  }));
  // A neutral stored release with the same layout install/build produce; activate is the real project activation API.
  const oldScript = fs.readFileSync(path.join(project, '.harness/bin/task.mjs'), 'utf8');
  for (const [id, files, task, builder] of [[R1, first, oldScript, oldBuilder], [R2, second, newerScript, thisHb()]]) {
    const dir = path.join(project, '.harness/releases', id);
    fs.mkdirSync(dir, { recursive: true });
    const skills = {};
    for (const [rel, text] of Object.entries(files)) {
      let target;
      if (rel.startsWith('.claude/skills/')) target = 'claude/' + rel.slice('.claude/skills/'.length);
      if (rel.startsWith('.agents/skills/')) {
        target = 'skills/' + rel.slice('.agents/skills/'.length);
        const name = rel.slice('.agents/skills/'.length).split('/')[0];
        skills[name] = { surfaces: ['codex'] };
      }
      if (rel.startsWith('.archon/workflows/hornbook/')) target = 'archon/hornbook/' + rel.slice('.archon/workflows/hornbook/'.length);
      if (target) {
        fs.mkdirSync(path.dirname(path.join(dir, target)), { recursive: true });
        fs.writeFileSync(path.join(dir, target), text);
      }
    }
    fs.cpSync(path.join(project, '.harness/bin'), path.join(dir, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'bin/task.mjs'), task);
    const content = treeHash(dir, walk(dir).filter((f) => !f.startsWith('skills/hb-guide/')));
    fs.writeFileSync(path.join(dir, 'release.json'), JSON.stringify({
      id, content, lockFingerprint: HASH('a'), builder, agents: [], skills,
      components: {}, plugins: {}, tools: {}, gates: {}, improvement: null,
    }));
  }
  return project;
}

test('older-project guidance can be read locally before activation; current start, changes and role routes work afterward', () => {
  const project = navigationProject();
  const env = envOf(agentTree);
  const hb = hbIn(project, env);
  marked(env, project, R1);
  const activeFile = path.join(project, '.harness/active.json');
  const before = fs.readFileSync(activeFile);
  const guide = hb('guide');
  assert.equal(guide.status, 0, guide.stderr);
  assert.match(guide.stdout, /Old installed answer\./);
  assert.doesNotMatch(guide.stdout, /Current installed answer/);
  assert.deepEqual(fs.readFileSync(activeFile), before, 'reading the installed guide performs no update');
  assert.match(guide.stderr, /hb upgrade --bump patch/);
  const launch = hb('run', 'hornbook-task', '--task', 'DH-1', '--as', 'claude:coord');
  assert.match(launch.stderr, /^hb: launch deferred: active release differs from the project baseline/m, 'the call reaches the start');
  assert.doesNotMatch(launch.stderr, /nothing runs until|refuses every command|no active harness/);

  activate(project, R2);
  assert.equal(readActive(project).release, R2);
  const unoriented = hb('task', 'record', 'DH-1', 'grill', '--as', 'claude:coord');
  assert.equal(unoriented.status, 1);
  assert.match(unoriented.stderr, /has not read how the harness works/);
  const started = hb('start', '--as', 'claude:coord');
  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /what changed since fx-1\.0\.0/);
  const selected = listOf(started.stdout).map((line) => line.replace(/^\d+\. /, ''));
  const bodies = selected.filter((entry) => !entry.startsWith('hb ')).map((entry) => [entry, fs.readFileSync(path.join(project, entry), 'utf8')]);
  assert.match(bodies.find(([entry]) => entry.endsWith('hb-guide/SKILL.md'))?.[1] ?? '', /Current installed answer/);
  const [rolePath, roleText] = bodies.find(([entry]) => entry.endsWith('hb-coordinator/SKILL.md'));
  assert.match(roleText, /Current role answer/);
  const reference = /\[recovery\]\(([^)]+)\)/.exec(roleText)[1];
  assert.match(fs.readFileSync(path.join(project, path.dirname(rolePath), reference), 'utf8'), /Current role answer\. recovery/);
  assert.equal(hb('task', 'list').status, 0);
  const current = hb('guide');
  assert.equal(current.status, 0, current.stderr);
  assert.match(current.stdout, /Current installed answer/);
  const changes = hb('changes');
  assert.equal(changes.status, 0, changes.stderr);
  assert.match(changes.stdout, /hb-coordinator/);
  assert.match(changes.stdout, /reads each file it lists in full before its next write/);

  const ledgerFile = path.join(project, '.harness/ledger.json');
  const ledger = JSON.parse(fs.readFileSync(ledgerFile));
  fs.writeFileSync(ledgerFile, JSON.stringify({ ...ledger, release: 'unavailable-history' }));
  marked(env, project, R1);
  const missingHistory = hb('start', '--as', 'claude:coord');
  assert.equal(missingHistory.status, 0, missingHistory.stderr);
  assert.match(missingHistory.stdout, /cannot be listed/);
  assert.match(missingHistory.stdout, /read each of these in full/);
  const currentPath = listOf(missingHistory.stdout).find((line) => line.endsWith('hb-guide/SKILL.md')).replace(/^\d+\. /, '');
  assert.match(fs.readFileSync(path.join(project, currentPath), 'utf8'), /Current installed answer/);
  assert.match(hb('guide').stdout, /Current installed answer/, 'missing comparison history does not redirect to future builder docs');
});

test('missing or unreadable installed guide entries keep the update/start route for an older hb', () => {
  const project = navigationProject({ version: '99.0.0', fingerprint: HASH('d') });
  // No hb on the PATH, so the origin is this clone by path whatever this machine has installed.
  const hb = hbIn(project, { ...envOf(scriptTree), PATH: noHbPath(tmp('tools')) });
  const stored = path.join(project, '.harness/releases', R1, 'skills/hb-guide/SKILL.md');
  fs.unlinkSync(stored);
  const fallback = hb('guide');
  const local = /local guide for active [^:]+: ([^;\n]+)/.exec(fallback.stderr)?.[1];
  assert.equal(local, '.claude/skills/hb-guide/SKILL.md', fallback.stderr);
  assert.match(fs.readFileSync(path.join(project, local), 'utf8'), /Old installed answer/);
  for (const surface of ['.claude', '.agents']) fs.unlinkSync(path.join(project, surface, 'skills/hb-guide/SKILL.md'));
  const missing = hb('guide');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /local guide for active fx-1\.0\.0 is missing, empty or unreadable/);
  // Run by path with no hb on the PATH, the update and restart name this clone, not a global install (DH-1126).
  const clone = path.dirname(path.dirname(HB));
  assert.ok(missing.stderr.includes(`The update: git -C '${clone}' fetch --tags, then git -C '${clone}' checkout '99.0.0' (or a newer version tag). Check with node '${HB}' --version`), missing.stderr);
  assert.doesNotMatch(missing.stderr, /npm install -g/);
  assert.ok(missing.stderr.includes(`then node '${HB}' start --as <host>:<name>.`), missing.stderr);
  for (const surface of ['.claude', '.agents']) fs.mkdirSync(path.join(project, surface, 'skills/hb-guide/SKILL.md'));
  fs.mkdirSync(stored);
  const unreadable = hb('guide');
  assert.equal(unreadable.status, 1);
  assert.match(unreadable.stderr, /local guide for active fx-1\.0\.0 is missing, empty or unreadable/);
  assert.doesNotMatch(unreadable.stderr, /local guide for active fx-1\.0\.0:/);
  for (const file of [stored, ...['.claude', '.agents'].map((surface) => path.join(project, surface, 'skills/hb-guide/SKILL.md'))]) {
    fs.rmdirSync(file);
    fs.writeFileSync(file, '---\nname: hb-guide\n---\n');
  }
  const empty = hb('guide');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /local guide for active fx-1\.0\.0 is missing, empty or unreadable/);
});

test('an unreadable current stored guide names the existing supported recovery instead of exposing a raw read error', () => {
  const project = navigationProject();
  activate(project, R2);
  const guide = path.join(project, '.harness/releases', R2, 'skills/hb-guide/SKILL.md');
  fs.unlinkSync(guide);
  fs.mkdirSync(guide);
  const res = hbIn(project, envOf(scriptTree))('guide');
  assert.equal(res.status, 1);
  assert.match(res.stderr, /unreadable hb-guide/);
  assert.match(res.stderr, /hb upgrade --bump patch/);
  assert.equal(readActive(project).release, R2);
  fs.rmdirSync(guide);
  fs.writeFileSync(guide, '---\nname: hb-guide\n---\n');
  const empty = hbIn(project, envOf(scriptTree))('guide');
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /unreadable hb-guide.*empty guide body/);
  assert.match(empty.stderr, /hb upgrade --bump patch/);
});
