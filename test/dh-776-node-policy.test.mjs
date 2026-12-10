// DH-776: the implement loop and every fix step get the node core (the session core DH-777 builds for the hook plus the Unsafe commands
// and Yielded commands rules, the PO's reading of criterion 1) as prompt text, every other AI node gets the whole policy as systemPrompt,
// and the build refuses policy text that Archon would rewrite in a prompt.
// Offline: the real components and workflows are built into a temporary folder for each provider; no Archon, no network.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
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
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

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
writeFile(path.join(skillsDir, 'ponytail/SKILL.md'), `---\nname: ponytail\ndescription: stand-in of the real size\n---\n\n${standIn(PONYTAIL)}\n`);

const components = (name) => path.join(ROOT, 'components', name);
const local = (dir, kind, extra) => ({ kind, source: { type: 'local', path: dir }, ...extra });
const APPENDED = '- Sentinel rule: Migrations need a rollback script.';
// The shipped policy: the session core is what stands above its `## Further rules` line; the node core adds these two lines from below it.
const POLICY = read(path.join(components('policy'), 'policy.md'));
const rule = (name) => POLICY.split('\n').find((l) => l.startsWith(`- ${name}:`));
const UNSAFE = rule('Unsafe commands');
const YIELDED = rule('Yielded commands');
const NODE_CORE = nodeCore(POLICY, [APPENDED]).text;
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

const builds = {};
before(async () => {
  for (const provider of ['claude', 'codex']) {
    const release = await buildRelease(projectOf({ provider, append: [APPENDED] }));
    const policy = read(path.join(release.dir, 'policy.md'));
    const workflows = Object.fromEntries(fs.readdirSync(path.join(release.dir, 'archon/hornbook'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name !== '.shared')
      .map((e) => [e.name, read(path.join(release.dir, 'archon/hornbook', e.name, `${e.name}.yaml`))]));
    builds[provider] = { release, policy, core: read(path.join(release.dir, 'claude/hb-core/policy-core.md')), workflows };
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
const withoutClosing = (text) => text.trimEnd().split('\n').slice(0, -1).join('\n').trimEnd();
const prompt = (provider, id) => {
  const node = aiNodes(builds[provider].workflows['hornbook-task']).find((n) => n.id === id);
  assert.ok(node, `hornbook-task has a node ${id}`);
  return flat(node.lines);
};
const stepIds = (provider, re) => aiNodes(builds[provider].workflows['hornbook-task']).map((n) => n.id).filter((id) => re.test(id));
const fixIds = (provider) => stepIds(provider, /^fix-r\d+$/);

for (const provider of ['claude', 'codex']) {
  test(`criterion 1 (${provider}): the implement prompt and every fix prompt hold the node core exactly once`, () => {
    const { core } = builds[provider];
    assert.ok(UNSAFE && YIELDED, 'the shipped policy holds both named rules');
    assert.equal(core, policyCore(POLICY, [APPENDED]).text, 'the session-start core is the one DH-777 builds, unchanged');
    assert.ok(!core.includes(UNSAFE) && !core.includes(YIELDED), 'the session core holds neither further rule');
    assert.equal(withoutClosing(NODE_CORE.replace(`${UNSAFE}\n${YIELDED}\n`, '')), withoutClosing(core), 'the node core is the session core and the two rules, with its own closing line, nothing else');
    assert.notEqual(closingOf(NODE_CORE), closingOf(core), 'the node core has its own closing line');
    assert.ok(NODE_CORE.indexOf(UNSAFE) < NODE_CORE.indexOf(YIELDED) && NODE_CORE.indexOf(YIELDED) < NODE_CORE.indexOf(APPENDED), 'the rules come before the appended lines');
    const text = flat(NODE_CORE.trimEnd().split('\n'));
    const fixes = fixIds(provider);
    assert.equal(fixes.length, stepIds(provider, /^review-r\d+$/).length, 'one fix step for each review round');
    assert.ok(fixes.length > 0);
    for (const id of ['implement', ...fixes]) {
      assert.equal(times(prompt(provider, id), text), 1, `${id} holds the node core once`);
      for (const line of [UNSAFE, YIELDED, APPENDED]) assert.equal(times(prompt(provider, id), line), 1, `${id} holds ${line.slice(0, 24)} once`);
    }
  });

  test(`criterion 2 (${provider}): every AI node of every shipped workflow holds the whole policy as systemPrompt or the node core`, () => {
    const { policy, workflows } = builds[provider];
    const text = flat(NODE_CORE.trimEnd().split('\n'));
    for (const workflow of ['hornbook-task', 'hornbook-groom', 'hornbook-adjudicate', 'hornbook-recheck']) assert.ok(aiNodes(workflows[workflow]).length > 0, `${workflow} has AI nodes`);
    for (const [workflow, yaml] of Object.entries(workflows)) {
      for (const node of aiNodes(yaml)) {
        const system = node.lines.flatMap((l) => l.match(/^\s*systemPrompt: (".*")$/)?.[1] ?? []).map((v) => JSON.parse(v));
        const whole = system.length === 1 && system[0] === policy;
        const inline = times(flat(node.lines), text) === 1;
        assert.ok(whole !== inline, `${workflow}: ${node.id} holds ${whole && inline ? 'both' : 'neither'} the whole policy as systemPrompt and the node core`);
      }
    }
  });

  test(`criterion 3 (${provider}): the implement and fix prompts do not name the policy file and hold the yielded-commands rule once`, () => {
    for (const id of ['implement', ...fixIds(provider)]) {
      assert.ok(!prompt(provider, id).includes('.archon/workflows/hornbook/.shared/policy.md'), `${id} names no policy file`);
      assert.equal(times(prompt(provider, id), 'host continuation facility'), 1, `${id} holds the yielded-commands rule once`);
    }
  });

  test(`closing line (${provider}): the node core names the policy file the build writes for workflow steps, not the Claude hook's copy, and lists no rule it holds`, () => {
    const { release, core } = builds[provider];
    const closing = closingOf(NODE_CORE);
    assert.match(closing, /`policy\.md` in the `\.shared` folder of `\.archon\/workflows\/hornbook`/, 'names the shared policy file');
    assert.ok(fs.existsSync(path.join(release.dir, 'archon/hornbook/.shared/policy.md')), 'the build writes the file the closing line names');
    assert.ok(!closing.includes('hb-core') && !closing.includes('.claude/'), 'names no Claude-only path');
    assert.ok(!/unsafe commands|yielded commands/i.test(closing), 'lists no rule the node core holds');
    assert.ok(closingOf(core).includes('.claude/skills/hb-core/policy.md'), 'the session hook keeps its own closing line');
    for (const id of ['implement', ...fixIds(provider)]) assert.equal(times(prompt(provider, id), closing), 1, `${id} holds the closing line once`);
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

  // Shortening the engineering and testing guidance gave each fixture an initial reserve of at least 1,000 characters.
  // Later instructions can use that reserve within the 29,950-character cap; DH-1243 raised it from 25,000 and DH-1358 from 26,000 for shared test-practice rules, DH-1436
  // from 26,400 for the Kind-of-work paragraph that scopes the code rules to code and tests, DH-1435 from 27,200 for the hb-project-shape rules, DH-1538 from 29,000 for the hb-testing wait-loop deadline rule, DH-1635 from 29,100 for the deliverables declaration line, DH-1644 from 29,350 for the hb-testing worker-budget rule, DH-1778 from 29,450 for the hb-testing tree-wide rule sentence, and DH-1732 from 29,700 for the hb-project-shape check-file time limit and test-scratch rule.
  test(`criterion 5 (${provider}): the implement prompt with the real skill sizes is at most 29,950 characters`, (t) => {
    const yaml = builds[provider].workflows['hornbook-task'];
    const lines = yaml.split('\n');
    const start = lines.findIndex((l) => /^ {6}prompt: \|$/.test(l));
    const end = lines.findIndex((l, i) => i > start && l.trim() && !l.startsWith(' '.repeat(8)));
    const size = lines.slice(start + 1, end).join('\n').length;
    t.diagnostic(`the implement prompt is ${size} characters of 29,950`);
    assert.ok(size > 10000 && size <= 29950, `the implement prompt is ${size} characters`);
  });
}

test('the whole policy file stays in the release and no rendered workflow holds a marker', () => {
  for (const provider of ['claude', 'codex']) {
    const { release, policy, workflows } = builds[provider];
    assert.equal(read(path.join(release.dir, 'archon/hornbook/.shared/policy.md')), policy);
    for (const [name, yaml] of Object.entries(workflows)) assert.ok(!yaml.includes('{{'), `${name} holds a marker or token`);
  }
});

// The nodes of a hornbook-task built from a fixture policy, and the warnings the build printed.
const buildFixture = async (t, text) => {
  const warn = t.mock.method(console, 'error', () => {});
  const release = await buildRelease(projectOf({ policyText: text, workflows: { include: ['.shared', 'hornbook-task'] } }));
  const yaml = read(path.join(release.dir, 'archon/hornbook/hornbook-task/hornbook-task.yaml'));
  const nodes = aiNodes(yaml).filter((n) => n.id === 'implement' || /^fix-r\d+$/.test(n.id));
  assert.ok(nodes.length >= 2);
  // The build's warnings for workflows without # hb:about lines (DH-1421) are not this file's subject.
  return { nodes, warnings: warn.mock.calls.map((c) => c.arguments.join(' ')).filter((w) => !w.includes('# hb:about')) };
};

test('a policy with no Further rules line is the whole core of the implement and fix prompts, with no warning', async (t) => {
  const text = '# Whole policy\n\n- One: first.\n- Two: second.\n';
  const { nodes, warnings } = await buildFixture(t, text);
  for (const node of nodes) assert.equal(times(flat(node.lines), flat(text.trimEnd().split('\n'))), 1, node.id);
  assert.equal(nodeCore(text).text, text, 'the whole policy and nothing after it: no closing line points to a section that is not there');
  assert.deepEqual(warnings, []);
});

const HEAD = '# Fixture policy\n\n- One: first.\n\n';
const BELOW = { unsafe: '- Unsafe commands: do not delete what you did not create.', yielded: '- Yielded commands: wait for the result.', other: '- Two: second.' };

test('the node core adds the Unsafe commands and Yielded commands rules from below the heading, and the session core stays as it was', () => {
  const policy = `${HEAD}## Further rules\n\n${BELOW.other}\n${BELOW.yielded}\n${BELOW.unsafe}\n`;
  const session = policyCore(policy, ['- Mine: appended.']);
  const node = nodeCore(policy, ['- Mine: appended.']);
  assert.deepEqual(node.missing, []);
  assert.ok(!session.text.includes(BELOW.unsafe) && !session.text.includes(BELOW.yielded));
  assert.equal(withoutClosing(node.text), withoutClosing(session.text).replace('- One: first.\n', `- One: first.\n${BELOW.unsafe}\n${BELOW.yielded}\n`), 'the two rules follow the policy text above the heading, in the order of NODE_RULES, and nothing else changes');
  assert.equal(closingOf(node.text), closingOf(NODE_CORE), 'the node closing line is the same for every policy with the heading');
  assert.ok(!node.text.includes(BELOW.other), 'no other rule from below the heading');
});

test('a policy with the heading but without a named rule below it gives the session core alone and one warning naming what is missing', async (t) => {
  for (const [below, named] of [[BELOW.other, ['"Unsafe commands" and "Yielded commands"']], [`${BELOW.unsafe}\n${BELOW.other}`, ['"Yielded commands"']], [`${BELOW.yielded}\n${BELOW.other}`, ['"Unsafe commands"']]]) {
    const text = `${HEAD}## Further rules\n\n${below}\n`;
    const node = nodeCore(text);
    assert.equal(withoutClosing(node.text), withoutClosing(policyCore(text).text), 'the session core alone');
    assert.equal(node.missing.length, named[0].split(' and ').length);
    const { nodes, warnings } = await buildFixture(t, text);
    for (const n of nodes) assert.equal(times(flat(n.lines), flat(node.text.trimEnd().split('\n'))), 1, n.id);
    assert.equal(warnings.length, 1, warnings.join('\n'));
    assert.ok(warnings[0].includes(named[0]) && warnings[0].includes('Further rules'), warnings[0]);
    t.mock.restoreAll();
  }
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

// DH-878 moved the hb-archon skill to components/authoring on main, so this branch and the lane that merges main both pass.
const HB_ARCHON = ['components/authoring/hb-archon/SKILL.md', 'components/delivery/skills/hb-archon/SKILL.md'].find((f) => fs.existsSync(path.join(ROOT, f)));

test('the documentation says how each kind of step receives the policy and the build refusal, and no longer says loop nodes read the policy file', () => {
  assert.ok(HB_ARCHON, 'the hb-archon skill is in components/authoring or components/delivery/skills');
  for (const file of ['docs/capabilities.md', HB_ARCHON, 'docs/guide.md']) {
    const text = file === 'docs/guide.md' ? guideText() : read(path.join(ROOT, file));
    assert.match(text, /node core/, `${file} names the node core`);
    assert.match(text, /whole policy.*`systemPrompt`/, `${file} says the other AI steps get the whole policy as systemPrompt`);
    assert.doesNotMatch(text, /loop nodes read|tells the agent to read `\.shared\/policy\.md`/i, `${file} no longer says loop nodes read the policy file`);
  }
  for (const file of ['docs/guide.md', 'docs/readme-reference.md']) {
    assert.match(file === 'docs/guide.md' ? guideText() : read(path.join(ROOT, file)), /dollar sign or a double brace[^.]*stops the build/, `${file} says the build stops on $ and a double brace`);
  }
});
