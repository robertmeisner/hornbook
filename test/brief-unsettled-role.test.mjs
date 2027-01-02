// An agent the project names in no role (DH-2394, issue 303): hb brief and hb start say its role is not settled, name
// today's coordinator, product owner and owner, and give the one question for the person; known names read as before.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { fixtures, git, makeProject, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const emptyArchon = { runs: () => ({ runs: [] }), get: () => ({}) };

// The role skills as a release installs them (Claude surface), so a role skill would be named if it were required.
const installSkills = (project) => {
  for (const n of ['hb-coordinator', 'hb-po', 'hb-owner', 'hb-implementer']) {
    fs.mkdirSync(path.join(project, '.claude/skills/hb-delivery/skills', n), { recursive: true });
    fs.writeFileSync(path.join(project, '.claude/skills/hb-delivery/skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`);
  }
  return project;
};
const ready = () => installSkills(fixtures.ready().project);

// The brief's `you` part: the rows under the `you` header, up to the next header.
const youPart = (project, as) => {
  const lines = briefText(brief(project, { fetch: false, archon: emptyArchon, as })).split('\n');
  const at = lines.indexOf('you');
  let end = at + 1;
  while (lines[end]?.startsWith('  ')) end++;
  return lines.slice(at + 1, end);
};
const startScreen = (project, as) => {
  const res = run(project, ['start', '--as', as]);
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.split('\n');
};

// The unsettled lines of claude:newcomer on the ready fixture: coordinator claude:coord, PO and owner human:robert.
const QUESTION = 'ask the person you work for: "Which role should I take here: coordinator, product owner, owner, implementer, reviewer, or all of the first three?"';
const SKIP = "skip the question when the person or the project's instruction file (AGENTS.md, CLAUDE.md) already named your role";
const unsettled = (as, holders) => [`${as}: your role here is not settled: no task, claim, delegation or role default names you`, `today ${holders}`, QUESTION, SKIP];
const NEWCOMER = unsettled('claude:newcomer', 'the coordinator is claude:coord, the product owner human:robert and the owner human:robert');
const includesRun = (lines, run) => lines.some((_, i) => run.every((l, k) => lines[i + k] === l));

test('brief unknown name: the you part says the role is not settled, not that the agent is an implementer', () => {
  const you = youPart(ready(), 'claude:newcomer');
  assert.deepEqual(you.slice(0, 4), NEWCOMER.map((l) => `  ${l}`), you.join('\n'));
  assert.ok(you.some((l) => l.includes('hb start --as claude:newcomer')), you.join('\n'));
  assert.ok(!you.join('\n').includes('implementer who may claim'), you.join('\n'));
  assert.doesNotMatch(you[0], /coordinator|product owner|owner|implementer|reviewer/);
});

test('start unknown name: the real hb start gives the unsettled lines, a command per answer and no builder skill', () => {
  const project = ready();
  const res = spawnSync(process.execPath, [HB, 'start', '--as', 'claude:newcomer', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.split('\n');
  assert.ok(includesRun(lines, [`you: ${NEWCOMER[0]}`, ...NEWCOMER.slice(1).map((l) => `  ${l}`)]), res.stdout);
  assert.ok(lines.some((l) => l.includes('hb start --as claude:coord')), res.stdout);
  // DH-2565: the takeover commands are the agent's own, so none is left for a person to type.
  assert.ok(lines.some((l) => l.includes('hb task role-default coordinator=claude:newcomer')), res.stdout);
  assert.doesNotMatch(res.stdout, /hb task (role-default|delegate) .*--as (human:|<holder>)/);
  assert.ok(lines.some((l) => l.includes('hb task claim DH-1 --as claude:newcomer')), res.stdout);
  assert.ok(lines.some((l) => /reviewer: .*hb-review/.test(l)), res.stdout);
  assert.ok(lines.includes("load: hb-guide first; once the person names your role, load that role's skill (hb-review to review a change you did not build)"), res.stdout);
  assert.deepEqual(lines.filter((l) => l.includes('hb-implementer')), []);
  assert.deepEqual(JSON.parse(run(project, ['start', '--as', 'claude:newcomer', '--json']).stdout).required, ['hb-guide']);
});

test('one holder of three: the line naming the single holder and its limit appears once, and not when holders differ', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p.project, ['new', 'Task DH-1'], { as: 'claude:coord' });
  // Only a person makes an agent the owner.
  refine(p.project, 'DH-1', 'human:ann', { po: 'claude:solo', owner: 'claude:solo', coordinator: 'claude:solo' });
  installSkills(p.project);
  const line = 'claude:solo holds all three of these roles and still cannot review or recheck what it built';
  const count = (lines) => lines.filter((l) => l.trim() === line).length;
  const you = youPart(p.project, 'claude:newcomer');
  assert.ok(you.includes('  today the coordinator is claude:solo, the product owner claude:solo and the owner claude:solo'), you.join('\n'));
  assert.equal(count(you), 1, you.join('\n'));
  assert.equal(count(startScreen(p.project, 'claude:newcomer')), 1);
  const differ = ready();
  assert.ok(!youPart(differ, 'claude:newcomer').some((l) => /holds all three/.test(l)));
  assert.ok(!startScreen(differ, 'claude:newcomer').some((l) => /holds all three/.test(l)));
});

// Copied from main's output (7fa6173997) on the ready fixture with the role skills installed; since DH-3064 the coordinator
// who may build is led to hb deliver alone.
const NEVER = [
  'never:',
  "  - write receipts, the project's state folder or the generated hb-* skills by hand, or commit to backlog/ with git (a task file under backlog/tasks/ is edited, then saved with hb task save <id>)",
  '  - work around a refusal: it names the missing step; supply it and run the command again',
  "  - review or recheck a change you built, or invent a reviewer, an approval or a person's words",
  "  - start paid heavy runs, raise limits, publish or send data to a new service without the owner's words",
  '  - stop, delete or rewrite what you did not start: processes, runs, worktrees, branches',
];
const HEAD = ['hb start: p, release unknown', 'goal: none written yet; the coordinator writes it at the head of docs/goals.md'];
const MORE = ['more: hb brief (runs, releases, every task); hb task status <id> (what a task still needs); hb help <command>', ''];
const RECORDING_TEXT = "A person changes any role with one command, as themselves and in their own words: hb task role-default po=<value> coordinator=<value> implementer=<value> --channel \"<their words and where>\" --as human:<name>; the owner changes hands only by the owner's own command or words, and a person who takes the product owner role back gets every task created after it, while approvals already given stay as they were. An agent never runs a command under a person's name, never invents a person's words and never names an owner the person did not state: it records the roles of the first setup for itself, once the owner a person names, and an agent as owner whenever a person says so, each with that person's words, under its own name. A recorded delegate acts for the person under its own name, with its delegation, never under the person's.";
const MAIN = {
  'claude:coord': {
    you: [
      '  claude:coord: you are the coordinator of this project and an implementer who may claim READY tasks; load (required for your role): hb-guide, hb-coordinator, hb-implementer',
      '  next, for DH-1: hb deliver DH-1 --as claude:coord',
      '  hb start --as claude:coord shows the whole start screen',
    ],
    start: [...HEAD,
      'you: claude:coord: coordinator of 1 open task(s); may claim 1 READY task(s)',
      'fast lane: off (fast lane is not configured)',
      "task size: small (hb's default); criteria 5 (split above 6, fast lane 3), checks 10, planSteps 6, sourceFiles 3, sourceLines 300, supportFiles 6, supportLines 600, characters 40000 (advice above 20000)",
      'next, for DH-1 at READY:',
      '  hb deliver DH-1 --as claude:coord',
      ...NEVER,
      'load (required for your role): hb-guide, hb-coordinator, hb-implementer; also hb-delivery (the stages and gates); hb-batch (several tasks at once); hb-testing (tests); hb-review (when you review a change you did not build)',
      ...MORE],
  },
  'human:visitor': {
    you: [
      '  human:visitor: you hold no role here; load hb-guide first',
      `  ask the person you work for whether you are to coordinate, build or both. ${RECORDING_TEXT} hb start --as <host>:<name> prints the lines`,
      '  hb start --as human:visitor shows the whole start screen',
    ],
    start: [...HEAD,
      'you: human:visitor: no open task names you and you hold no claim',
      'roles:',
      '  product owner (po): decides what is built: approves READY, declines a version, changes scope, closes what will not be done; by default the agent that set the harness up; a person can take it back',
      "  owner: accepts or rejects the integrated result; a person, an agent a person names, or the owner's delegate",
      '  coordinator: refines tasks, weighs findings, integrates; by default the agent that set the harness up; or an agent or a person the project names',
      '  implementer: claims and builds; the actors the task names, or pool:agents for any agent',
      '  By default the agent that sets the harness up is the coordinator and the product owner, and a person is the owner. An agent becomes the owner only when a person says so, recorded with their words.',
      '  One actor may hold several roles: by default one agent coordinates, approves READY and builds, and a person accepts.',
      "  Whatever the roles, these stay apart: a task text is grilled by someone other than its drafter; a review or recheck by whoever built the change does not count; acceptance is the owner's decision, or a delegate the owner recorded; and a fast-lane diff is attested only by the coordinator or PO after a review by someone who did not build it.",
      "  Names: a person is human:<name>; an agent is <host>:<name>, its host its own program (claude, codex) and its name given by the person or the project (a pool builder's name by whoever starts it); never pick your own name or role.",
      '  ask the person you work for whether you are to coordinate, build or both',
      `  ${RECORDING_TEXT}`,
      '  the person, for the roles new tasks get:',
      '    hb task role-default <role>=human:visitor --channel "<their words and where>" --as human:<name>',
      '  or the person who holds a role, for one task or all (*):',
      '    hb task delegate <id|*> --role po|owner|coordinator --delegate human:visitor --channel "<their words and where>" --as <holder>',
      ...NEVER,
      "load: hb-guide first; once the person names your role, that role's skill: hb-coordinator, hb-po, hb-owner, hb-implementer (hb-review to review a change you did not build)",
      ...MORE],
  },
  'archon:step': {
    you: [
      '  archon:step: you are an implementer who may claim READY tasks; load (required for your role): hb-guide, hb-implementer',
      '  next, for DH-1: hb task claim DH-1 --as archon:step',
      '  hb start --as archon:step shows the whole start screen',
    ],
    start: [...HEAD,
      'you: archon:step: may claim 1 READY task(s)',
      'next, for DH-1 at READY:',
      '  hb task claim DH-1 --as archon:step',
      '  hb run hornbook-task --task DH-1 --as archon:step',
      '  hb run --wait <the run id it printed> --as archon:step',
      ...NEVER,
      'load (required for your role): hb-guide, hb-implementer; also hb-delivery (the stages and gates); hb-testing (tests); hb-review (when you review a change you did not build)',
      ...MORE],
  },
};

test('known names: a named agent, a person and a workflow step read their brief and start screen as before', () => {
  const project = ready();
  for (const [as, expected] of Object.entries(MAIN)) {
    assert.deepEqual(youPart(project, as), expected.you, as);
    assert.deepEqual(startScreen(project, as), expected.start, as);
  }
});

// DH-2565: the takeover part of a start screen, from its first line to the landing line, and the commands in it.
const takeover = (project, as) => {
  const lines = startScreen(project, as);
  const at = lines.findIndex((l) => l.includes('the person says you take over'));
  return at < 0 ? [] : lines.slice(at, lines.findIndex((l, i) => i > at && l.includes('landing finished work')) + 1).map((l) => l.trim());
};
const commands = (lines) => lines.filter((l) => l.startsWith('hb task '));
const landing = (project, as) => takeover(project, as).at(-1);
const PLACES = { '<their exact words>': 'Take the project over.', '<your summary of what they decided>': 'The owner handed the project over.',
  '<where and when they said them>': 'project chat 2026-12-22', '<who decided, when and where>': 'the owner, 2026-12-22, project chat' };
const fill = (text) => Object.entries(PLACES).reduce((t, [place, value]) => t.replaceAll(place, value), text);
// Runs one printed command as printed: only the placeholders are filled in, and the printed JSON is the file it names.
const runPrinted = (project, lines, command) => {
  const file = writeJsonFile(tmp(), 'takeover.json', JSON.parse(fill(lines.find((l) => l.startsWith('{')))));
  const args = fill(command).replace('<that file>', file).match(/"[^"]*"|'[^']*'|\S+/g).map((a) => a.replace(/^(["'])(.*)\1$/, '$2'));
  return run(project, args.slice(2));
};
const HELD = ['coordinator', 'po', 'owner'];

for (const quotes of [true, false]) {
  test(`takeover, quotations ${quotes ? 'on' : 'off'}: the two printed commands are accepted in the printed order, under the agent's own name`, () => {
    const project = ready();
    if (!quotes) task(project, ['set', 'keepQuotes', 'false'], { as: 'human:robert' });
    const as = 'claude:newcomer', lines = takeover(project, as), [existing, later, ...more] = commands(lines);
    assert.deepEqual(more, []);
    assert.match(existing ?? '', /^hb task handover '\*' .*--as claude:newcomer$/, lines.join('\n'));
    assert.match(later, /^hb task role-default .*--person human:robert .*--as claude:newcomer$/);
    assert.equal(lines.join('\n').includes('exact words'), quotes);
    // The order matters: the second is refused while the first has not made the agent the coordinator.
    assert.equal(runPrinted(project, lines, later).status, 1);
    for (const command of [existing, later]) {
      const res = runPrinted(project, lines, command);
      assert.equal(res.status, 0, `${command}\n${res.stderr}`);
    }
    const { id } = task(project, ['new', 'After the takeover', '--json'], { as });
    for (const t of ['DH-1', id]) {
      const { roles } = task(project, ['show', t, '--json']);
      assert.deepEqual(HELD.map((role) => roles[role].holder), HELD.map(() => as), t);
    }
    assert.deepEqual(takeover(project, as), [], 'an agent that holds the roles reads no takeover lines');
  });
}

test('takeover, builder: an agent that only builds reads the same lines after its next step, a holder of a role does not', () => {
  const project = ready();
  const expected = takeover(project, 'claude:newcomer').map((l) => l.replaceAll('claude:newcomer', 'codex:builder'));
  task(project, ['claim', 'DH-1'], { as: 'codex:builder' });
  const lines = startScreen(project, 'codex:builder');
  assert.ok(lines.some((l) => l.startsWith('you: codex:builder: holds the claim on DH-1')), lines.join('\n'));
  assert.equal(commands(expected).length, 2);
  assert.deepEqual(takeover(project, 'codex:builder'), expected);
  const at = (text) => lines.findIndex((l) => l.includes(text));
  assert.ok(at('next, for DH-1') >= 0 && at('next, for DH-1') < at('the person says you take over'), lines.join('\n'));
  assert.deepEqual(takeover(project, 'claude:coord'), []);
});

test('takeover, named builder with nothing to build: it reads its own commands, none for a person to type', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p.project, ['new', 'Task DH-1'], { as: 'claude:coord' });
  refine(p.project, 'DH-1', 'human:robert', { implementer: 'codex:builder' });
  assert.equal(commands(takeover(p.project, 'codex:builder')).length, 2);
  assert.ok(!startScreen(p.project, 'codex:builder').some((l) => /^\s+hb task .*--as (human:|<holder>)/.test(l)));
});

test('takeover, no task yet: nothing can be handed over, so the coordinator of today records the roles', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  task(p.project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as: 'claude:coord' });
  const lines = takeover(p.project, 'claude:newcomer'), [only, ...more] = commands(lines);
  assert.deepEqual(more, []);
  assert.match(only ?? '', /^hb task role-default coordinator=claude:newcomer .*--as claude:coord$/, lines.join('\n'));
});

test('takeover, landing: one line says who may land, or that nobody of the new roles may', () => {
  const project = ready(), as = 'claude:newcomer';
  const allow = (...actors) => {
    fs.writeFileSync(path.join(project, 'hornbook.json'), JSON.stringify({ name: 'p', integration: { allow: [{ target: 'main', actors }] } }));
    git(project, 'add', 'hornbook.json');
    git(project, 'commit', '-qm', 'manifest');
    git(project, 'push', '-q', 'origin', 'main');
  };
  assert.match(landing(project, as) ?? '', /main: nobody may, so nobody of the new roles may/);
  allow('codex:old');
  assert.match(landing(project, as), /main: only codex:old may, so nobody of the new roles may/);
  allow('codex:old', as);
  assert.match(landing(project, as), /main: you may, .*and so may codex:old/);
});

test('a first refinement has one next action and the goals the coordinator wrote', () => {
  const { project } = makeProject();
  const as = 'claude:coord';
  task(project, ['init', '--prefix', 'DH'], { as });
  task(project, ['role-default', 'coordinator=claude:coord', 'po=claude:coord', 'implementer=pool:agents'], { as });
  task(project, ['new', 'Show a price'], { as });
  installSkills(project);
  const idea = briefText(brief(project, { fetch: false, archon: emptyArchon, as }));
  assert.match(idea, /next, for DH-1: hb task goal-fit/);
  assert.doesNotMatch(idea, /^next\n  none$/m);
  refine(project, 'DH-1', as);
  fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
  const doc = path.join(project, 'docs/goals.md');
  fs.writeFileSync(doc, '# Goals\n\n1. Show the total before payment.\n');
  const start = startScreen(project, as).join('\n');
  assert.match(start, /^goals: Show the total before payment$/m);
  assert.doesNotMatch(start, /goal: none/);
  const page = briefText(brief(project, { fetch: false, archon: emptyArchon, as }));
  assert.match(page, /next, for DH-1/);
  assert.doesNotMatch(page, /^next\n  none$/m);
  assert.match(page, /refine DH-1/);
  fs.writeFileSync(doc, '# Goals\n\nMake prices clear.\n\n1. Show the total before payment.\n');
  assert.match(startScreen(project, as).join('\n'), /goal: Make prices clear\ngoals: Show the total/);
});
