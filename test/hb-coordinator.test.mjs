// The hb-coordinator skill: shipped beside hb-delivery on both surfaces, named by the policy and hb-delivery, and never
// given to a workflow node.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildRelease } from '../src/build.mjs';
import { readJson, walk, writeJson } from '../src/util.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { guideText } from './guide-text.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
const SOURCE = 'components/delivery/skills/hb-coordinator/SKILL.md';
const profile = readJson(path.join(REPO, 'profiles/default/hornbook.json'));

test('a release ships hb-coordinator byte-identical on the Claude and Codex surfaces', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-coordinator-'));
  const component = (name) => path.join(REPO, 'components', name);
  writeJson(path.join(dir, 'harness.json'), {
    name: 'fixture', version: '1.0.0', agents: ['claude', 'codex'],
    archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: [] },
    checks: { ok: 'node -e 0' },
    components: {
      core: { kind: 'plugin', source: { type: 'local', path: component('core') } },
      policy: { kind: 'policy', source: { type: 'local', path: component('policy') } },
      // The skills the default profile installs for Codex, so the test fails when the profile stops naming the skill.
      delivery: { kind: 'plugin', source: { type: 'local', path: component('delivery') }, codexSkills: profile.components.delivery.codexSkills },
    },
  });
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  for (const surface of ['claude/hb-delivery/skills/hb-coordinator', 'skills/hb-coordinator']) {
    const rendered = fs.readFileSync(path.join(built.dir, surface, 'SKILL.md'), 'utf8');
    assert.equal(rendered, read(SOURCE), surface);
    const rule = rendered.split('\n').find(line => line.includes('one safe command'));
    assert.ok(rule, 'missing guidance for a person who must run a command');
    assert.ok(read('docs/guide/roles.md').includes(rule), 'docs/guide/roles.md');
  }
  assert.deepEqual(readJson(path.join(built.dir, 'release.json')).skills['hb-coordinator'], { surfaces: ['codex'], component: 'delivery', reuse: false });
});

test('no workflow step gets the skill', () => {
  assert.ok(profile.components.delivery.codexSkills.includes('hb-coordinator'));
  assert.equal(profile.archon.workflowSkills.includes('hb-coordinator'), false);
  const workflows = path.join(REPO, 'components/workflows');
  for (const f of walk(workflows)) assert.equal(fs.readFileSync(path.join(workflows, f), 'utf8').includes('hb-coordinator'), false, f);
});

test('the skill names each duty with its reason and the tools for it', () => {
  const skill = read(SOURCE);
  assert.match(skill, /^---\nname: hb-coordinator\ndescription: "Required: load this skill whenever you act as coordinator in a project that uses the Hornbook harness \(hb\), and read it again after every hb update\. [^\n"]*"\n---\n/, 'front matter with a one-line quoted description that opens with the required sentence');
  assert.match(skill, /A workflow step with one assignment does not act on it\./);
  const duties = skill.split('\n').filter((l) => l.startsWith('- **'));
  assert.ok(duties.length >= 21, `at least 21 duties, found ${duties.length}`);
  // DH-1637: the deliverables duty names the commands that show a task's handoff.
  const kept = duties.find((d) => d.includes('`hb deliverables list'));
  for (const phrase of ['`hb run --check', '`deliverables`', '`hb deliverables protect', '`incomplete`']) assert.ok(kept?.includes(phrase), phrase);
  assert.ok(skill.includes('`hb projects` lists every project this hb has run in'));
  // The coordinator leads the person through the process visually, from the command that supplies the data.
  // DH-2306: scope and progress are shown visually every time, not only in multi-step reports.
  const visual = ['Whenever you tell a person about scope or progress', 'a diagram or chart widget where the host has one, otherwise a table, never as a paragraph'];
  for (const phrase of ['show the person its steps once', ...visual,
    '`hb report --flow`', "Keep the host's task list current", 'what waits on the person comes first']) assert.ok(skill.includes(phrase), phrase);
  const report = read('components/delivery/skills/hb-report/SKILL.md');
  for (const phrase of ['show the person its steps once', ...visual, 'never as a paragraph', '`hb report --flow`', "Keep the host's task list current", 'what waits on the person comes first']) assert.ok(report.includes(phrase), `hb-report: ${phrase}`);
  for (const d of duties) assert.match(d, / Reason: \S/, d.slice(0, 60));
  for (const phrase of [
    'the one goal at the head of `docs/goals.md` and measure your own work against it', 'how what the project builds is structured', 'how it looks and how a person uses it', 'product owner still decides what the product does',
    'hb task goal-fit <id> yes|partly|no', '`docs/goals.md`',
    'triage the open tasks against the goals', 'in groups and not one by one', 'only where you hold the PO role or a recorded PO delegation',
    'where `hb task close` exists', '`CLOSED`', 'hb task ready <id> --channel "<words>" --decline', '`hb task reject` is something else',
    'Build a READY task before you groom another', 'when no task is READY, grooming is the way forward',
    'Where `hb pump` exists', 'otherwise start the next build or groom yourself as soon as a place frees',
    'Where `hb lane` exists', 'otherwise integrate one task at a time',
    'find the structural cause', 'as a report, not as the decision',
    'keep `hb watch --all`', 'start the watch again after any RESULT line other than `RESULT: settled`',
  ]) assert.ok(skill.includes(phrase), phrase);
  // Commands that other changes add are named only as "where ... exists", so the skill is true with or without them.
  // The one exception is the command that starts a stopped pump, which has to be runnable as it stands (DH-3132).
  const parts = skill.split('`hb pump --as <you> --land --continuous --detach`');
  assert.equal(parts.length, 2, 'the skill names the start of a stopped pump once');
  const later = [...parts.join('').matchAll(/`hb (?:pump|lane|task close)\b[^`]*`/g)];
  assert.equal(later.length, 3);
  for (const m of later) assert.equal(parts.join('').slice(m.index - 6, m.index).toLowerCase(), 'where ', m[0]);
});

test('the skill has the coordinator tell the person which gaps it filled, and go on', () => {
  const duty = read(SOURCE).split('\n').find((l) => l.startsWith("- **Answer for the project's goal.**"));
  for (const phrase of ["fill a gap in a person's request yourself", "answered line in the task's Open Questions", 'tell the person once in the chat', 'the other choice',
    'go on without waiting', 'Silence is no approval', 'a choice only the person can make stays a question']) assert.ok(duty.includes(phrase), phrase);
});

test('the policy, hb-delivery and the agent guide point at the skill once and do not copy it', () => {
  const line = "- Coordinator: a coordinating session also loads the `hb-coordinator` skill, which holds the coordinator's duties, and follows it; a workflow node does not load it.";
  assert.equal(read('components/policy/policy.md').split('\n').filter((l) => l === line).length, 1);
  const delivery = read('components/delivery/skills/hb-delivery/SKILL.md');
  // Once in "Start of a session", once in the role table's list of required skills.
  assert.equal(delivery.split('hb-coordinator').length - 1, 1);
  assert.ok(delivery.includes('(coordinator-playbook.md#coordinator-session)'));
  const playbook = read('components/delivery/skills/hb-delivery/coordinator-playbook.md');
  const start = playbook.split('## Coordinator session')[1].split('\n## ')[0];
  assert.match(start, /A coordinating session also loads the `hb-coordinator` skill/);
  assert.match(read('docs/agent-guide.md'), /`hb-coordinator` for the coordinator's duties/);
  for (const f of ['docs/guide.md', 'docs/readme-reference.md']) assert.match(f === 'docs/guide.md' ? guideText() : read(f), /`hb-coordinator` skill/, f);
  // The pointer lines and the two paragraphs about the skill name no command; other text of these files may.
  const about = [start.split('\n').find((l) => l.includes('hb-coordinator')), read('docs/agent-guide.md').split('\n').find((l) => l.includes('hb-coordinator')),
    guideText().split("### The coordinator's duties")[1].split('\n### ')[0], read('docs/readme-reference.md').split('\n').find((l) => l.includes('`hb-coordinator` skill'))];
  for (const text of [line, ...about]) assert.doesNotMatch(text, /`hb /, text.slice(0, 60));
});

// DH-1348: the coordinator never runs the whole suite; a build runs the quick and changed tiers and only the lane the whole suite.
test('the skill, the playbook and docs/testing.md say only the lane runs the whole suite', () => {
  const rule = 'A coordinator never runs the whole suite; only the lane runs it.';
  for (const f of [SOURCE, 'components/delivery/skills/hb-delivery/coordinator-playbook.md', 'docs/testing.md']) assert.ok(read(f).includes(rule), f);
  const testing = read('docs/testing.md').split('\n').find((l) => l.includes(rule));
  assert.match(testing, /quick and changed tiers of `checkTiers`/);
  for (const f of [SOURCE, 'components/delivery/skills/hb-delivery/coordinator-playbook.md']) assert.match(read(f), /`acceptanceChecks`/, f);
});

// DH-2617: the shipped duty carries its limits, on its line or below the card, and offers no command for the comparison.
// DH-2628: the one command it names holds an existing task from its groom before the proposals are asked for, and clears that hold.
test('the skill has the coordinator compare independent solutions before an uncertain choice', () => {
  const [card, detail = ''] = read(SOURCE).split('\n## Where the detail lives');
  const duty = card.split('\n').find((l) => l.startsWith('- **Compare independent solutions'));
  const text = `${duty}\n${detail.split('\n### ').find((s) => s.startsWith('Compar')) ?? ''}`;
  for (const phrase of [
    'without waiting to be asked', 'obvious repair', 'same outcome, constraints and comparison criteria', "before anyone sees another's proposal",
    'same small, safe experiment', 'untested hypotheses', 'With one worker', 'without authorized delegation', 'to the owner', 'recorded delegation',
    'remaining uncertainty', 'independent review', 'workflow step never starts one', 'only when its own invocation conditions hold',
  ]) assert.ok(text.includes(phrase), phrase);
  const hold = text.indexOf('`hb task groom-hold <id> --reason "<why>"');
  assert.ok(hold >= 0 && hold < text.indexOf('same outcome, constraints'), 'hold the task before asking for proposals');
  assert.ok(text.indexOf('`--clear`') > text.indexOf('remaining uncertainty'), 'clear the hold once the decision is in the task');
  assert.doesNotMatch(text.replace(/`hb task groom-hold [^`]*`/g, ''), /`(?:hb|\/)/, 'no command for the comparison');
  assert.match(text, /For example, /);
});

// DH-2871: what the shipped skill already says stands here once: the rule history names who set it and when, and the rules hold only what this project adds.
test("the rule history names the skill's duties in one section, and the project's rules hold its limits on private conversations and ask for nobody's words", () => {
  const rules = read('docs/coordinator-rules.md');
  const sections = rules.split(/\n(?=##+ )/).filter((s) => s.includes('Private conversations never reach the public repository or anything published from it'));
  assert.equal(sections.length, 1, 'one section holds the rule on private conversations');
  const [section] = sections;
  const history = read('docs/rule-history.md');
  const duties = history.split(/\n(?=##+ )/).filter((s) => s.includes('| Duty in the skill |'));
  assert.equal(duties.length, 1, 'one section holds the duties and their origins');
  assert.ok(history.includes('Tracked by DH-2585'), 'the origin of the rule on private conversations');
  for (const [duty, ...ids] of [
    ['Offer useful disabled components', 'DH-2126', 'DH-2456'], ['When only a person can decide or act', 'DH-1114', 'DH-1115', 'DH-1116'], ['Listen for project events', 'DH-2453'],
    ['Hornbook UI', 'DH-1545'], ['visually', 'DH-2306'], ['Keep every change in line with the goals', 'DH-2425'],
    ['Compare independent solutions', 'DH-2617'], ['Keep watching every build until it settles', 'DH-1585'],
  ]) {
    const row = duties[0].split('\n').find((l) => l.startsWith('|') && l.includes(duty));
    for (const id of ids) assert.ok(row?.includes(id), `${duty}: ${id}`);
  }
  for (const phrase of ['Never infer authorization', '`--words`', '`--channel`', 'exact evidence', 'The task ledger is private: there a summary is the normal form', 'short exact words are allowed where a gate needs them', '`keepQuotes`', 'guide/handover-summary.md', 'independent review requirements still apply'])
    assert.ok(section.includes(phrase), phrase);
  // DH-2979: AGENTS.md says the same of a receipt, and keeps every other text free of quotations.
  const [details] = read('AGENTS.md').split('\n').filter((l) => l.startsWith('- **Private details.**'));
  for (const phrase of ['Never include private chat quotations', "only a receipt on the private ledger may hold short exact words where a gate needs them"]) assert.ok(details.includes(phrase), phrase);
  for (const text of [rules, history]) assert.doesNotMatch(text, /record (?:their|a person's|the person's|its|the owner's) (?:exact )?words|with (?:their|its) (?:exact )?words/i);
});
