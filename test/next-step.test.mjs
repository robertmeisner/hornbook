// The next step a command prints, by task stage and the role of the actor who ran it (lib/next-step.mjs), and the
// commands that print it: the start screen, the writes of hb task, and hb help for every command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ADMISSION, APART, COMBINE, NAMES, RECORDING, nextStep, roleTableMarkdown } from '../components/backlog/lib/next-step.mjs';
import { OLDER_RELEASE, POINTER_LINES, brief, briefText } from '../src/brief.mjs';
import { usageBlock } from '../src/guide.mjs';
import { flowOf, flowText } from '../src/report.mjs';
import { advance, fixtures, makeProject, makeReady, refine, run, setup, snapshot, task } from './backlog-helpers.mjs';
import { TEST_TMP } from './temp-root.mjs';

const REPO = path.resolve(import.meta.dirname, '..');
const HB = path.join(REPO, 'bin/hb.mjs');
const V = 'a'.repeat(64), I = 'b'.repeat(40), R = 'receipts/APP-1/verify.json';
// lead (the task's own coordinator or PO field) follows the roles unless a row says otherwise, as for a delegate.
const view = (o) => ({
  id: 'APP-1', stage: 'READY', paused: false, children: [], actor: 'claude:coord', po: 'human:pat', owner: 'human:pat', coordinator: 'claude:coord',
  implementer: 'pool:agents', claimant: null, waits: null, openTask: false, openCode: false, onlyPo: false, goalFit: true, reviewNeed: 'no review of the current head',
  integration: 'main', version: V, verify: R, integrated: I, peers: [], nextReady: null, canResume: false,
  lead: (o.roles ?? []).some((r) => r === 'coordinator' || r === 'po'), ...o, roles: new Set(o.roles ?? []),
});
const ADJUDICATE = (subject) => [`hb run harness-adjudicate --task APP-1 --subject ${subject} --as claude:coord`, 'hb run --check <the run id it printed> --as claude:coord',
  'to confirm the proposal it prints, run that check again with --digest <the sha256 it prints>'];
const DELEGATE = (what) => `as a delegate you may not ${what}: it needs APP-1's own coordinator (claude:coord) or PO (human:pat)`;
// The product owner's second answer before implementation: close what the project will not do.
const CLOSE = (as) => ['or, if the project will not do it, close it (kind declined, duplicate with --of <id>, obsolete or not-a-fit; hb task reopen brings it back):',
  `hb task close APP-1 --kind declined --reason "<one sentence>" --as ${as}`];

// stage, the actor's roles and what else differs, whether the actor acts, and the exact lines.
const TABLE = [
  ['REFINING, coordinator, no goal-fit line', { stage: 'REFINING', roles: ['coordinator'], goalFit: false }, true,
    ['hb task goal-fit APP-1 yes|partly|no "<the goals it serves and why>" --as claude:coord', 'hb run harness-groom --task APP-1 --as claude:coord', 'hb run --wait <the run id it printed> --as claude:coord', 'hb task status APP-1']],
  ['REFINING with open grill findings, coordinator', { stage: 'REFINING', openTask: true, roles: ['coordinator'] }, true, ADJUDICATE('task')],
  ['REFINING with open grill findings, PO', { stage: 'REFINING', openTask: true, actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 has open grill findings; its coordinator (claude:coord) weighs them', ...CLOSE('human:pat')]],
  ['REFINING, only the PO approval missing, PO', { stage: 'REFINING', onlyPo: true, actor: 'human:pat', roles: ['po', 'owner'] }, true,
    ['hb task ready APP-1 --channel "<your words and where you said them>" --as human:pat', ...CLOSE('human:pat')]],
  ['REFINING, only the PO approval missing, coordinator', { stage: 'REFINING', onlyPo: true, roles: ['coordinator'] }, false,
    ['APP-1 waits for its PO (human:pat): hb task ready APP-1 --channel "<the PO\'s words>" --as human:pat']],
  ['REFINING, no role', { stage: 'REFINING', actor: 'codex:w1', roles: ['implementer'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks']],
  ['REFINING, PO who does not coordinate', { stage: 'REFINING', actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks', ...CLOSE('human:pat')]],
  ['IDEA with no role set yet', { stage: 'IDEA', coordinator: '', po: '', owner: '', file: 'backlog/tasks/app-1 - Thing.md' }, false, [
    'no role is set on APP-1 yet: ask the person you work for who the product owner and the owner are and whether you coordinate, build or both',
    RECORDING, NAMES, 'the person records the roles every new task gets, one line per role (po, owner, coordinator, implementer):',
    'hb task role-default <role> <value> --channel "<their words and where>" --as human:<name>',
    "and fills APP-1's own role fields in backlog/tasks/app-1 - Thing.md, then saves it as themselves:", 'hb task save APP-1 --as human:<name>']],
  ['READY, coordinator who may build', { roles: ['coordinator', 'implementer'] }, true,
    ['hb task claim APP-1 --as claude:coord', `hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['READY, PO by delegation who may build', { actor: 'claude:po-delegate', roles: ['po', 'implementer'], lead: false }, true,
    ['hb task claim APP-1 --as claude:po-delegate', 'hb run harness-task --task APP-1 --as claude:po-delegate', 'hb run --wait <the run id it printed> --as claude:po-delegate', DELEGATE('drive it with hb deliver'), ...CLOSE('claude:po-delegate')]],
  ['READY, builder', { actor: 'codex:w1', roles: ['implementer'] }, true,
    ['hb task claim APP-1 --as codex:w1', 'hb run harness-task --task APP-1 --as codex:w1', 'hb run --wait <the run id it printed> --as codex:w1']],
  ['READY, PO who may not build', { actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>', ...CLOSE('human:pat')]],
  ['READY, waiting on a dependency', { roles: ['coordinator', 'implementer'], waits: 'dependency APP-0 is REVIEW' }, false, ['APP-1 waits: dependency APP-0 is REVIEW']],
  ['IMPLEMENTING, coordinator holding the claim', { stage: 'IMPLEMENTING', claimant: 'claude:coord', roles: ['coordinator', 'claimant', 'implementer'] }, true,
    [`hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['IMPLEMENTING, builder holding the claim', { stage: 'IMPLEMENTING', actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant', 'implementer'] }, true,
    ['hb run harness-task --task APP-1 --as codex:w1', 'hb run --wait <the run id it printed> --as codex:w1']],
  ['IMPLEMENTING, another builder', { stage: 'IMPLEMENTING', actor: 'codex:w2', claimant: 'codex:w1', roles: ['implementer'] }, false, ['APP-1 is being built by codex:w1']],
  ['IMPLEMENTING after a release, builder', { stage: 'IMPLEMENTING', actor: 'codex:w2', roles: ['implementer'] }, true,
    ['APP-1 has no claim; claim it again, and its finished work is kept:', 'hb task claim APP-1 --as codex:w2', 'hb run harness-task --task APP-1 --as codex:w2', 'hb run --wait <the run id it printed> --as codex:w2']],
  ['REVIEW with open findings, coordinator', { stage: 'REVIEW', openCode: true, roles: ['coordinator'] }, true, ADJUDICATE('code')],
  ['REVIEW, the builder', { stage: 'REVIEW', actor: 'codex:w1', claimant: 'codex:w1', roles: ['claimant', 'implementer'] }, false,
    ['APP-1 needs an independent review (no review of the current head); a reviewer who did not build it records it, not you']],
  ['REVIEW, anyone else', { stage: 'REVIEW', actor: 'claude:rev', claimant: 'codex:w1', roles: ['implementer'] }, false,
    ['APP-1 needs an independent review (no review of the current head); a reviewer who did not build it reads git diff origin/main...origin/hb/task/APP-1 and records: hb task record APP-1 review --file <review.json> --as <reviewer>']],
  ['VERIFY with another VERIFY task, coordinator', { stage: 'VERIFY', roles: ['coordinator'], peers: ['APP-2'] }, true,
    ['hb lane prep APP-1 APP-2', 'hb lane check', 'hb lane land --as claude:coord']],
  ['VERIFY alone, coordinator without the claim (a pool builder held it)', { stage: 'VERIFY', roles: ['coordinator'], claimant: 'codex:w1' }, true,
    ['hb lane prep APP-1', 'hb lane check', 'hb lane land --as claude:coord']],
  ['VERIFY alone, coordinator holding the claim', { stage: 'VERIFY', roles: ['coordinator', 'claimant'], claimant: 'claude:coord' }, true, [`hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['VERIFY, coordinator by delegation', { stage: 'VERIFY', actor: 'claude:delegate', roles: ['coordinator'], lead: false }, false, [DELEGATE('integrate it')]],
  ['VERIFY, the builder', { stage: 'VERIFY', actor: 'codex:w1', roles: ['claimant'] }, false, ['APP-1 waits for its coordinator (claude:coord) to integrate it']],
  ['ACCEPTANCE, owner', { stage: 'ACCEPTANCE', actor: 'human:pat', roles: ['po', 'owner'] }, true, [
    'check the integrated result on main against the acceptance criteria (hb task show APP-1), then:',
    `hb task accept APP-1 --expect-version ${V} --expect-verify ${R} --expect-integrated ${I} --channel "<the decision and where it was said>" --as human:pat`,
    'or, to send it back instead:', 'hb task reject APP-1 --to <STAGE> --reason "<why>" --channel "<your words>" --as human:pat']],
  ['ACCEPTANCE, coordinator', { stage: 'ACCEPTANCE', roles: ['coordinator'] }, false,
    [`APP-1 waits for its owner (human:pat): hb task accept APP-1 --expect-version ${V} --expect-verify ${R} --expect-integrated ${I} --channel "<the decision and where it was said>" --as human:pat`]],
  ['DONE with a task ready to build', { stage: 'DONE', nextReady: 'APP-5' }, false, ['APP-1 is done; the next task to build is APP-5: hb task claim APP-5 --as <an implementer>']],
  ['paused, PO', { stage: 'IMPLEMENTING', paused: true, actor: 'human:pat', roles: ['po', 'owner'], canResume: true }, true, ['hb task resume APP-1 --channel "<your words and where you said them>" --as human:pat']],
  ['paused, an agent PO delegate (its resume would not count)', { stage: 'IMPLEMENTING', paused: true, actor: 'claude:po-delegate', roles: ['po'], lead: false }, false,
    ['APP-1 is paused; only a person resumes it: its PO (human:pat), its owner (human:pat) or a human delegate of the PO']],
  ['paused, builder', { stage: 'IMPLEMENTING', paused: true, actor: 'codex:w1', roles: ['claimant'] }, false,
    ['APP-1 is paused; only a person resumes it: its PO (human:pat), its owner (human:pat) or a human delegate of the PO']],
  ['closed', { stage: 'CLOSED' }, false, ['APP-1 is closed; only its PO brings it back: hb task reopen APP-1 --channel "<the PO\'s words and where>" --as human:pat']],
  ['parent', { stage: 'REFINING', children: ['APP-2', 'APP-3'], roles: ['coordinator'] }, false, ['APP-1 is a parent: its stage follows its children APP-2, APP-3; work on them']],
  ['no actor named', { actor: null, roles: [] }, false, ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>']],
];

for (const [label, o, mine, lines] of TABLE) {
  test(`next step: ${label}`, () => assert.deepEqual(nextStep(view(o)), { mine, lines }));
}

// Two READY tasks for a project's start screen; two tasks at VERIFY for its coordinator.
const twoAtVerify = () => snapshot('next-step two at verify', () => {
  const p = setup(2);
  for (const [id, as] of [['DH-1', 'codex:w1'], ['DH-2', 'codex:w2']]) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as });
    advance(p.project, id, 'VERIFY');
  }
  return p;
});
// The role skills as a release installs them (Claude surface); the start screen names only what the project has.
const ROLE_SKILLS = ['hb-coordinator', 'hb-po', 'hb-owner', 'hb-implementer'];
const installSkills = (project, names = ROLE_SKILLS) => {
  for (const n of names) {
    fs.mkdirSync(path.join(project, '.claude/skills/hb-delivery/skills', n), { recursive: true });
    fs.writeFileSync(path.join(project, '.claude/skills/hb-delivery/skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`);
  }
  return project;
};
const start = (project, as) => run(installSkills(project), ['start', ...(as ? ['--as', as] : [])]);

test('the start screen gives a builder the claim and the build, in at most forty lines', () => {
  const { project } = fixtures.ready();
  const res = start(project, 'codex:w1');
  assert.equal(res.status, 0, res.stderr);
  const lines = res.stdout.trimEnd().split('\n');
  assert.ok(lines.length <= 40, `${lines.length} lines`);
  assert.match(lines[0], /^hb start: /);
  assert.ok(lines.includes('you: codex:w1: may claim 1 READY task(s)'), res.stdout);
  const at = lines.indexOf('next, for DH-1 at READY:');
  assert.deepEqual(lines.slice(at + 1, at + 4), ['  hb task claim DH-1 --as codex:w1', '  hb run harness-task --task DH-1 --as codex:w1', '  hb run --wait <the run id it printed> --as codex:w1']);
  assert.ok(lines.includes('never:') && lines.some((l) => l.startsWith('load (required for your role): hb-guide, hb-implementer;')), res.stdout);
});

test('the start screen gives the coordinator the foreground route, and an unnamed agent the names to choose from', () => {
  const { project } = fixtures.ready();
  const coord = start(project, 'claude:coord').stdout;
  assert.match(coord, /\nyou: claude:coord: coordinator of 1 open task\(s\); may claim 1 READY task\(s\)\n/);
  assert.match(coord, new RegExp(`\n {2}hb task claim DH-1 --as claude:coord\n {2}hb deliver DH-1 --as claude:coord ${ADMISSION.replace(/[()]/g, '\\$&')}\n`));
  assert.match(coord, /\nload \(required for your role\): hb-guide, hb-coordinator, hb-implementer; also hb-delivery \(the stages and gates\); hb-batch/);
  const nobody = start(project).stdout;
  assert.match(nobody, /\nyou: not named yet\./);
  assert.match(nobody, /\n {2}coordinator: claude:coord\n {2}po: human:robert\n {2}owner: human:robert\n {2}implementer: pool:agents\n/);
  assert.match(nobody, /\nnext:\n {2}hb start --as <host>:<name>\n/);
  const po = JSON.parse(run(project, ['start', '--as', 'human:robert', '--json']).stdout);
  assert.deepEqual([po.next, po.roles.po, po.roles.owner], [null, 1, 1]);
});

test('the start screen sends a coordinator with two tasks at VERIFY to one lane', () => {
  const { project } = twoAtVerify();
  const out = start(project, 'claude:coord').stdout;
  assert.match(out, /\nnext, for DH-1 at VERIFY:\n {2}hb lane prep DH-1 DH-2\n {2}hb lane check\n {2}hb lane land --as claude:coord\n/);
  assert.doesNotMatch(out, /also yours/);
});

test('a write ends with its next step in text, and its --json output is as it was', () => {
  const { project } = fixtures.ready();
  const res = run(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, 'codex:w1 claimed DH-1 on hb/task/DH-1\nnext: hb run harness-task --task DH-1 --as codex:w1\nnext: hb run --wait <the run id it printed> --as codex:w1\n');
  const other = fixtures.ready().project;
  const json = JSON.parse(run(other, ['claim', 'DH-1', '--json'], { as: 'codex:w1' }).stdout);
  assert.deepEqual(Object.keys(json), ['id', 'ledger', 'branch']);
  assert.equal(run(other, ['next-step', 'DH-1'], { as: 'codex:w1' }).stdout, 'next: hb run harness-task --task DH-1 --as codex:w1\nnext: hb run --wait <the run id it printed> --as codex:w1\n');
});

test('the start screen names hb-guide and the required skill of every role the actor holds', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: 'claude:coord' });
  for (const [id, fields] of [['DH-1', { owner: 'human:ann' }], ['DH-2', { po: 'claude:solo', owner: 'claude:solo', coordinator: 'claude:solo' }]]) {
    task(p.project, ['new', `Task ${id}`], { as: 'claude:coord' });
    refine(p.project, id, 'claude:coord', fields);
  }
  installSkills(p.project);
  const required = (project, as) => JSON.parse(run(project, ['start', '--as', as, '--json']).stdout).required;
  assert.deepEqual(required(p.project, 'claude:coord'), ['hb-guide', 'hb-coordinator']);
  assert.deepEqual(required(p.project, 'human:robert'), ['hb-guide', 'hb-po']);
  assert.deepEqual(required(p.project, 'human:ann'), ['hb-guide', 'hb-owner']);
  assert.deepEqual(required(p.project, 'claude:solo'), ['hb-guide', 'hb-coordinator', 'hb-po', 'hb-owner']);
  assert.deepEqual(required(installSkills(fixtures.ready().project), 'codex:w1'), ['hb-guide', 'hb-implementer']);
  const po = run(p.project, ['start', '--as', 'human:robert']).stdout;
  assert.match(po, /\nload \(required for your role\): hb-guide, hb-po;/);
  assert.match(po, /\nyour decisions as product owner: .*close what the project will not do \(hb task close\) and bring it back \(hb task reopen\)/);
});

test('a role skill the project\'s release did not install is not named as required; the screen says how to get it', () => {
  // The project's release has hb-coordinator (Codex surface) but not the product owner's skill: the shared CLI may
  // know skills the project's release does not have yet.
  const codexOnly = (project) => {
    fs.mkdirSync(path.join(project, '.agents/skills/hb-coordinator'), { recursive: true });
    fs.writeFileSync(path.join(project, '.agents/skills/hb-coordinator/SKILL.md'), '---\nname: hb-coordinator\n---\n');
    return project;
  };
  const project = codexOnly(fixtures.ready().project);
  const s = JSON.parse(run(project, ['start', '--as', 'human:robert', '--json']).stdout);
  assert.deepEqual([s.required, s.missingSkills], [['hb-guide'], ['hb-po', 'hb-owner']]);
  const out = run(project, ['start', '--as', 'human:robert']).stdout;
  assert.match(out, /\nload \(required for your role\): hb-guide; also /);
  assert.doesNotMatch(out.split('\n').find((l) => l.startsWith('load ')), /hb-po|hb-owner/);
  assert.match(out, /\nthis project's release \S+ does not have hb-po, hb-owner yet: the coordinator \(claude:coord\) gets them with hb upgrade --bump patch; then run hb start --as human:robert again\n/);
  // An actor with no role is offered only the role skills the project has.
  assert.match(run(codexOnly(fixtures.tasks(0).project), ['start', '--as', 'claude:nobody']).stdout, /\nload: hb-guide first; once the person names your role, that role's skill: hb-coordinator \(hb-review/);
});

test('when nobody holds a role, the start screen shows the role table, what to ask the person, the commands and the adapt step', () => {
  const { project } = fixtures.tasks(0);
  for (const as of [null, 'claude:worker']) {
    const out = start(project, as).stdout;
    for (const s of ['  product owner (po): decides what is built', `  ${COMBINE}`, `  ${APART}`, `  ${NAMES}`, RECORDING,
      'ask the person you work for who the product owner and the owner are', 'hb task role-default po human:<name> --channel "<their words and where>" --as human:<name>',
      'after such an edit run hb build --bump patch, then hb apply', "load: hb-guide first; once the person names your role, that role's skill"]) assert.ok(out.includes(s), `${as}: ${s}`);
    assert.ok(out.trimEnd().split('\n').length <= 40, `${out.split('\n').length} lines`);
  }
});

test('the role table, what stays apart, the naming and the recording rule are one text, word for word in every copy', () => {
  const read = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
  for (const f of ['components/delivery/skills/hb-delivery/SKILL.md', 'docs/agent-guide.md']) {
    for (const s of [roleTableMarkdown(), COMBINE, APART, NAMES, RECORDING]) assert.ok(read(f).includes(s), `${f}: ${s.slice(0, 50)}`);
  }
  const readme = read('README.md').split('## Start here\n')[1].split('\n## ')[0];
  for (const s of [NAMES, RECORDING]) assert.ok(readme.includes(s), `README: ${s.slice(0, 50)}`);
  // Every "never" of a role skill names something the code or the shared rules make true for that role.
  assert.doesNotMatch(read('components/delivery/skills/hb-po/SKILL.md'), /^- Build, review or accept/m);
  assert.doesNotMatch(read('components/delivery/skills/hb-owner/SKILL.md'), /Accept a change you built/);
  assert.doesNotMatch(read('components/delivery/skills/hb-implementer/SKILL.md'), /recheck or accept your own change/);
});

test('an actor with no role where others hold roles is shown the lines that give it one', () => {
  // A person: pool:agents lets any agent build, so an agent here would hold the implementer role.
  const out = start(fixtures.ready().project, 'human:visitor').stdout;
  for (const s of [RECORDING, 'hb task role-default <role> human:visitor --channel "<their words and where>" --as human:<name>',
    'hb task delegate <id|*> --role po|owner|coordinator --delegate human:visitor --channel "<their words and where>" --as <holder>']) assert.ok(out.includes(s), `${s}\n${out}`);
});

test('hb task init asks who holds the roles only on a ledger with none; hb task new prints the file, the roles from the defaults and what is missing', () => {
  const fresh = fixtures.tasks(0).project;
  assert.match(run(fresh, ['init']).stdout, /\nnext: ask the person you work for who the product owner and owner are/);
  const set = fixtures.ready().project;
  const again = run(set, ['init']).stdout;
  assert.match(again, /\nnext: hb start --as <host>:<name> shows who holds which role and your next command\n/);
  assert.doesNotMatch(again, /ask the person/);
  const roleless = run(fresh, ['new', 'A thing'], { as: 'claude:coord' }).stdout;
  assert.match(roleless, /^created DH-1\nfile: backlog\/tasks\/[^\n]+\.md\n/);
  assert.ok(roleless.includes(RECORDING) && roleless.includes('hb task save DH-1 --as human:<name>'), roleless);
  task(fresh, ['role-default', 'coordinator', 'claude:coord'], { as: 'human:robert' });
  assert.match(run(fresh, ['new', 'Another'], { as: 'claude:coord' }).stdout, /\nroles from the project's defaults: coordinator claude:coord\n/);
});

test('hb task who lists who holds each role on open tasks and by default', () => {
  const out = run(fixtures.ready().project, ['who']).stdout;
  assert.match(out, /\nroles\n {2}po {11}on open tasks: human:robert; default for new tasks: none\n/);
  assert.match(out, /\n {2}implementer {2}on open tasks: pool:agents; default for new tasks: none/);
  assert.match(run(fixtures.tasks(0).project, ['who']).stdout, /nobody holds a role yet: hb start --as <host>:<name> shows what to ask the person/);
});

test('hb init ends with its next lines; hb doctor --pointer prints the block alone; hb --version says where hb comes from', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-init-next-'));
  spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, windowsHide: true });
  const hb = (...args) => spawnSync(process.execPath, [HB, ...args, '--project', dir], { encoding: 'utf8', env: { ...process.env, HB_HOME: path.join(dir, '.home') }, windowsHide: true });
  const init = hb('init', '--local-remote');
  assert.equal(init.status, 0, init.stderr);
  const next = init.stderr.split('\n').filter((l) => l.startsWith('next: '));
  assert.deepEqual(next.slice(-3), ['next: check the checks hb init wrote into harness.json: the commands that test this project',
    'next: a project that runs its AI steps on Claude Code only sets "modelSet": "claude-only" in harness.json now, so no step needs Codex',
    'next: hb apply --as <host>:<name> (your own name; a person at a terminal gives human:<their name>)']);
  assert.equal(hb('doctor', '--pointer').stdout, `${POINTER_LINES.join('\n')}\n`);
  const version = hb('--version');
  assert.match(version.stdout, /^hb \S+ revision \S+\n$/);
  assert.match(version.stderr, /^hb from .* \(shared: the hb on the PATH\); this project chose the central hb\n$/);
});

test('under a release older than this hb, brief and start name no role skill and give the update in one line', () => {
  const { project } = fixtures.ready();
  // An older task script: its start screen has no implementer field and no required skills.
  fs.writeFileSync(path.join(project, '.harness/bin/task.mjs'), `const a = process.argv.slice(2);
if (a[0] !== 'start') process.exit(1);
const s = { actor: 'codex:w1', roles: { coordinator: 0, po: 0, owner: 0, claims: [], build: 1, delegations: [] }, named: { coordinator: ['claude:coord'], po: [], owner: [], implementer: ['pool:agents'] }, noneNamed: false, next: null };
console.log(a.includes('--json') ? JSON.stringify(s) : 'hb start: an older screen');
`);
  const you = briefText(brief(project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: 'codex:w1' })).split('\n');
  const at = you.indexOf('you');
  assert.deepEqual(you.slice(at + 1, at + 3), ['  codex:w1: you are an implementer who may claim READY tasks; load (required for your role): hb-guide', `  ${OLDER_RELEASE}`]);
  const res = spawnSync(process.execPath, [HB, 'start', '--as', 'codex:w1', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  // The role card follows (hb start --as); the line comes right after the older screen.
  assert.match(res.stdout, new RegExp(`\\nhb start: an older screen\\n${OLDER_RELEASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`));
});

test('hb report --flow gives each stage, its count, the tasks that moved since, and what waits on a person', () => {
  const read = (args) => (args[0] === 'list' ? { tasks: [{ id: 'A-1', stage: 'READY' }, { id: 'A-2', stage: 'READY' }, { id: 'A-3', stage: 'DONE' }] }
    : args[0] === 'history' ? { history: [{ task: 'A-2', at: '2026-11-11T10:00:00Z' }, { task: 'A-3', at: '2026-11-01T00:00:00Z' }] }
      : { decisions: [{ task: 'A-1', kind: 'po-approval' }] });
  const f = flowOf('/nowhere', { since: '2026-11-10T00:00:00Z', read });
  assert.deepEqual(f.stages.find((s) => s.stage === 'READY'), { stage: 'READY', count: 2, tasks: ['A-1', 'A-2'], moved: ['A-2'] });
  assert.deepEqual(f.stages.find((s) => s.stage === 'DONE').moved, []);
  assert.match(flowText(f), /\n {2}READY +2 {2}moved: A-2\n/);
  assert.match(flowText(f), /waiting on a person: A-1 po-approval$/);
});

test('hb start in a folder with no harness prints the setup route', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-start-none-'));
  const res = spawnSync(process.execPath, [HB, 'start', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  // The install question comes first, where the agent meets hb in a project without one.
  assert.match(res.stdout, /^no harness yet\n {2}first ask the person whether this project uses the hb shared on this machine \(one update moves every project to a new hb\) or keeps its own \(.*; it changes only when this project updates it\), and install nothing before the answer; then run hb init .*, then hb apply --as <host>:<name>\n/);
  // The import writes people into roles, so the person runs it as themselves.
  assert.match(res.stdout, /the person then imports a Markdown task list one time, as themselves, .*\(an agent shows them the line\): hb task migrate .* --as human:<name>\n/);
});

test('hb help <command> prints the usage and one example of every command, and hb help task <command> one backlog command', () => {
  const hb = (...args) => spawnSync(process.execPath, [HB, ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true });
  const commands = [...usageBlock(fs.readFileSync(HB, 'utf8')).matchAll(/^ {2}([a-z]+)\b/gm)].map((m) => m[1]);
  assert.ok(commands.includes('start') && commands.includes('help'), commands.join(' '));
  for (const c of commands) {
    const res = hb('help', c);
    assert.equal(res.status, 0, c);
    assert.match(res.stdout, new RegExp(`^usage: hb ${c}\\b[^\\n]*\\n[\\s\\S]*\\nexample: hb [^\\n]*\\n$`), c);
  }
  // What only the usage text held: the integration, adjudication and recheck forms of run, and who may run them.
  const runHelp = hb('help', 'run').stdout;
  for (const s of ['harness-integrate --task ID', 'harness-adjudicate|harness-recheck', '--recover-launch', '--reconcile | --close', "Only the\n    task's coordinator or PO may launch and finish it"]) assert.ok(runHelp.includes(s), s);
  assert.match(hb('help', 'lane').stdout, /Only the coordinator or PO of every task may land/);
  const { project } = fixtures.ready();
  const claim = spawnSync(process.execPath, [HB, 'help', 'task', 'claim', '--project', project], { encoding: 'utf8', windowsHide: true });
  assert.equal(claim.status, 0, claim.stderr);
  assert.match(claim.stdout, /^usage: hb task <command>\n {2}claim <id> \|[^\n]*\nexample: hb task claim APP-3 --as codex:worker-1\n/);
  const all = run(project, ['help']);
  assert.equal(all.status, 0);
  assert.match(all.stdout, /^usage: task\.mjs/);
});
