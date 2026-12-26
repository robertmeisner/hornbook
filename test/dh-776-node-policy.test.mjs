// DH-776, DH-2825: every AI step gets the same step rules, the policy without its rules for sessions, once: as prompt text in the implement loop
// and every fix step, as systemPrompt in every other AI node. The build refuses policy text that Archon would rewrite in a prompt.
// Offline: the real components and workflows are built into a temporary folder for each provider; no Archon, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { NODE_CORE_MARK, buildRelease, inlinePolicyCore, nodeCore, policyCore } from '../src/build.mjs';
import { parseNodes } from '../src/models.mjs';
import { CODEX_SYSTEM_PROMPT_READ, ruleContexts } from '../src/rule-contexts.mjs';
import { writeFile, writeJson } from '../src/util.mjs';
import { guideText } from './guide-text.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (file) => fs.readFileSync(file, 'utf8');
const tmp = fs.mkdtempSync(path.join(TEST_TMP, 'dh776-'));
process.env.HB_HOME = path.join(tmp, 'home');
after(() => removeFolder(tmp));

// An Archon version whose Codex provider was read to prepend systemPrompt, so the Codex-step policy cell is decided by the nodes.
const [READ] = Object.entries(CODEX_SYSTEM_PROMPT_READ).find(([, result]) => result === 'prepends');
const SKILLS = ['ponytail', 'hb-engineering', 'hb-testing', 'hb-project-shape'];
// hb-engineering and hb-testing are the real skills of this repository. Ponytail is a git source that tests cannot reach offline, so
// its stand-in has the size of the real body: 3,027 characters in 29 lines (ponytail 5.3.3 as release hornbook-0.12.162 inlines it).
// shortcut: the size is recorded, not read; measure the body again when the ponytail pin moves.
const PONYTAIL = { chars: 3027, lines: 29 };
const standIn = ({ chars, lines }) => {
  const width = Math.floor((chars - (lines - 1)) / lines);
  const rows = Array(lines).fill('p'.repeat(width));
  rows[lines - 1] += 'p'.repeat(chars - (lines - 1) - width * lines);
  return rows.join('\n');
};
const skillsDir = path.join(tmp, 'skills');
for (const name of ['hb-engineering', 'hb-testing', 'hb-project-shape']) writeFile(path.join(skillsDir, name, 'SKILL.md'), read(path.join(ROOT, 'components/delivery/skills', name, 'SKILL.md')));
writeFile(path.join(skillsDir, 'ponytail/SKILL.md'), `---\nname: ponytail\ndescription: Stand-in of the real size. Use when a step writes code.\n---\n\n${standIn(PONYTAIL)}\n`);

const components = (name) => path.join(ROOT, 'components', name);
const local = (dir, kind, extra) => ({ kind, source: { type: 'local', path: dir }, ...extra });
const APPENDED = '- Sentinel rule: Migrations need a rollback script.';
const POLICY = read(path.join(components('policy'), 'policy.md'));
// The rules for a session, named here on their own, so that a change of the build's list shows.
const SESSION = ['Guide', 'Use hb', 'Backlog', 'Session start', 'Coordinator', 'Reporting', 'Workflow routing', 'Friction', 'Checks between steps', 'Parallel work', 'Optimisation log', 'Project rules'];
const rulesOf = (policy) => policy.split('\n').filter((l) => l.startsWith('- '));
const isSession = (line) => SESSION.some((name) => line.startsWith(`- ${name}:`));
const NODE_CORE = nodeCore(POLICY, [APPENDED]);
let count = 0;
// A local component must stay inside the project that declares it, so a fixture policy is written there.
const projectOf = ({ provider = 'claude', policyText, append, workflows = {}, agents = ['claude', 'codex'] } = {}) => {
  const project = path.join(tmp, `project${count++}`);
  const skills = path.join(project, 'skills');
  fs.cpSync(skillsDir, skills, { recursive: true });
  const policy = path.join(project, 'policy');
  if (policyText !== undefined) writeFile(path.join(policy, 'policy.md'), policyText);
  writeJson(path.join(project, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents,
    ...(append && { policy: { append } }),
    archon: { provider, model: 'm', effort: 'low', workflowSkills: SKILLS },
    components: {
      skills: local(skills, 'skills'), core: local(components('core'), 'plugin'), policy: local(policyText === undefined ? components('policy') : policy, 'policy'),
      workflows: local(components('workflows'), 'workflows', workflows),
    },
  });
  return project;
};

const workflowsOf = (release) => Object.fromEntries(fs.readdirSync(path.join(release.dir, 'archon/hornbook'), { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name !== '.shared')
  .map((e) => [e.name, read(path.join(release.dir, 'archon/hornbook', e.name, `${e.name}.yaml`))]));
const builds = {};
before(async () => {
  for (const provider of ['claude', 'codex']) {
    const release = await buildRelease(projectOf({ provider, append: [APPENDED] }));
    const policy = read(path.join(release.dir, 'policy.md'));
    builds[provider] = { release, policy, core: read(path.join(release.dir, 'claude/hb-core/policy-core.md')), workflows: workflowsOf(release) };
  }
});

// Each AI node of a rendered workflow with the lines of its own text, which a prompt, a loop's prompt and a systemPrompt all sit in.
const aiNodes = (yaml) => {
  const { lines, nodes } = parseNodes(yaml);
  return nodes.filter((n) => n.ai).map((n) => {
    const end = nodes.find((o) => o.line > n.line)?.line ?? lines.length;
    return { id: n.id, lines: lines.slice(n.line, end) };
  });
};
// The text of a node with every line's indentation dropped, so it compares with a core that was inlined at some indentation.
const flat = (lines) => lines.map((l) => l.trim()).join('\n');
const times = (text, part) => text.split(part).length - 1;
// The last non-empty line of a core is its closing line; the rest is the core's rules.
const closingOf = (text) => text.trimEnd().split('\n').pop();
// What a step starts with: its decoded systemPrompt, if it has one, and the lines of its own text.
const systemOf = (node) => node.lines.flatMap((l) => l.match(/^\s*systemPrompt: (".*")$/)?.[1] ?? []).map((v) => JSON.parse(v));
const startText = (node) => [...systemOf(node), flat(node.lines.filter((l) => !/^\s*systemPrompt: /.test(l)))].join('\n');
const allSteps = (workflows) => Object.entries(workflows).flatMap(([workflow, yaml]) => aiNodes(yaml).map((node) => ({ name: `${workflow}.${node.id}`, node, text: startText(node) })));
const prompt = (provider, id) => {
  const node = aiNodes(builds[provider].workflows['hornbook-task']).find((n) => n.id === id);
  assert.ok(node, `hornbook-task has a node ${id}`);
  return flat(node.lines);
};
const stepIds = (provider, re) => aiNodes(builds[provider].workflows['hornbook-task']).map((n) => n.id).filter((id) => re.test(id));
const fixIds = (provider) => stepIds(provider, /^fix-r\d+$/);

for (const provider of ['claude', 'codex']) {
  test(`criterion 1 (${provider}): every AI step of every shipped workflow starts with each policy rule once and with none of the twelve for a session`, () => {
    const { core, workflows } = builds[provider];
    assert.equal(core, policyCore(POLICY, [APPENDED]).text, 'the session-start core is the one DH-777 builds, unchanged');
    const rules = rulesOf(POLICY);
    assert.equal(rules.filter(isSession).length, SESSION.length, 'the shipped policy has each of the twelve');
    const steps = allSteps(workflows);
    for (const workflow of ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck']) assert.ok(steps.some((s) => s.name.startsWith(`${workflow}.`)), `${workflow} has AI steps`);
    assert.ok(fixIds(provider).length > 0 && fixIds(provider).length === stepIds(provider, /^review-r\d+$/).length, 'one fix step for each review round');
    for (const { name, node, text } of steps) {
      for (const line of rules) assert.equal(times(text, line), isSession(line) ? 0 : 1, `${name}: ${line.slice(0, 40)}`);
      for (const rule of SESSION) assert.ok(!text.includes(`\n- ${rule}:`), `${name} holds the session rule ${rule}`);
      assert.ok(!text.includes('coordinator playbook link'), `${name} sends no step to the coordinator playbook`);
      assert.equal(times(text, APPENDED), 1, `${name} holds the appended line once`);
      for (const system of systemOf(node)) {
        const size = system.replace(`\n${APPENDED}\n`, '').length;
        assert.ok(size <= 8000, `${name}: the system prompt of the shipped policy alone is ${size} characters`);
      }
    }
  });

  test(`criterion 2 (${provider}): a rule nobody lists and an appended line reach every step once`, async () => {
    const novel = '- Novel duty: a rule with a name the build does not know.';
    const release = await buildRelease(projectOf({ provider, policyText: `${POLICY.trimEnd()}\n${novel}\n`, append: [APPENDED] }));
    for (const { name, text } of allSteps(workflowsOf(release))) for (const line of [novel, APPENDED]) assert.equal(times(text, line), 1, `${name}: ${line}`);
  });

  test(`criterion 3 (${provider}): no step is told to open a file of rules or to load a skill before it starts`, () => {
    for (const { name, node, text } of allSteps(builds[provider].workflows)) {
      for (const old of ['read it once, on your first try', 'read and follow the skills named below']) assert.ok(!text.includes(old), `${name} holds "${old}"`);
      assert.ok(!node.lines.some((l) => /^\s*(#hb-claude )?skills:.*hb-guide/.test(l)), `${name} lists the guide under skills:`);
    }
  });

  test(`criterion 3 (${provider}): the implement and fix prompts do not name the policy file and hold the yielded-commands rule once`, () => {
    for (const id of ['implement', ...fixIds(provider)]) {
      assert.ok(!prompt(provider, id).includes('.archon/workflows/hornbook/.shared/policy.md'), `${id} names no policy file`);
      assert.equal(times(prompt(provider, id), 'host continuation facility'), 1, `${id} holds the yielded-commands rule once`);
    }
  });

  test(`closing line (${provider}): it stands once in every step, names files the build writes and both paths of the guide`, () => {
    const { release, core, workflows } = builds[provider];
    const closing = closingOf(NODE_CORE);
    assert.ok(closing.includes(NODE_CORE_MARK), 'hb doctor finds the step rules by it');
    for (const file of ['archon/hornbook/.shared/policy.md', 'skills/hb-guide/SKILL.md']) assert.ok(fs.existsSync(path.join(release.dir, file)), `the build writes ${file}`);
    for (const surface of ['.claude', '.agents']) assert.ok(closing.includes(`\`${surface}/skills/hb-guide/SKILL.md\``), `names the guide under ${surface}`);
    assert.ok(!closing.includes('hb-core'), 'names no file of the Claude hook');
    assert.ok(closingOf(core).includes('.claude/skills/hb-core/policy.md'), 'the session hook keeps its own closing line');
    for (const { name, text } of allSteps(workflows)) assert.equal(times(text, closing), 1, `${name} holds the closing line once`);
  });

  // RC4 of the review: hb doctor read a prompt that names `.shared/policy.md` as holding the policy, which these prompts no longer do.
  test(`doctor (${provider}): the policy step cell counts the node core, so every AI node of the built workflows has the policy`, () => {
    const { workflows } = builds[provider];
    const policyStep = (yamls) => ruleContexts({ release: { agents: ['claude', 'codex'], skills: {}, tools: { archon: { version: READ } } }, workflows: yamls })
      .find((r) => r.rule === 'policy')[`${provider}Step`];
    const total = Object.values(workflows).reduce((sum, yaml) => sum + aiNodes(yaml).length, 0);
    const cell = policyStep(workflows);
    assert.equal(cell.state, 'advisory', cell.reason);
    assert.ok(cell.reason.includes(`(${total})`), `${cell.reason}: counts all ${total} AI nodes`);
    // Without the core's closing line the implement and fix steps are the gap, so the cell reads the core and nothing else.
    const bare = policyStep({ ...workflows, 'hornbook-task': workflows['hornbook-task'].replaceAll(NODE_CORE_MARK, 'a file') });
    assert.equal(bare.state, 'partial');
    assert.deepEqual(bare.without, ['implement', 'implement-continue', ...fixIds(provider)].map((id) => `hornbook-task.${id}`));
  });

  // The cap keeps a reserve of about 1,000 characters above the prompt, so a change adding a few sentences leaves this test alone;
  // a change that uses the reserve up raises the cap by about 1,000 (the history stays in git and the tasks).
  test(`criterion 5 (${provider}): the implement prompt with the real skill sizes is at most 36,000 characters`, (t) => {
    const yaml = builds[provider].workflows['hornbook-task'];
    const lines = yaml.split('\n');
    const start = lines.findIndex((l) => /^ {6}prompt: \|$/.test(l));
    const end = lines.findIndex((l, i) => i > start && l.trim() && !l.startsWith(' '.repeat(8)));
    const size = lines.slice(start + 1, end).join('\n').length;
    t.diagnostic(`the implement prompt is ${size} characters of 36,000`);
    assert.ok(size > 10000 && size <= 36000, `the implement prompt is ${size} characters`);
  });
}

test('the whole policy file stays in the release and no rendered workflow holds a marker', () => {
  for (const provider of ['claude', 'codex']) {
    const { release, policy, workflows } = builds[provider];
    assert.equal(read(path.join(release.dir, 'archon/hornbook/.shared/policy.md')), policy);
    for (const [name, yaml] of Object.entries(workflows)) assert.ok(!yaml.includes('{{'), `${name} holds a marker or token`);
  }
});

test('a policy with no Further rules line reaches every step whole, with no closing line and no warning', async (t) => {
  const text = '# Whole policy\n\n- One: first.\n- Guide: second.\n';
  const warn = t.mock.method(console, 'error', () => {});
  const release = await buildRelease(projectOf({ policyText: text, append: [APPENDED], workflows: { include: ['.shared', 'hornbook-task'] } }));
  const whole = `${text}\n${APPENDED}\n`;
  assert.equal(nodeCore(text, [APPENDED]), whole);
  for (const { name, node, text: own } of allSteps(workflowsOf(release))) {
    assert.equal(times(own, flat(whole.trimEnd().split('\n'))), 1, name);
    for (const system of systemOf(node)) assert.equal(system, whole, name);
    assert.ok(!own.includes(NODE_CORE_MARK), `${name} names no section that is not there`);
  }
  // The build's warnings for workflows without # hb:about lines (DH-1421) are not this file's subject.
  assert.deepEqual(warn.mock.calls.map((c) => c.arguments.join(' ')).filter((w) => !w.includes('# hb:about')), []);
});

test('the step rules leave out a session rule with the lines under it, on either side of the heading, and keep everything else in its order', () => {
  const policy = '# Fixture policy\n\nIntro.\n\n- Guide: for a session.\n  - its detail\n\n  its second paragraph\n- One: first.\n  - kept detail\n- Reporting: for a session.\n\nWords between.\n\n## Further rules\n\n- Friction: for a session.\n- Backlog hygiene: another name.\n- Two: second.\n';
  const text = nodeCore(policy, ['- Backlog: appended by the project.']);
  assert.equal(text, `# Fixture policy\n\nIntro.\n\n- One: first.\n  - kept detail\n\nWords between.\n\n- Backlog hygiene: another name.\n- Two: second.\n\n- Backlog: appended by the project.\n\n${closingOf(NODE_CORE)}\n`);
});

test('a Codex-only project is sent to a policy file its build writes: the implement and fix prompts name no file of the Claude hook', async () => {
  const release = await buildRelease(projectOf({ provider: 'codex', agents: ['codex'], workflows: { include: ['.shared', 'hornbook-task'] } }));
  assert.ok(!fs.existsSync(path.join(release.dir, 'claude')), 'a Codex-only build writes no Claude folder, so the hook copy of the policy is absent');
  assert.ok(fs.existsSync(path.join(release.dir, 'archon/hornbook/.shared/policy.md')), 'and the workflow folder holds the whole policy');
  const yaml = read(path.join(release.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'));
  const nodes = aiNodes(yaml).filter((n) => n.id === 'implement' || /^fix-r\d+$/.test(n.id));
  assert.ok(nodes.length >= 2);
  for (const node of nodes) {
    const text = flat(node.lines);
    assert.equal(times(text, closingOf(NODE_CORE)), 1, `${node.id} names the shared policy file`);
    assert.ok(!text.includes('hb-core'), `${node.id} names no file of the Claude hook`);
  }
});

test('the marker takes the line indentation, drops no text and must stand alone on its line', () => {
  const core = '# Core\n\n- One: first.\n';
  const out = inlinePolicyCore('nodes:\n  - id: a\n    prompt: |\n      Before.\n      {{policy-core}}\n      After.\n', 'x.yaml', core);
  assert.equal(out, 'nodes:\n  - id: a\n    prompt: |\n      Before.\n      # Core\n\n      - One: first.\n      After.\n');
  for (const line of ['      say {{policy-core}}', '      {{policy-core}} now', '      {{policy-core:x}}']) {
    assert.throws(() => inlinePolicyCore(`nodes:\n  - id: a\n    prompt: |\n${line}\n`, 'x.yaml', core), /x\.yaml: a: \{\{policy-core\}\} must stand alone on its line/, line);
  }
});

// A project with only the core plugin and a policy component: the refusal comes before any workflow is rendered.
const projectWithoutWorkflows = (options) => {
  const project = projectOf(options);
  const manifest = JSON.parse(read(path.join(project, 'harness.json')));
  delete manifest.components.workflows;
  writeJson(path.join(project, 'harness.json'), manifest);
  return project;
};
const FIXTURE = '# Fixture policy\n\n- One: first.\n\n## Further rules\n\n- Two: second.\n';
const rejects = (options, ...parts) => assert.rejects(() => buildRelease(projectWithoutWorkflows(options)), (err) => {
  for (const part of parts) assert.ok(err.message.includes(part), `${part}: ${err.message}`);
  return true;
});

test('criterion 4: a dollar sign or a double brace in the policy text stops the build and names the policy and the text', async () => {
  await buildRelease(projectWithoutWorkflows({ policyText: FIXTURE }));
  await rejects({ policyText: '# Policy\n\n- Cost: pay $5 first.\n' }, 'policy component policy (policy.md)', 'a dollar sign', '- Cost: pay $5 first.');
  await rejects({ policyText: '# Policy\n\n- Name: use {{name}} here.\n' }, 'policy component policy (policy.md)', 'a template token', '- Name: use {{name}} here.');
  await rejects({ policyText: '# Policy\n\n- Close: ends with }} only.\n' }, 'a template token', '- Close: ends with }} only.');
  await rejects({ policyText: `# Policy\n\n- Long: ${'a'.repeat(400)} $HOME ${'b'.repeat(400)}\n` }, 'a dollar sign', 'a'.repeat(70), '$HOME', 'b'.repeat(70));
});

test('criterion 4: a dollar sign or a double brace in a policy.append line stops the build and names the line', async () => {
  const policyText = FIXTURE;
  await rejects({ policyText, append: ['- Fine: nothing special.', '- Env: read $HOME first.'] }, 'harness.json policy.append line 2', 'a dollar sign', '- Env: read $HOME first.');
  await rejects({ policyText, append: ['- Token: {{token}} here.'] }, 'harness.json policy.append line 1', 'a template token', '- Token: {{token}} here.');
  await rejects({ policyText, append: ['- Token: ends }}'] }, 'policy.append line 1', 'a template token');
});

test('criterion 4: a recovery rebuild never refuses the policy an older builder accepted', async () => {
  const project = projectWithoutWorkflows({ policyText: FIXTURE });
  await buildRelease(project);
  const manifest = JSON.parse(read(path.join(project, 'harness.json')));
  writeJson(path.join(project, 'harness.json'), { ...manifest, policy: { append: ['- Env: read $HOME first.'] } });
  await assert.rejects(() => buildRelease(project, { outDir: path.join(tmp, 'plain') }), /policy\.append line 1/);
  const recovered = await buildRelease(project, { outDir: path.join(tmp, 'recovery'), recovery: true });
  assert.ok(read(path.join(recovered.dir, 'policy.md')).includes('$HOME'));
});

test('the customising page names the twelve rules for a session, and the documentation says the build stops on $ and a double brace', () => {
  const line = read(path.join(ROOT, 'docs/guide/customising.md')).split('\n').find((l) => l.includes('How a step receives the policy'));
  for (const rule of SESSION) assert.ok(line.includes(rule), `docs/guide/customising.md names ${rule}`);
  for (const text of [guideText(), read(path.join(ROOT, 'docs/readme-reference.md'))]) assert.match(text, /dollar sign or a double brace[^.]*stops the build/);
});
