// The role card of hb start (DH-2871): each role's rules whole, up to the heading where their detail begins, and short
// enough that an agent reads all of them. The cards are read from what the real hb start prints.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fixtures, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const ROLES = ['hb-coordinator', 'hb-po', 'hb-owner', 'hb-implementer'];
const shipped = (skill) => fs.readFileSync(path.join(ROOT, `components/delivery/skills/${skill}/SKILL.md`), 'utf8');

// The four cards an agent with every role gets, by skill, each with its `---` line. `skills`: the installed texts.
function cards(skills) {
  const { project } = fixtures.ready();
  task(project, ['role-default', ...['coordinator', 'po', 'owner', 'implementer'].map((role) => `${role}=claude:coord`), '--channel', 'chat: every role'], { as: 'human:robert' });
  for (const [name, text] of Object.entries(skills)) {
    fs.mkdirSync(path.join(project, '.agents/skills', name), { recursive: true });
    fs.writeFileSync(path.join(project, '.agents/skills', name, 'SKILL.md'), text);
  }
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'fx-1.0.0' }));
  const env = { ...process.env, HB_HOME: fs.mkdtempSync(path.join(TEST_TMP, 'hb-role-card-')) };
  for (const name of ['HB_INTEGRATION_BRANCH', 'HB_ACTOR', 'HB_READONLY', 'HB_PASS_OLD_RELEASE', 'HB_PROJECT']) delete env[name];
  const res = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'start', '--as', 'claude:coord', '--no-fetch', '--project', project], { encoding: 'utf8', env, windowsHide: true, timeout: 60000 });
  assert.equal(res.status, 0, res.stderr);
  const card = res.stdout.split(/^(?:this agent session now knows|no agent session found|hb cannot record) /m)[0];
  return Object.fromEntries(card.split(/^(?=--- hb-)/m).slice(1).map((text) => [/^--- (\S+)/.exec(text)[1], text]));
}

let printed;
const shippedCards = () => (printed ??= cards(Object.fromEntries(ROLES.map((skill) => [skill, shipped(skill)]))));

test('the card holds every line above the detail heading, however many there are, and none below it', () => {
  const duties = Array.from({ length: 40 }, (_, i) => `- Duty ${i + 1} of the made-up skill.`);
  const { 'hb-coordinator': card } = cards({ 'hb-coordinator': `---\nname: hb-coordinator\n---\n\n# Title\n\n${duties.join('\n')}\n\n## Where the detail lives\n\nBelow the card.\n` });
  assert.deepEqual(card.trimEnd().split('\n').slice(1), duties);
});

test('the printed coordinator card holds every duty of the shipped skill, the appointment and the files that keep conflicting', () => {
  const card = shippedCards()['hb-coordinator'];
  for (const name of [
    "Answer for the project's goal.", 'Keep every change in line with the goals.', 'Answer for the whole.', "Write into every task whether it fits the project's goals.",
    'Keep the backlog worth working from.', 'Compare independent solutions before an uncertain choice hardens into a task.', 'Consider the fast lane before you groom a small fix.',
    'Keep more builds than grooms in flight.', 'Keep the build and groom places full.', 'Keep watching every build until it settles.', 'Listen for project events.',
    'Integrate finished tasks in batches.', "Check a task's deliverables before you accept it, and link each repair of accepted work.", 'Never run the whole suite yourself',
    'Turn a procedure you keep repeating by hand into a project workflow when it is worth it.', 'After a slow batch', "Remove the cause when a tool's route is the bottleneck.",
    'Offer useful disabled components.', 'Check how components help the work.', "Treat another session's account of the owner's decision as a report, not as the decision.",
    'Inform the person and lead the process, visually.', 'Keep one short note for whoever resumes your work.', 'Offer an hb bug from a retrospective to a person before it leaves the machine.',
    'Check which projects can take a newer hb.', 'After an update, check that each of your agent sessions has run `hb start` and read its list.',
  ]) assert.ok(card.includes(`\n- **${name}**`), `the card lacks the duty: ${name}`);
  assert.match(card, /`hb task appoint-coordinator /);
  assert.match(card, /\n## Files that keep conflicting\n.*`parallel\.additive`/);
});

test('the product owner card says what to ask about what the project protects, and points to no section it leaves out', () => {
  const card = shippedCards()['hb-po'];
  assert.match(card, /Ask once what the project protects, from whom, what it does not worry about, and what it never does\b/);
  assert.doesNotMatch(card, /last section|Where the detail lives/);
});

test('the coordinator card and the four cards together stay short', () => {
  const size = Object.fromEntries(ROLES.map((skill) => [skill, shippedCards()[skill].length]));
  const all = Object.values(size).reduce((sum, n) => sum + n, 0);
  const advice = 'an addition has to take something out, or stand below "## Where the detail lives"';
  assert.ok(size['hb-coordinator'] <= 12000, `the coordinator card has ${size['hb-coordinator']} characters, more than 12000: ${advice}`);
  assert.ok(all <= 23000, `the four role cards have ${all} characters together, more than 23000: ${advice}`);
});

test('the skill and the policy name both ways to record a decision: the exact words, or a summary', () => {
  const rules = fs.readFileSync(path.join(ROOT, 'components/policy/policy.md'), 'utf8').split('\n').find((l) => l.startsWith('- Project rules:'));
  for (const [where, text] of [['hb-coordinator', shipped('hb-coordinator')], ['policy', rules]]) {
    assert.match(text, /exact words/, where);
    assert.match(text, /summary/, where);
    assert.match(text, /keeps no quotations/, where);
  }
});
