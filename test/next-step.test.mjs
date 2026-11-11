// The next step a command prints, by task stage and the role of the actor who ran it (lib/next-step.mjs), and the
// commands that print it: the start screen, the writes of hb task, and hb help for every command.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ADMISSION, nextStep } from '../components/backlog/lib/next-step.mjs';
import { usageBlock } from '../src/guide.mjs';
import { advance, fixtures, makeReady, run, setup, snapshot, task } from './backlog-helpers.mjs';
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

// stage, the actor's roles and what else differs, whether the actor acts, and the exact lines.
const TABLE = [
  ['REFINING, coordinator, no goal-fit line', { stage: 'REFINING', roles: ['coordinator'], goalFit: false }, true,
    ['hb task goal-fit APP-1 yes|partly|no "<the goals it serves and why>" --as claude:coord', 'hb run harness-groom --task APP-1 --as claude:coord', 'hb run --wait <the run id it printed> --as claude:coord', 'hb task status APP-1']],
  ['REFINING with open grill findings, coordinator', { stage: 'REFINING', openTask: true, roles: ['coordinator'] }, true, ADJUDICATE('task')],
  ['REFINING with open grill findings, PO', { stage: 'REFINING', openTask: true, actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 has open grill findings; its coordinator (claude:coord) weighs them']],
  ['REFINING, only the PO approval missing, PO', { stage: 'REFINING', onlyPo: true, actor: 'human:pat', roles: ['po', 'owner'] }, true,
    ['hb task ready APP-1 --channel "<your words and where you said them>" --as human:pat']],
  ['REFINING, only the PO approval missing, coordinator', { stage: 'REFINING', onlyPo: true, roles: ['coordinator'] }, false,
    ['APP-1 waits for its PO (human:pat): hb task ready APP-1 --channel "<the PO\'s words>" --as human:pat']],
  ['REFINING, no role', { stage: 'REFINING', actor: 'codex:w1', roles: ['implementer'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks']],
  ['REFINING, PO who does not coordinate', { stage: 'REFINING', actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is being refined by its coordinator (claude:coord); hb task status APP-1 names what READY lacks']],
  ['IDEA with no coordinator yet', { stage: 'IDEA', coordinator: '' }, false,
    ["set po, owner, coordinator and implementer in APP-1's file under backlog/tasks/, then:", 'hb task save APP-1 --as claude:coord']],
  ['READY, coordinator who may build', { roles: ['coordinator', 'implementer'] }, true,
    ['hb task claim APP-1 --as claude:coord', `hb deliver APP-1 --as claude:coord ${ADMISSION}`]],
  ['READY, PO by delegation who may build', { actor: 'claude:po-delegate', roles: ['po', 'implementer'], lead: false }, true,
    ['hb task claim APP-1 --as claude:po-delegate', 'hb run harness-task --task APP-1 --as claude:po-delegate', 'hb run --wait <the run id it printed> --as claude:po-delegate', DELEGATE('drive it with hb deliver')]],
  ['READY, builder', { actor: 'codex:w1', roles: ['implementer'] }, true,
    ['hb task claim APP-1 --as codex:w1', 'hb run harness-task --task APP-1 --as codex:w1', 'hb run --wait <the run id it printed> --as codex:w1']],
  ['READY, PO who may not build', { actor: 'human:pat', roles: ['po', 'owner'] }, false,
    ['APP-1 is READY for its implementer (pool:agents): hb task claim APP-1 --as <an implementer>']],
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
const start = (project, as) => run(project, ['start', ...(as ? ['--as', as] : [])]);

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
  assert.ok(lines.includes('never:') && lines.some((l) => l.startsWith('load: hb-delivery')), res.stdout);
});

test('the start screen gives the coordinator the foreground route, and an unnamed agent the names to choose from', () => {
  const { project } = fixtures.ready();
  const coord = start(project, 'claude:coord').stdout;
  assert.match(coord, /\nyou: claude:coord: coordinator of 1 open task\(s\); may claim 1 READY task\(s\)\n/);
  assert.match(coord, new RegExp(`\n {2}hb task claim DH-1 --as claude:coord\n {2}hb deliver DH-1 --as claude:coord ${ADMISSION.replace(/[()]/g, '\\$&')}\n`));
  assert.match(coord, /load: hb-delivery \(the stages and gates\); hb-coordinator \(your duties\); hb-batch/);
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

test('hb start in a folder with no harness prints the setup route', () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-start-none-'));
  const res = spawnSync(process.execPath, [HB, 'start', '--project', dir], { encoding: 'utf8', windowsHide: true });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stderr, '');
  assert.match(res.stdout, /^no harness yet\n {2}run hb init/);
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
