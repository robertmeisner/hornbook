// DH-3070: one confirmation by the coordinator hands the faults a tryout found to the next repair of its task.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { advance, git, ledgerTip, makeReady, run, setup, stageOf, task, writeJsonFile } from './backlog-helpers.mjs';
import { hbHere } from './hb-here.mjs';
import { installWorkflows, ledgerFiles, legacyWorkflow, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';
import { preflightRun, readRunInput } from '../src/run-preflight.mjs';
import { builderIdentity } from '../src/build.mjs';
import { protectReference } from '../src/deliverables.mjs';
import { hostPath, importHost } from '../src/host.mjs';
import { tryoutLines } from '../src/tryout.mjs';
import { hashFile } from '../src/util.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const RUN = '30700000-0000-4000-8000-000000000001';
const COORDINATOR = 'claude:coord';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

// What the tryout found: a fault with a tried repair (`patch`), or with the reason why none was tried.
const fault = (id, severity, title, patch) => ({ id, viewpoint: 'a newcomer', title, severity, steps: ['open the page', 'press Save'], expected: `${title}: fixed`, happened: `${title}: broken`,
  seen: 'seen', inBase: 'no', baseNote: '', reason: 'tried twice', patch, repair: patch ? { patch: `repairs/${id}.patch`, sha256: sha(patch), note: 'saves the page' } : { none: 'needs a new page' } });
const BLOCKER = fault('1-1', 'blocker', 'The save button loses the text', 'diff --git a/one b/one\r\n+\u00e9\n');
const SMALLER = fault('2-1', 'should', 'The total is one line too low', 'diff --git a/two b/two\n');

// A project whose DH-1 stands at `stage`, and the finished tryout of its reviewed head, read through a stand-in Archon.
function tried(stage, faults) {
  const { project: p, root, remote } = setup(1);
  const home = path.join(root, 'home');
  const plat = `${process.platform}-${process.arch}`;
  const archon = path.join(home, '.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(path.dirname(archon), { recursive: true });
  placeStandIn(archon);
  const relDir = path.join(p, '.harness/releases/test');
  const gates = { 'hornbook-tryout': ['provenance', 'final-gate'], 'hornbook-task': ['provenance', 'verify', 'final-gate'] };
  fs.mkdirSync(relDir, { recursive: true });
  fs.cpSync(path.join(p, '.harness/bin'), path.join(relDir, 'bin'), { recursive: true });
  const facts = writeWorkflows(relDir, gates, { 'hornbook-task': legacyWorkflow(gates['hornbook-task']) });
  const tools = { archon: { version: 'test', bin: { [plat]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(relDir, tools);
  const content = releaseContent(relDir);
  const builder = builderIdentity();
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
  const preexisting = Object.fromEntries(git(p, 'ls-files', '.harness/bin').split('\n').map((f) => [f, hashFile(path.join(p, f))]));
  write(path.join(p, '.harness/active.json'), { release: 'test', content, lockFingerprint, builder });
  write(path.join(p, '.harness/ledger.json'), { release: 'test', files: ledgerFiles(relDir), preexisting, reused: {} });
  write(path.join(relDir, 'release.json'), { id: 'test', content, lockFingerprint, skills: {}, gates: facts.gates, sessions: facts.sessions, tools });
  installWorkflows(p, relDir);
  git(p, 'add', '-f', '.harness/active.json', '.harness/ledger.json', '.archon/workflows');
  git(p, 'commit', '-qm', 'release fixture');
  git(p, 'push', '-q', 'origin', 'main');
  const baseline = git(p, 'rev-parse', 'HEAD');
  importHost(ROOT, builder, { HB_HOME: home });

  makeReady(p, 'DH-1');
  task(p, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(p, 'DH-1', stage);
  git(p, 'checkout', '-q', 'main');
  const head = task(p, ['status', 'DH-1', '--json']).reviewedHead;

  const art = path.join(root, 'artifacts/runs', RUN);
  write(path.join(art, 'provenance.json'), { run: RUN, release: 'test', lockFingerprint, builder, baseline });
  for (const f of faults) if (f.patch) write(path.join(art, f.repair.patch), f.patch);
  const file = path.join(art, 'proposal.json');
  write(file, { run: RUN, task: 'DH-1', title: 'Save a page', version: 'v1', base: baseline, head, counts: { found: faults.length, listed: faults.length },
    faults: faults.map(({ patch: _patch, ...f }) => f), leftOut: [], searchers: [{ viewpoint: 'a newcomer', finished: true, used: 'the page' }] });
  const wt = path.join(root, 'wt');
  git(p, 'worktree', 'add', '-q', '--detach', wt, 'main');
  const detail = path.join(root, 'detail.json');
  write(detail, { id: RUN, workflow_name: 'hornbook-tryout', status: 'completed', user_message: 'DH-1', working_path: wt, checkout_baseline: { commit: baseline },
    transcript_path: `${root}/logs/${RUN}.jsonl`, runs: [], nodes: gates['hornbook-tryout'].map((nodeId) => ({ nodeId, state: 'completed' })) });
  const shim = path.join(root, 'archon-shim.cjs');
  write(shim, `if (/[\\\\/]tools[\\\\/]archon[\\\\/]/.test(process.execPath)) {
    const project = require('path').basename(process.argv[1] ?? '') === 'project';
    require('fs').writeSync(1, project ? '{"projects":[]}' : require('fs').readFileSync(${JSON.stringify(detail)}, 'utf8')); process.exit(0);
  }`);
  const env = { HB_HOME: home, HB_ACTOR: '', NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` };
  const receipts = () => task(p, ['history', '--task', 'DH-1', '--json']).history.filter((r) => r.run === RUN || r.actor?.id === `archon:${RUN}:refute`).map((r) => r.type).sort();
  const references = path.join(p, 'hb-deliverables/DH-1/references');
  const kept = () => (fs.existsSync(references) ? fs.readdirSync(references).filter((f) => f.endsWith('.patch')).map((f) => sha(fs.readFileSync(path.join(references, f)))).sort() : []);
  return { p, root, remote, file, art, wt, head, digest: sha(fs.readFileSync(file)), receipts, kept, tip: () => ledgerTip(remote),
    // `hb run --check` in this process, with what the coordinator typed; `typed` is one real start of the command line.
    confirm: (opts = {}) => hbHere(hostPath(builder, { HB_HOME: home }), { project: p, cwd: process.cwd(), env, opts: { check: RUN, as: COORDINATOR, digest: sha(fs.readFileSync(file)), ...opts } }),
    typed: (...args) => spawnSync(process.execPath, [path.join(ROOT, 'bin/hb.mjs'), 'run', '--check', RUN, '--as', COORDINATOR, '--project', p, ...args], { encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true }),
    // The message of the next build, with the notes it encodes for the steps as they read them.
    nextBuild: (actor = 'codex:w1') => { const { message } = preflightRun(p, 'hornbook-task', '', { task: 'DH-1', actor }); return [message, ...readRunInput(message)].join('\n'); } };
}

// What a command printed, on both streams; the `next:` lines of it, without that word; and the commands a screen gives alone on a line.
const said = (t, args, as) => { const r = run(t.p, args, { as }); assert.equal(r.status, 0, r.stderr); return r.stdout + r.stderr; };
const nextLines = (text) => [...text.matchAll(/^next: (.*)$/gm)].map(([, line]) => line);
const commands = (text) => [...text.matchAll(/^ *(hb (?:task claim|run hornbook-task|deliver) .*)$/gm)].map(([, line]) => line);
const briefLine = (t, as) => said(t, ['brief'], as).split('\n').find((line) => /DH-1\b.*(repair|claim|review|adjudicate): /.test(line)) ?? '';
const BUILD = 'hb run hornbook-task --task DH-1 --as codex:w1';
const release = (t) => task(t.p, ['release', 'DH-1', '--reason', 'its builder is gone'], { as: 'codex:w1' });

const nothingRecorded = (t, before) => assert.deepEqual([t.tip(), t.kept()], [before, []]);

for (const stage of ['VERIFY', 'ACCEPTANCE']) {
  test(`one confirmation sends a task at ${stage} back to repair, and its next build gets every fault and tried repair`, async () => {
    const t = tried(stage, [BLOCKER, SMALLER]);
    const shown = await t.confirm({ digest: undefined });
    assert.match(shown.stdout, new RegExp(`hb run --check ${RUN} --digest ${t.digest} --as`), 'the list names the command that confirms it');
    const shownJson = JSON.parse((await t.confirm({ digest: undefined, json: true })).stdout);
    assert.equal(Object.hasOwn(shownJson, 'adjudicated'), false);
    assert.deepEqual([stageOf(t.p, 'DH-1'), t.receipts()], [stage, []]);
    const done = await t.confirm();
    assert.equal(done.status, 0, done.stderr);
    assert.equal(stageOf(t.p, 'DH-1'), 'REVIEW');
    // codex:w1 holds the claim, so it alone starts the repair; every screen says so and none asks for a review first.
    const waits = `DH-1 has accepted findings to repair; its claimant (codex:w1) repairs them: ${BUILD}`;
    assert.deepEqual(nextLines(done.stdout + done.stderr), [waits]);
    assert.doesNotMatch(done.stdout + done.stderr, /needs an independent review|whoever holds its claim/);
    for (const [as, lines] of [[COORDINATOR, [waits]], ['claude:other', [waits]], ['codex:w1', [BUILD, 'hb run --wait <the run id it printed> --as codex:w1']]]) {
      assert.deepEqual(said(t, ['next-step', 'DH-1'], as).trim().split('\n').map((l) => l.trim().replace(/^next: /, '')), lines, as);
    }
    assert.deepEqual(commands(said(t, ['start'], 'codex:w1')), [BUILD]);
    assert.ok(briefLine(t, 'codex:w1').includes(`repair: ${BUILD}`), briefLine(t, 'codex:w1'));
    assert.deepEqual(t.receipts(), ['adjudication', 'review']);
    // Fault and repair reach the build through its own message, which nobody wrote by hand.
    const message = t.nextBuild();
    for (const f of [BLOCKER, SMALLER]) {
      assert.match(message, new RegExp(`#${f.id} \\(${f.severity}, head ${t.head.slice(0, 7)}`));
      for (const said of [f.title, 'press Save', f.expected, f.happened]) assert.ok(message.includes(said), `${said} is in ${message}`);
      assert.match(message, new RegExp(`Reference: source .*SHA-256 ${f.repair.sha256}`));
    }
    assert.deepEqual(t.kept(), [BLOCKER, SMALLER].map((f) => f.repair.sha256).sort());

    const before = t.tip();
    const again = await t.confirm();
    assert.equal(again.status, 0, again.stderr);
    assert.match(again.stdout + again.stderr, /already/);
    assert.deepEqual([t.tip(), t.receipts().length, t.kept().length], [before, 2, 2]);

    // A plain check afterwards names the receipt instead of the command that confirms, also once the worktree is given back.
    for (const gone of [false, true]) {
      if (gone) git(t.p, 'worktree', 'remove', '--force', t.wt);
      const [text, json] = [await t.confirm({ digest: undefined }), await t.confirm({ digest: undefined, json: true })];
      assert.equal(text.status, 0, text.stderr);
      const named = text.stdout.match(/receipts\/DH-1\/\S+-adjudication-\w+\.json/)?.[0];
      assert.ok(named, `the check names the receipt, worktree given back: ${gone}\n${text.stdout}`);
      assert.ok(text.stdout.includes(BLOCKER.title), 'the list itself stays');
      assert.doesNotMatch(text.stdout + text.stderr, /--digest|--set-aside|only your confirmation/);
      const answer = JSON.parse(json.stdout);
      assert.deepEqual([answer.adjudicated, answer.recorded, answer.actionable.next_action], [{ task: 'DH-1', receipt: named, counted: true }, gone ? null : shownJson.recorded, null]);
      assert.doesNotMatch(answer.tryout.join('\n'), /--digest/);
    }
    assert.equal(t.tip(), before);
  });
}

test('the check gives the confirming command again once the receipt no longer counts', async () => {
  const t = tried('VERIFY', [BLOCKER]);
  assert.equal((await t.confirm()).status, 0);
  task(t.p, ['reject', 'DH-1', '--to', 'READY', '--reason', 'another way', '--channel', 'chat: yes'], { as: 'human:robert' });
  const { stdout } = await t.confirm({ digest: undefined });
  assert.match(stdout, new RegExp(`hb run --check ${RUN} --digest ${t.digest} --as`));
  assert.doesNotMatch(stdout, /-adjudication-/);
});

test('a confirmed task nobody holds is offered to an agent who may build, and the printed claim leads to its repair', async () => {
  const t = tried('VERIFY', [BLOCKER]);
  release(t);
  const done = await t.confirm();
  assert.equal(done.status, 0, done.stderr);
  const claim = (as) => `hb task claim DH-1 --as ${as}`;
  assert.equal(nextLines(done.stderr)[1], claim(COORDINATOR));
  assert.doesNotMatch(done.stdout + done.stderr, /needs an independent review|whoever holds its claim/);
  assert.deepEqual(commands(said(t, ['next-step', 'DH-1'], 'codex:w2').replace(/^next: /gm, '')), [claim('codex:w2'), BUILD.replace('w1', 'w2')]);
  assert.deepEqual(commands(said(t, ['start'], 'codex:w2'))[0], claim('codex:w2'));
  assert.match(briefLine(t, 'codex:w2'), /claim: hb task claim DH-1 --as <you>/);
  // A person cannot build a task agents build, so they read who claims it, and hb task next offers them nothing.
  assert.match(said(t, ['next-step', 'DH-1'], 'human:sam'), /its implementer \(.+\) claims it: hb task claim DH-1 --as <an implementer>/);
  assert.match(run(t.p, ['next'], { as: 'human:sam' }).stderr, /no task is available for this actor/);
  // A proposal for several builds, which the pump and hb deliver read, stays at READY tasks.
  assert.deepEqual(task(t.p, ['next', '--parallel', '1', '--json'], { as: 'codex:w2' }).tasks, []);
  // A trial of hb task next, so the printed claim below meets a task that is still free.
  assert.match(said(t, ['next', '--dry-run'], 'codex:w3'), /receipts\/DH-1\/\S+-claim-/);
  assert.deepEqual(nextLines(said(t, claim('codex:w2').split(' ').slice(2, 4), 'codex:w2'))[0], BUILD.replace('w1', 'w2'));
  assert.ok(t.nextBuild('codex:w2').includes(BLOCKER.title));
});

test('a claim that moves the landed branch to the head of main still leads to the repair', async () => {
  const t = tried('VERIFY', [BLOCKER]);
  const before = git(t.p, 'rev-parse', 'main');
  git(t.p, 'merge', '-q', '--no-ff', '-m', 'integrate DH-1', t.head);
  git(t.p, 'push', '-q', 'origin', 'main');
  const integrated = git(t.p, 'rev-parse', 'main');
  task(t.p, ['record', 'DH-1', 'verify', '--file', writeJsonFile(t.root, 'v.json', { integrated, integration: 'main', range: { base: before, head: integrated }, reviewedHead: t.head, checks: [{ name: 'test', exitCode: 0 }] })], { as: COORDINATOR });
  assert.equal(stageOf(t.p, 'DH-1'), 'ACCEPTANCE');
  release(t);
  assert.equal((await t.confirm()).status, 0);
  task(t.p, ['claim', 'DH-1'], { as: 'codex:w1' });
  const { claim, inputs } = task(t.p, ['status', 'DH-1', '--json']);
  assert.deepEqual([claim.baseline, inputs.taskBranch], [integrated, integrated], 'the claim moved the branch');
  assert.equal(commands(said(t, ['next-step', 'DH-1'], 'codex:w1').replace(/^next: /gm, ''))[0], BUILD);
  assert.deepEqual(commands(said(t, ['start'], 'codex:w1')), [BUILD]);
  assert.ok(briefLine(t, 'codex:w1').includes(`repair: ${BUILD}`), briefLine(t, 'codex:w1'));
});

test('after a tryout that did not pass, the owner sends the task back as printed and a reviewer records the fault', () => {
  for (const stage of ['VERIFY', 'ACCEPTANCE']) {
    const t = tried(stage, [BLOCKER]);
    const lines = tryoutLines({ run: RUN, workflow: 'hornbook-tryout', artifacts: t.art, gates: { 'final-gate': 'completed' }, verdict: 'blocked' }).join('\n');
    const [, reject] = /hb task (reject DH-1 --to REVIEW .*? --as )<owner>/.exec(lines) ?? assert.fail(lines);
    const args = [...reject.replace(/"<[^"]*>"/g, '"seen"').matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, word]) => quoted ?? word);
    task(t.p, args.slice(0, -1), { as: 'human:robert' });
    assert.equal(stageOf(t.p, 'DH-1'), 'REVIEW', stage);
    const base = task(t.p, ['status', 'DH-1', '--json']).batchBaseline;
    task(t.p, ['record', 'DH-1', 'review', '--file', writeJsonFile(t.root, 'fault.json', { base, head: t.head, findings: [{ id: 'F1', severity: 'blocker', text: BLOCKER.title }] })], { as: 'claude:reviewer' });
    const status = task(t.p, ['status', 'DH-1', '--json']);
    assert.deepEqual([status.stage, status.open.code.map((f) => f.finding)], ['REVIEW', ['F1']], stage);
  }
});

test('a fault set aside with a reason does not reach the build', () => {
  const t = tried('VERIFY', [BLOCKER, SMALLER]);
  const before = t.tip();
  for (const [given, why] of [[['2-1'], /reason/], [['9-9: not ours'], /9-9/], [['2-1: the page wants it so', '2-1: only in an old browser'], /fault 2-1 twice/]]) {
    const refused = t.typed('--digest', t.digest, ...given.flatMap((text) => ['--set-aside', text]));
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, why);
  }
  assert.match(t.typed('--set-aside', '2-1: wanted so').stderr, /--digest/);
  nothingRecorded(t, before);
  const done = t.typed('--digest', t.digest, '--set-aside', '2-1: the page wants it so');
  assert.equal(done.status, 0, done.stderr);
  assert.equal(stageOf(t.p, 'DH-1'), 'REVIEW');
  const message = t.nextBuild();
  assert.ok(message.includes(BLOCKER.title));
  assert.ok(!message.includes(SMALLER.title) && !message.includes(SMALLER.repair.sha256), message);
  assert.deepEqual(t.kept(), [BLOCKER.repair.sha256]);
  // The reason can be read later in the receipt the confirmation names.
  const decision = JSON.parse(git(t.p, 'show', `${t.tip()}:${done.stdout.match(/receipts\/DH-1\/\S+-adjudication-\w+\.json/)[0]}`));
  assert.equal(decision.dispositions.find((d) => d.finding === '2-1').reason, 'the page wants it so');
});

test('a confirmation refused at the push and given again with a fault set aside takes back only the repair it kept itself', async () => {
  const byHand = (t) => protectReference(t.p, path.join(t.art, SMALLER.repair.patch), { task: 'DH-1', actor: COORDINATOR, show: task(t.p, ['show', 'DH-1', '--json']) });
  for (const [name, before, after] of [['nobody protected it', false, false], ['protected by hand before', true, false], ['protected by hand after', false, true]]) {
    const t = tried('VERIFY', [BLOCKER, SMALLER]);
    if (before) byHand(t);
    const hook = path.join(t.remote, 'hooks/pre-receive');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const stopped = await t.confirm();
    assert.notEqual(stopped.status, 0, name);
    assert.deepEqual([t.receipts(), t.kept().length], [[], 2], `${name}: it stopped after the files and before the receipt`);
    fs.rmSync(hook);
    if (after) byHand(t);
    const done = await t.confirm({ 'set-aside': ['2-1: the page wants it so'] });
    assert.equal(done.status, 0, done.stderr);
    const message = t.nextBuild();
    assert.ok(message.includes(BLOCKER.title) && message.includes(BLOCKER.repair.sha256), name);
    assert.ok(!message.includes(SMALLER.title), name);
    assert.equal(message.includes(SMALLER.repair.sha256), before || after, name);
    assert.equal(t.kept().length, before || after ? 2 : 1, name);
  }
});

test('a task stays where it is when every fault is set aside or the tryout found none', async () => {
  for (const [faults, setAside] of [[[BLOCKER, SMALLER], ['1-1: only in an old browser', '2-1: the page wants it so']], [[], []]]) {
    const t = tried('VERIFY', faults);
    const done = await t.confirm({ 'set-aside': setAside });
    assert.equal(done.status, 0, done.stderr);
    assert.deepEqual([stageOf(t.p, 'DH-1'), t.receipts(), t.kept()], ['VERIFY', ['adjudication', 'review'], []]);
    const before = t.tip();
    const again = await t.confirm({ 'set-aside': setAside });
    assert.deepEqual([again.status, t.tip()], [0, before]);
  }
});

test('a wrong digest, another actor and a changed repair record nothing, and a confirmation that stopped halfway is finished', async () => {
  const t = tried('VERIFY', [BLOCKER, SMALLER]);
  const before = t.tip();
  const repair = path.join(t.art, SMALLER.repair.patch);
  for (const [given, why] of [[{ digest: sha('x') }, /no longer has sha256/], [{ digest: 'xyz' }, /64-character/], [{ as: 'codex:w1' }, /codex:w1 is not the coordinator/]]) {
    const refused = await t.confirm(given);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, why);
  }
  fs.writeFileSync(repair, 'other bytes\n');
  assert.match((await t.confirm()).stderr, /2-1\.patch/);
  nothingRecorded(t, before);

  // Stopped after the first repair was kept, before anything reached the ledger.
  fs.writeFileSync(repair, SMALLER.patch);
  protectReference(t.p, path.join(t.art, BLOCKER.repair.patch), { task: 'DH-1', actor: COORDINATOR, show: task(t.p, ['show', 'DH-1', '--json']) });
  const done = await t.confirm();
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual([t.receipts(), t.kept().length], [['adjudication', 'review'], 2]);
});

test('a list that no longer fits its task is not recorded, and hb names the way on', async () => {
  const refusal = async (t, ...says) => {
    const before = t.tip();
    const refused = await t.confirm();
    assert.equal(refused.status, 1);
    for (const said of says) assert.match(refused.stderr, said);
    assert.ok(refused.stderr.includes(t.file), 'hb says where the list is');
    nothingRecorded(t, before);
    return refused.stderr;
  };
  const finished = tried('ACCEPTANCE', [BLOCKER]);
  advance(finished.p, 'DH-1', 'DONE');
  await refusal(finished, /DH-1 is finished/, /hb task new/);
  const clean = tried('ACCEPTANCE', []);
  advance(clean.p, 'DH-1', 'DONE');
  assert.doesNotMatch(await refusal(clean, /DH-1 is finished/, /nothing to hand on/), /hb task new/);

  const moved = tried('VERIFY', [BLOCKER]);
  task(moved.p, ['pause', 'DH-1', '--reason', 'hold'], { as: COORDINATOR });
  const paused = await refusal(moved, /DH-1 is paused/, /only a person resumes it: its PO \(human:robert\)/);
  // The command it names works as printed, once the words are filled in.
  const [, resume] = /`hb task (resume [^`]+)`/.exec(paused);
  const args = [...resume.replace(/"<[^"]*>"/g, '"go on"').matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, word]) => quoted ?? word);
  assert.equal(args.at(-1), COORDINATOR);
  task(moved.p, args.slice(0, -2), { as: args.at(-1) });
  assert.equal(task(moved.p, ['status', 'DH-1', '--json']).condition, null);

  git(moved.p, 'checkout', '-q', '-B', 'work', 'origin/hb/task/DH-1');
  git(moved.p, 'commit', '-q', '--allow-empty', '-m', 'another repair');
  git(moved.p, 'push', '-q', 'origin', 'work:hb/task/DH-1');
  git(moved.p, 'checkout', '-q', 'main');
  const review = { base: task(moved.p, ['status', 'DH-1', '--json']).batchBaseline, head: git(moved.p, 'rev-parse', 'work'), findings: [] };
  task(moved.p, ['record', 'DH-1', 'review', '--file', writeJsonFile(moved.root, 'r.json', review)], { as: 'claude:reviewer' });
  await refusal(moved, /reviewed again/, /hb run hornbook-tryout --task DH-1/);

  // Back without a review: nothing may send the reader to look for one.
  task(moved.p, ['scope-change', 'DH-1', '--reason', 'narrower', '--channel', 'chat: yes'], { as: 'human:robert' });
  assert.doesNotMatch(await refusal(moved, /no reviewed change now/, new RegExp(`at ${stageOf(moved.p, 'DH-1')}`), /hb run hornbook-tryout --task DH-1/), /reviewed again/);
});
