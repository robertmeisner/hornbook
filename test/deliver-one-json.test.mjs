// DH-1715 (issue #188): the stdout of every hb deliver call, single or --batch, is its one result document; whatever the
// call writes on the way (progress, run notices, node lines of an in-process integration) goes to stderr.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { TEST_TMP } from './temp-root.mjs';
import { builderIdentity } from '../src/build.mjs';
import { deliverLines } from '../src/deliver-answer.mjs';
import { importHost } from '../src/host.mjs';
import { yesMissing } from '../src/pump-gather.mjs';
import { hashFile, treeHash } from '../src/util.mjs';
import { publishStandInState, standInSource } from './archon-stand-in.mjs';
import { git, refine, setup, task } from './backlog-helpers.mjs';
import { installWorkflows, ledgerFiles, PLATFORM, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const NODE_LINE = '[integrate-merge] Started';
const GROOM_RUN = 'abcdef01-2345-4789-abcd-ef0123456789';

// The stub task script of test/delivery-entry.test.mjs: every task it is asked about waits for acceptance.
const TASK_STUB = `const kind = process.argv[2];
if (kind === 'show') console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', meta: { coordinator: 'codex:worker', po: 'human:po', owner: 'human:owner' }, sections: { acceptance: 'criteria' } }));
else if (kind === 'next-step') console.log(JSON.stringify({ ledger: 'HEAD', steps: [{ id: 'DH-1', mine: true, lines: ['check the integrated result on main, then:', 'hb task accept DH-1 --expect-version v --as codex:worker', 'or, to send it back instead:', 'hb task reject DH-1 --as codex:worker'] }] }));
else if (kind === 'history') console.log(JSON.stringify({ ledger: 'HEAD', history: process.argv.includes('*') ? [] : [{ type: 'verify', receipt: 'receipts/DH-1/verify/01.json' }] }));
else console.log(JSON.stringify({ ledger: 'HEAD', version: 'v', stage: 'ACCEPTANCE', claim: { actor: { id: 'codex:worker' } }, open: { task: [], code: [] }, children: [] }));
`;

// A step of the delivery that writes a line to stdout through console.log, as runWorkflow writes an in-process
// integration's node lines: preloaded into hb, it writes NODE_LINE whenever the delivery asks the task script for a status.
const CHATTY = `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const original = cp.spawnSync;
cp.spawnSync = function spawnSync(c, a, o) {
  if (String(a?.[0]).endsWith('task.mjs') && a[1] === 'status') console.log(${JSON.stringify(NODE_LINE)});
  return original.call(this, c, a, o);
};
syncBuiltinESMExports();
`;

// A project the real CLI accepts before delivery runs (cliDeliveryProject in test/delivery-entry.test.mjs): an installed
// release with the stub task script, its ledger and the retained host the command verifies.
function cliDeliveryProject() {
  const project = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-one-'));
  const home = path.join(project, 'home');
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(path.join(rel, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rel, 'bin/task.mjs'), TASK_STUB);
  fs.mkdirSync(path.join(project, '.harness/bin'), { recursive: true });
  fs.copyFileSync(path.join(rel, 'bin/task.mjs'), path.join(project, '.harness/bin/task.mjs'));
  const content = treeHash(rel);
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint: 'lock', skills: {}, gates: {} }));
  const receipt = 'receipts/DH-1/verify/01.json';
  fs.mkdirSync(path.join(project, path.dirname(receipt)), { recursive: true });
  fs.writeFileSync(path.join(project, receipt), JSON.stringify({ task: 'DH-1', type: 'verify', run: 'source-1', integration: 'main', integrated: 'i'.repeat(40),
    reviewedHead: 'r'.repeat(40), range: { base: 'b'.repeat(40), head: 'i'.repeat(40) }, checks: [{ name: 'test', command: 'node test', exitCode: 0 }], launch: 'l1' }));
  const builder = builderIdentity();
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint: 'lock', builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test',
    files: { '.harness/bin/task.mjs': hashFile(path.join(project, '.harness/bin/task.mjs')) }, preexisting: {}, reused: {} }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', project, ...args], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin/task.mjs', receipt);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'installed release');
  importHost(ROOT, builder, { HB_HOME: home });
  const chatty = path.join(project, 'chatty #1.mjs');
  fs.writeFileSync(chatty, CHATTY);
  return { project, home, chatty };
}

const chattyCli = (f, args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), ...args, '--project', f.project], {
  encoding: 'utf8', windowsHide: true,
  env: { ...process.env, HB_HOME: f.home, NODE_OPTIONS: `--import=${pathToFileURL(f.chatty).href}` },
});

// What a full document holds and the short one leaves out (DH-3065).
const LARGE = ['status', 'taskDetails'];
const lastTwo = (r) => r.stderr.trimEnd().split(/\r?\n/).slice(-2);

// The one document stdout holds; a second document or a stray line fails here with the whole output.
const oneDocument = (r) => {
  try { return JSON.parse(r.stdout); } catch (e) {
    throw new Error(`stdout is not one JSON document (${e.message}): status ${r.status}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`);
  }
};

test('criterion 1: a single delivery whose step writes to stdout prints one JSON document and the line on stderr', () => {
  const f = cliDeliveryProject();
  const r = chattyCli(f, ['deliver', 'DH-1', '--json', '--as', 'codex:worker']);
  assert.equal(oneDocument(r).outcome, 'acceptance-required', r.stderr);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stderr.split(/\r?\n/).includes(NODE_LINE), r.stderr);
});

test('DH-3065: at acceptance the last two lines give the outcome and the first command of hb task next-step; only --json prints the large parts', () => {
  const f = cliDeliveryProject();
  const full = chattyCli(f, ['deliver', 'DH-1', '--json', '--as', 'codex:worker']);
  const short = chattyCli(f, ['deliver', 'DH-1', '--as', 'codex:worker']);
  const step = JSON.parse(chattyCli(f, ['task', 'next-step', 'DH-1', '--as', 'codex:worker', '--json']).stdout).steps[0];
  const command = step.lines.find((l) => l.startsWith('hb '));
  for (const r of [short, full]) {
    assert.equal(r.status, 0, r.stderr);
    const [outcome, next] = lastTwo(r);
    assert.match(outcome, /^hb: DH-1 .*acceptance/);
    assert.match(next, /^next: .*(packet|check)/);
    assert.ok(next.endsWith(command), `${next}\n${command}`);
  }
  const all = oneDocument(full), less = oneDocument(short);
  assert.deepEqual(LARGE.filter((k) => k in all), LARGE);
  assert.deepEqual(Object.keys(less), Object.keys(all).filter((k) => !LARGE.includes(k)));
  assert.deepEqual([less.nextAction, less.packet.criteria], [all.nextAction, all.packet.criteria]);
});

test('criterion 3: a batch delivery whose step writes to stdout prints one JSON document', () => {
  const f = cliDeliveryProject();
  const r = chattyCli(f, ['deliver', '--batch', 'DH-1', 'DH-2', '--json', '--as', 'codex:worker']);
  const batch = oneDocument(r);
  assert.equal(batch.outcome, 'blocked', r.stderr);
  assert.deepEqual(batch.left.map((l) => l.task), ['DH-1', 'DH-2']);
  assert.ok(r.stderr.split(/\r?\n/).includes(NODE_LINE), r.stderr);
  assert.equal(r.stderr.split(/\r?\n/).filter((l) => l.startsWith('hb: left out ')).length, 2, r.stderr);
  // DH-3065: the outcome and the next step are the last two lines, after the tasks left out.
  assert.match(lastTwo(r)[0], /^hb: blocked: no task reached VERIFY/);
  assert.match(lastTwo(r)[1], /^next: for DH-1, run hb task status DH-1 --json$/);
});

// The groom path of issue #188: a real backlog whose DH-1 is REFINING and unclaimed, an installed release with
// hornbook-groom, and the stand-in Archon of test/archon-stand-in.mjs, whose groom run completes as it starts (run.completes).
function groomProject() {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'deliver-groom-'));
  const home = path.join(root, 'home');
  const STATE = path.join(root, 'state');
  fs.mkdirSync(STATE);
  const bin = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  publishStandInState(fs, STATE, { runs: [] });
  fs.writeFileSync(path.join(STATE, 'run.completes'), '');
  const shim = path.join(root, 'shim.cjs');
  fs.writeFileSync(shim, standInSource({ STATE, PIPE: path.join(root, 'ipc'), UUID: GROOM_RUN, HELLO_GRANDCHILD: '' }));
  const { project } = setup();
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  const facts = writeWorkflows(rel, { 'hornbook-groom': ['x'] });
  const tools = { archon: { version: 'test', bin: { [PLATFORM]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(rel, tools);
  fs.cpSync(path.join(project, '.harness/bin'), path.join(rel, 'bin'), { recursive: true });
  installWorkflows(project, rel);
  const content = releaseContent(rel);
  const builder = builderIdentity();
  const preexisting = Object.fromEntries(git(project, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(project, f))]));
  fs.writeFileSync(path.join(rel, 'release.json'), JSON.stringify({ id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools }));
  fs.writeFileSync(path.join(project, '.harness/active.json'), JSON.stringify({ release: 'test', content, lockFingerprint, builder }));
  fs.writeFileSync(path.join(project, '.harness/ledger.json'), JSON.stringify({ release: 'test', files: ledgerFiles(rel), reused: {}, preexisting }));
  git(project, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.harness/bin', '.archon/workflows/hornbook');
  git(project, 'commit', '-qm', 'activate test release');
  git(project, 'push', '-q', 'origin', 'main');
  importHost(ROOT, builder, { HB_HOME: home });
  return { project, home, STATE, shim };
}

test('criterion 2: a delivery that runs a groom prints one JSON document and its run notice on stderr only', () => {
  const f = groomProject();
  const r = spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'deliver', 'DH-1', '--json', '--as', 'claude:coord', '--project', f.project], {
    encoding: 'utf8', windowsHide: true,
    env: { ...process.env, HB_HOME: f.home, NODE_OPTIONS: `--require=${JSON.stringify(f.shim.replaceAll('\\', '/'))}` },
  });
  const answer = oneDocument(r);
  assert.equal(typeof answer.outcome, 'string', r.stdout);
  const notice = new RegExp(`^hb: run ${GROOM_RUN} keeps going if this command ends`, 'm');
  assert.match(r.stderr, notice);
  assert.doesNotMatch(r.stdout, /keeps going/);
});

const deliverRefined = (f, ...more) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'deliver', 'DH-1', '--as', 'claude:coord', ...more, '--project', f.project], {
  encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: f.home, NODE_OPTIONS: `--require=${JSON.stringify(f.shim.replaceAll('\\', '/'))}` },
});

test('DH-3065: the stop for approval prints at most 25 lines and ends with what to read before the command', () => {
  const f = groomProject();
  refine(f.project, 'DH-1', 'claude:coord');
  const grill = path.join(f.home, 'grill.json');
  fs.writeFileSync(grill, JSON.stringify({ findings: [] }));
  task(f.project, ['record', 'DH-1', 'grill', '--file', grill], { as: 'claude:reviewer', env: { HB_SESSION: 's-rev' } });
  const short = deliverRefined(f), full = deliverRefined(f, '--json');
  const answer = oneDocument(short);
  assert.equal(answer.outcome, 'approval-required', short.stderr);
  const lines = `${short.stdout}${short.stderr}`.trimEnd().split(/\r?\n/);
  assert.ok(lines.length <= 25, `${lines.length} lines\n${lines.join('\n')}`);
  for (const r of [short, full]) {
    assert.equal(r.status, 0, r.stderr);
    const [outcome, next] = lastTwo(r);
    assert.match(outcome, /^hb: DH-1 .*approval/);
    assert.match(next, new RegExp(`^next: read the sections of version ${answer.version.slice(0, 12)}.*hb task ready DH-1 `, 'i'));
    assert.ok(next.endsWith(answer.command), next);
  }
  const all = oneDocument(full);
  assert.equal(all.status.id, 'DH-1');
  assert.deepEqual(Object.keys(answer), Object.keys(all).filter((k) => k !== 'status'));
  assert.deepEqual([answer.sections, answer.nextAction], [all.sections, all.nextAction]);
  // Where the goal fit is required, a batch that built nothing ends with that command, not with the reason for it.
  task(f.project, ['set', 'goalFit', 'required', '--channel', 'test'], { as: 'human:owner' });
  const batch = deliverRefined(f, 'DH-2', '--batch');
  assert.match(lastTwo(batch)[1], /^next: for DH-1, .*: hb task goal-fit DH-1 yes\|partly\|no "<reason>" --as claude:coord$/, batch.stderr);
});

test('DH-3065: every other stop ends with its outcome and its first command, or with who acts', () => {
  const said = (r, step) => deliverLines({ task: 'DH-1', ...r }, { actor: 'codex:worker', step });
  const stop = (nextAction, more = {}) => said({ outcome: 'blocked', reason: 'why\nit stopped', nextAction, ...more });
  // The condition before a command stays, what follows it goes, and punctuation inside quotes ends nothing.
  assert.deepEqual(said({ outcome: 'fast-lane-proposed', nextAction: 'Inspect each criterion, then confirm with hb task fast-lane DH-1 --reason "a, b; c. d" --as codex:worker. To decline, run hb task fast-lane DH-1 --full.' }),
    ['hb: DH-1 can take the fast lane, if you confirm it', 'next: inspect each criterion, then confirm with hb task fast-lane DH-1 --reason "a, b; c. d" --as codex:worker']);
  assert.deepEqual(stop('hb run --check r1 --as codex:worker; hb run --check r2 --as codex:worker'), ['hb: blocked: why it stopped', 'next: run hb run --check r1 --as codex:worker']);
  assert.equal(stop('run git push origin main, then run hb deliver DH-1 --as codex:worker again')[1], 'next: run git push origin main');
  // An explanation in brackets belongs to its command, whatever punctuation it holds.
  const pushed = 'hb lane land --as <coordinator> (the head is pushed; the receipts are owed; with a stale pass, hb lane check first)';
  assert.equal(stop(`${pushed}, or hb lane drop --give-up <task> --as <coordinator>`)[1], `next: run ${pushed}`);
  // DH-3161: the words that ask for every yes at once are no part of the command, so it can be copied.
  const yes = yesMissing(['DH-1', 'DH-2'].map((id) => ({ id, reviewedHead: 'a'.repeat(40), coordinator: 'codex:worker' })));
  assert.match(yes, / \(give all of them at once/);
  assert.equal(stop(`its check has passed and ${yes}; a running hb pump --land then lands it`)[1],
    `next: its check has passed and only the yes is missing for DH-1 DH-2: hb task land-yes DH-1@${'a'.repeat(40)} DH-2@${'a'.repeat(40)} --as codex:worker`);
  // The three dots of a form belong to the command.
  const lane = 'hb lane prep <task>... (if no other task is to join it, remove it with hb lane drop)';
  assert.equal(stop(lane)[1], `next: run ${lane}`);
  assert.equal(stop(`${lane}. Then land it.`)[1], `next: run ${lane}`);
  // At acceptance the answer of hb task next-step stands, also where it says to wait for a timed check.
  assert.equal(said({ outcome: 'acceptance-required', nextAction: 'record your decision with: hb task accept DH-1' }, { mine: false, lines: ['DH-1 waits: the check after the landing is due; acceptance follows that check (hb task show DH-1)'] })[1],
    'next: DH-1 waits: the check after the landing is due; acceptance follows that check (hb task show DH-1)');
  assert.equal(stop('Retry after the holder finishes.')[1], 'next: codex:worker acts: retry after the holder finishes.');
  assert.match(said({ outcome: 'admission-required', nextAction: 'Assess the current active runs, then continue with hb deliver DH-1 --as codex:worker --admission "<decision>". Use existing authority.' })[1], /^next: assess .*--admission "<decision>"$/);
  assert.match(said({ outcome: 'approval-required', version: 'a'.repeat(64), command: 'hb task ready DH-1', goalFitCommand: 'hb task goal-fit DH-1 yes "<reason>"' })[1], /^next: read the sections .*coordinator records the goal fit: hb task goal-fit DH-1 yes "<reason>"$/);
  // A batch: the lane's own next step once something was built, and the first command of the landing.
  assert.equal(stop('hb lane status; then hb lane land', { built: ['DH-1'], left: [{ task: 'DH-2', nextAction: 'hb run --check r1' }] })[1], 'next: run hb lane status');
  assert.deepEqual(said({ outcome: 'landed', landed: ['DH-1'], left: [{ task: 'DH-2' }], lines: ['pushed', 'next: check the result on main, then:', 'next: hb task accept DH-1', 'next: hb task reject DH-1'] }),
    ['hb: landed DH-1; left out DH-2', 'next: check the result on main, then: hb task accept DH-1']);
});
