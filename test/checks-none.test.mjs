// DH-1052: a project declares in its manifest that its checks are judged outside the harness, so no internal check
// runs. The declaration is accepted only as the exact string `none`, recorded in the release, and every check gate
// records itself `not-applicable` instead of a pass; an undeclared empty map and a project with real checks stay as
// they were, and a task can neither record nor claim check evidence on a declared release.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { applyProject } from '../src/apply.mjs';
import { checksNotApplicable } from '../src/archon.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { preflightReport } from '../src/run-preflight-report.mjs';
import { builderIdentity, buildRelease } from '../src/build.mjs';
import { doctor, printDoctor } from '../src/doctor.mjs';
import { importHost } from '../src/host.mjs';
import { laneCheck, lanePrep } from '../src/lane.mjs';
import { loadManifest } from '../src/manifest.mjs';
import { calculateReport, formatReport } from '../src/runs.mjs';
import { runSync } from '../components/backlog/task.mjs';
import { statePath } from '../src/names.mjs';
import { readJson, writeJson } from '../src/util.mjs';
import { standInSource } from './archon-stand-in.mjs';
import { makeReady, setup, task, writeJsonFile } from './backlog-helpers.mjs';
import { fixture as laneFixture, message } from './lane-fixture.mjs';
import { installWorkflows, releaseContent, writeLock, writeWorkflows } from './release-fixture.mjs';
import { placeStandIn } from './stand-in-binary.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const GATE = path.join(ROOT, 'components/workflows/.shared/gate.mjs');
const SHARED = '.archon/workflows/hornbook/.shared';
// DH-2874: the one next step every place gives a project without a check.
const NEXT_STEP = /finished work cannot land without a check: add a check .*for texts a link check is enough/;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe', windowsHide: true }).trim();
const gitQuiet = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
const tmp = (name) => fs.mkdtempSync(path.join(TEST_TMP, `${name}-`));
const writeIn = (dir, rel, data) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
  return file;
};
const manifest = (extra = {}) => ({
  name: 'graded', version: '1.0.0', agents: ['claude'],
  archon: { provider: 'codex', model: 'm', effort: 'low', workflowSkills: ['x'] },
  components: {
    policy: { kind: 'policy', source: { type: 'local', path: path.join(ROOT, 'components/policy') } },
    workflows: { kind: 'workflows', source: { type: 'local', path: path.join(ROOT, 'test/fixtures/models/workflows') } },
  },
  ...extra,
});

// A project directory with a manifest; nothing is built unless the test asks.
function manifestProject(harness = manifest({ checks: 'none' })) {
  const dir = tmp('hb-none-manifest');
  writeIn(dir, 'hornbook.json', harness);
  return dir;
}

test('the manifest accepts only the exact string none, merges it through extends, and refuses the other forms', () => {
  const own = manifestProject(manifest({ checks: 'none' }));
  const loaded = loadManifest(own);
  assert.equal(loaded.checks, 'none');
  assert.deepEqual(loaded.checksNone, { file: 'hornbook.json', line: 'checks: none' });

  // A project's own none overrides an inherited check map.
  const base = tmp('hb-none-base');
  writeIn(base, 'base.json', { name: 'base', version: '0.1.0', checks: { test: 'base test' } });
  writeIn(base, 'hornbook.json', manifest({ extends: 'base.json', checks: 'none' }));
  const inheritedMap = loadManifest(base);
  assert.equal(inheritedMap.checks, 'none');
  assert.equal(inheritedMap.checksNone.file, 'hornbook.json');

  // A project with no checks key inherits none from a base, and the declaration names the base file.
  const fromBase = tmp('hb-none-from-base');
  writeIn(fromBase, 'base.json', { name: 'base', version: '0.1.0', checks: 'none' });
  writeIn(fromBase, 'hornbook.json', manifest({ extends: 'base.json' }));
  const inheritedOnly = loadManifest(fromBase);
  assert.equal(inheritedOnly.checks, 'none');
  assert.deepEqual(inheritedOnly.checksNone, { file: 'base.json', line: 'checks: none' });

  // A project's own check map overrides an inherited none, including an empty one.
  const inheritedNone = tmp('hb-none-inherited');
  writeIn(inheritedNone, 'base.json', { name: 'base', version: '0.1.0', checks: 'none' });
  writeIn(inheritedNone, 'hornbook.json', manifest({ extends: 'base.json', checks: { test: 'own test' } }));
  const ownMap = loadManifest(inheritedNone);
  assert.deepEqual(ownMap.checks, { test: 'own test' });
  assert.equal(ownMap.checksNone, undefined);
  writeIn(inheritedNone, 'hornbook.json', manifest({ extends: 'base.json', checks: {} }));
  const emptyOwn = loadManifest(inheritedNone);
  assert.deepEqual(emptyOwn.checks, {});
  assert.equal(emptyOwn.checksNone, undefined);

  // Another string, or none with a tier map, is refused with a message naming the accepted forms.
  const wrong = tmp('hb-none-wrong');
  writeIn(wrong, 'hornbook.json', manifest({ checks: 'yes' }));
  assert.throws(() => loadManifest(wrong), /checks must be a map of check names to commands, or the single string "none"/);
  writeIn(wrong, 'hornbook.json', manifest({ checks: 'none', checkTiers: { quick: { test: 'q' }, full: { test: 'f' }, singleTest: ['node', '{test}'] } }));
  assert.throws(() => loadManifest(wrong), /cannot be combined with checkTiers/);

  // An undeclared empty map stays today's value, with no declaration to record.
  const empty = manifestProject(manifest({ checks: {} }));
  const undeclared = loadManifest(empty);
  assert.deepEqual(undeclared.checks, {});
  assert.equal(undeclared.checksNone, undefined);
});

// A git project with an origin, as hb apply needs.
function applyProjectFixture(harness = manifest({ checks: 'none' })) {
  const dir = tmp('hb-none-apply');
  const remote = path.join(dir, '..', `${path.basename(dir)}-remote.git`);
  gitQuiet(path.dirname(dir), 'init', '-q', '--bare', remote);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 't');
  git(dir, 'config', 'user.email', 't@t');
  git(dir, 'remote', 'add', 'origin', remote);
  writeIn(dir, 'hornbook.json', harness);
  git(dir, 'add', 'hornbook.json');
  git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'initial');
  return dir;
}

test('a declared release builds, records the declaration, says so in the guide and activates', async () => {
  const dir = applyProjectFixture();
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  const shared = path.join(built.dir, 'archon/hornbook/.shared');
  assert.deepEqual(readJson(path.join(shared, 'checks.json')), {});
  assert.deepEqual(readJson(path.join(shared, 'checks-declaration.json')), { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  assert.equal(readJson(path.join(built.dir, 'release.json')).checks, 'none');
  assert.ok(!fs.existsSync(path.join(shared, 'check-tiers.json')));
  const guide = fs.readFileSync(path.join(built.dir, 'skills/hb-guide/SKILL.md'), 'utf8');
  assert.match(guide, /no internal check runs/);
  assert.match(guide, /hornbook\.json/);
  assert.match(guide, /checks: none/);

  // hb apply accepts the declared release and activates it.
  const applied = await applyProject(dir, { installTools: async () => ({}), doctor: () => ({ manual: [] }) });
  assert.equal(applied.activated, true);
  assert.equal(readJson(statePath(dir, 'active.json')).release, built.id);
  assert.deepEqual(checksNotApplicable(dir, built.id), { state: 'not-applicable', file: 'hornbook.json', line: 'checks: none' });

  // hb doctor prints one line naming the declaration and no set-checks warning for it.
  const report = doctor(dir);
  assert.deepEqual(report.checks, { file: 'hornbook.json', line: 'checks: none' });
  assert.ok(!report.warnings.some((w) => w.startsWith('set checks in ')), report.warnings.join('; '));
  const lines = [];
  const say = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { printDoctor(report); } finally { console.log = say; }
  const named = lines.filter((l) => l.startsWith('checks none declared in '));
  assert.equal(named.length, 1, lines.join('\n'));
  assert.match(named[0], /hornbook\.json/);
  assert.match(named[0], /checks: none/);
  assert.match(named[0], /no internal check runs/);
  assert.match(named[0], NEXT_STEP);

  // A project with real checks keeps its release shape: no declaration file and no checks key.
  const real = tmp('hb-none-real');
  writeIn(real, 'hornbook.json', manifest({ checks: { test: 'true' } }));
  const realBuilt = await buildRelease(real, { outDir: path.join(real, 'out') });
  assert.equal(readJson(path.join(realBuilt.dir, 'release.json')).checks, undefined);
  assert.ok(!fs.existsSync(path.join(realBuilt.dir, 'archon/hornbook/.shared/checks-declaration.json')));
  assert.equal(checksNotApplicable(real, realBuilt.id), null);
});

test('a declared release with no workflows component still records the declaration and refuses check evidence', async () => {
  // A policy-only project ships no gate, but hb doctor and every receipt refusal read the declaration from the active
  // release, so the build must write it outside the workflows block (DH-1052 N1).
  const noWorkflows = { ...manifest({ checks: 'none' }), components: { policy: manifest().components.policy } };
  const dir = applyProjectFixture(noWorkflows);
  const built = await buildRelease(dir, { outDir: path.join(dir, 'out') });
  assert.deepEqual(readJson(path.join(built.dir, 'archon/hornbook/.shared/checks.json')), {});
  assert.deepEqual(readJson(path.join(built.dir, 'archon/hornbook/.shared/checks-declaration.json')), { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  assert.equal(readJson(path.join(built.dir, 'release.json')).checks, 'none');
  await applyProject(dir, { installTools: async () => ({}), doctor: () => ({ manual: [] }) });
  assert.deepEqual(checksNotApplicable(dir, built.id), { state: 'not-applicable', file: 'hornbook.json', line: 'checks: none' });
  assert.deepEqual(doctor(dir).checks, { file: 'hornbook.json', line: 'checks: none' });

  // The declaration every refusal reads comes from that build, so the fast lane is not offered (AC #4).
  const p = setup(1);
  fs.cpSync(built.dir, statePath(p.project, 'releases', built.id), { recursive: true });
  writeJson(statePath(p.project, 'active.json'), { release: built.id });
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  const refusal = task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true });
  assert.match(refusal, /checks: none/);
  assert.match(refusal, /hornbook\.json/);
});

// A gate repo that is its own project: the release copy declares checks none, while the worktree copies would run a
// check and a setup if the gate read them.
function gateRepo({ declaration = true } = {}) {
  const dir = tmp('hb-none-gate');
  const repo = path.join(dir, 'repo');
  const out = path.join(dir, 'out');
  const markers = path.join(dir, 'markers');
  fs.mkdirSync(repo);
  fs.mkdirSync(out);
  fs.mkdirSync(markers);
  const gitHere = (...a) => git(repo, ...a);
  git(repo, 'init', '-q', '-b', 'main');
  fs.appendFileSync(path.join(repo, '.git/info/exclude'), '\n.archon/\n.harness/\n');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const marker = (name) => `node -e "require('fs').appendFileSync(${JSON.stringify(path.join(markers, name))},'x')"`;
  writeIn(repo, `${SHARED}/identity.json`, { release: 'r1' });
  // A declared release ignores the worktree copies: a check and a setup here would run if the gate read them.
  writeIn(repo, `${SHARED}/checks.json`, declaration ? { test: marker('check') } : {});
  writeIn(repo, `${SHARED}/check-setup.json`, ['node', '-e', `require('fs').appendFileSync(${JSON.stringify(path.join(markers, 'setup'))},'x')`]);
  writeIn(repo, '.harness/releases/r1/release.json', { id: 'r1', ...(declaration && { checks: 'none' }) });
  if (declaration) writeIn(repo, '.harness/releases/r1/archon/hornbook/.shared/checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  const gate = (args, env = {}) => spawnSync(process.execPath, [GATE, ...args], { cwd: repo, encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });
  const ran = () => fs.readdirSync(markers);
  const record = (file) => readJson(path.join(out, file));
  return { repo, out, markers, git: gitHere, gate, ran, record, writeIn: (rel, data) => writeIn(repo, rel, data), outFile: (rel) => path.join(out, rel) };
}

test('verify, final-gate, required-check and post-fix record not-applicable and run no check or setup', () => {
  const r = gateRepo();
  for (const [args, gate, file] of [[['checks', r.out, 'verify'], 'verify', 'checks-not-applicable.json'], [['checks', r.out, 'final-gate', '--reuse'], 'final-gate', 'checks-not-applicable.json'], [['checks', r.out], 'required-check', 'checks-not-applicable.json']]) {
    const res = r.gate(args);
    assert.equal(res.status, 0, res.stderr);
    assert.deepEqual(r.record(file), { gate, state: 'not-applicable', declaration: { file: 'hornbook.json', line: 'checks: none' } });
    assert.ok(!fs.existsSync(r.outFile('checks.json')), 'no check result is written');
  }
  // A fix's post-fix gate records itself in its round folder and passes without checks.
  const head = r.git('rev-parse', 'HEAD');
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  writeIn(r.outFile('fixes'), '01.json', { n: 1, reviewed: head, head, tree });
  const post = r.gate(['post-fix', r.out, '1', '1'], { WORKFLOW_ID: 'run', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run', path: 'fix-check-r1' }) });
  assert.equal(post.status, 0, post.stderr);
  assert.deepEqual(readJson(path.join(r.out, 'post-fix/1/checks-not-applicable.json')), { gate: 'post-fix', state: 'not-applicable', declaration: { file: 'hornbook.json', line: 'checks: none' } });
  assert.ok(!fs.existsSync(path.join(r.out, 'post-fix/1/checks.json')));
  assert.deepEqual(r.ran(), [], 'no check command and no check setup ran');
});

test('a forged not-applicable record is not a pass on a release with real checks', () => {
  const r = gateRepo({ declaration: false });
  r.writeIn(`${SHARED}/checks.json`, { test: 'false' });
  const head = r.git('rev-parse', 'HEAD');
  const tree = r.git('rev-parse', 'HEAD^{tree}');
  // A review that approved HEAD after a fix, and a run-written record that claims its post-fix checks did not apply.
  writeIn(r.out, 'reviews/02.json', { n: 2, head, tree, verdict: 'approve', findings: [] });
  writeIn(r.out, 'fixes/01.json', { n: 1, reviewed: head, head, tree });
  writeIn(r.out, 'post-fix/1/checks-not-applicable.json', { gate: 'post-fix', state: 'not-applicable', declaration: { file: 'hornbook.json', line: 'checks: none' } });
  const res = r.gate(['approved', r.out]);
  assert.equal(res.status, 1, res.stdout);
  assert.match(res.stderr, /not-applicable evidence on a release that does not declare checks: none/);
});

test('a release with no declaration keeps the set-checks refusal and a lone declaration is not a declaration', () => {
  const r = gateRepo({ declaration: false });
  const res = r.gate(['checks', r.out, 'verify']);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /set checks in/);
  // A declaration file whose release does not say checks none is not a declaration.
  writeIn(r.repo, '.harness/releases/r1/archon/hornbook/.shared/checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  const forged = r.gate(['checks', r.out, 'verify']);
  assert.equal(forged.status, 1);
  assert.match(forged.stderr, /set checks in/);
});

// DH-3189: an update can take the run's release out of the main checkout while the run goes on.
test('without its release in the main checkout a gate reads the record of the claim baseline, or names the release', () => {
  const r = gateRepo();
  r.writeIn(`${SHARED}/checks.json`, {});
  r.git('add', '-f', '.harness/releases/r1');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'release r1');
  const claimBaseline = r.git('rev-parse', 'HEAD');
  fs.rmSync(path.join(r.repo, '.harness/releases/r1'), { recursive: true });
  const verify = () => r.gate(['checks', r.out, 'verify'], { WORKFLOW_ID: 'run' });
  const unpinned = verify();
  assert.equal(unpinned.status, 1, unpinned.stdout);
  assert.match(unpinned.stderr, /release r1/);
  assert.doesNotMatch(unpinned.stderr, /set checks in/);
  writeIn(r.out, 'provenance.json', { run: 'run', claimBaseline });
  r.writeIn('.harness/runs.jsonl', `${JSON.stringify({ run: 'run', workflow: 'hornbook-task', deliveryLaunch: { claimBaseline: r.git('rev-parse', 'HEAD~1') } })}\n`);
  assert.match(verify().stderr, /release r1/);
  r.writeIn('.harness/runs.jsonl', `${JSON.stringify({ run: 'run', workflow: 'hornbook-task', deliveryLaunch: { claimBaseline } })}\n`);
  const pinned = verify();
  assert.equal(pinned.status, 0, pinned.stderr);
  assert.deepEqual(r.record('checks-not-applicable.json').declaration, { file: 'hornbook.json', line: 'checks: none' });
  r.git('add', '-u');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'fix');
  writeIn(r.out, 'fixes/01.json', { n: 1, reviewed: claimBaseline, head: r.git('rev-parse', 'HEAD'), tree: r.git('rev-parse', 'HEAD^{tree}') });
  const post = r.gate(['post-fix', r.out, '1', '1'], { WORKFLOW_ID: 'run', ARCHON_NODE_EXECUTION: JSON.stringify({ runId: 'run', path: 'fix-check-r1' }) });
  assert.equal(post.status, 0, post.stderr);
  assert.equal(r.record('post-fix/1/checks-not-applicable.json').state, 'not-applicable');
});

test('the implement stop check records checks not-applicable and starts no suite', () => {
  const r = gateRepo();
  const remote = path.join(path.dirname(r.repo), 'remote.git');
  assert.equal(spawnSync('git', ['init', '-q', '--bare', remote], { windowsHide: true }).status, 0);
  r.git('remote', 'add', 'origin', remote);
  r.git('push', '-q', 'origin', 'HEAD:refs/heads/main');
  const start = r.git('rev-parse', 'HEAD');
  r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'work');
  writeIn(r.out, 'provenance.json', { baseline: start });
  writeIn(r.out, 'implement-status.json', { complete: true, remaining: [] });
  const res = r.gate(['implement-complete', r.out], { HB_INTEGRATION_BRANCH: 'main', WORKFLOW_ID: 'run' });
  assert.equal(res.status, 0, res.stderr + res.stdout);
  assert.equal(r.record('implement-diagnostic.json').checks, 'not-applicable');
  assert.deepEqual(readJson(path.join(r.out, 'checks-not-applicable.json')), { gate: 'implement', state: 'not-applicable', declaration: { file: 'hornbook.json', line: 'checks: none' } });
  assert.ok(!fs.existsSync(path.join(r.out, 'checks.json')));
  assert.deepEqual(r.ran(), []);
});

test('the run record takes the declaration from the release and the report counts those builds apart', () => {
  const reportRecord = (id, extra = {}) => ({ workflow: 'hornbook-task', startedAt: '2026-11-07T08:00:00Z', nodes: { 'review-r1': 'completed' }, ...extra });
  const records = new Map([
    ['none', reportRecord('none', { checksNotApplicable: { state: 'not-applicable', file: 'hornbook.json', line: 'checks: none' } })],
    ['real', reportRecord('real')],
    ['paused', reportRecord('paused')],
    ['blocked', reportRecord('blocked', { problems: ['gate provenance is failed'] })],
  ]);
  const lines = [['none', 'passed'], ['real', 'passed'], ['paused', 'paused'], ['blocked', 'blocked']]
    .map(([run, verdict]) => JSON.stringify({ run, workflow: 'hornbook-task', verdict, release: run === 'real' ? 'real-1.0.0' : 'graded-1.0.0' }));
  const out = calculateReport(lines.join('\n'), records, { days: '1', end: '2026-11-07' });
  const graded = out.releases.find((x) => x.release === 'graded-1.0.0');
  assert.equal(graded.builds, 3);
  assert.equal(graded.notApplicable, 1);
  assert.equal(graded.passed, 0);
  assert.equal(graded.paused, 1);
  assert.equal(graded.blocked, 1);
  assert.equal(graded.builds, graded.passed + graded.paused + graded.blocked + graded.notApplicable);
  assert.equal(out.releases.find((x) => x.release === 'real-1.0.0').passed, 1);
  assert.equal(out.releases.find((x) => x.release === 'real-1.0.0').notApplicable, 0);
  assert.deepEqual(out.releases.find((x) => x.release === 'real-1.0.0').selftest, { passed: 0, probeBlocks: 0, other: 0 });
  const text = formatReport(out);
  assert.match(text, /Release \| Builds \| Passed \| Passed first time \| Paused \| Blocked \| Interrupted \| Fast-lane stops \| Not applicable \|/);
  assert.match(text, /graded-1\.0\.0 \| 3 \| 0 \| 0 \| 1 \| 1 \| 0 \| 0 \| 1 \|/);
});

test('a task cannot record or claim check evidence, and the fast lane is not offered, on a declared release', () => {
  const p = setup(1);
  writeJson(path.join(p.project, '.harness/active.json'), { release: 'graded-1.0.0' });
  writeIn(p.project, '.harness/releases/graded-1.0.0/release.json', { id: 'graded-1.0.0', checks: 'none' });
  writeIn(p.project, '.harness/releases/graded-1.0.0/archon/hornbook/.shared/checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  task(p.project, ['set', 'fastLane', '{"enabled":true}'], { as: 'human:robert' });
  const files = tmp('hb-none-task');
  const checks = writeJsonFile(files, 'checks.json', { commit: 'a'.repeat(40), checks: [{ name: 'unit', command: 'true', exitCode: 0 }] });
  const batch = writeJsonFile(files, 'batch.json', { receipts: [{ type: 'verify', task: 'DH-1' }] });
  const ledgerTip = () => { git(p.project, 'fetch', '-q', 'origin'); return git(p.project, 'rev-parse', 'origin/hb/backlog'); };
  const before = ledgerTip();
  const refused = (text) => {
    assert.match(text, /checks: none/);
    assert.match(text, /hornbook\.json/);
    return text;
  };
  assert.match(refused(task(p.project, ['fast-lane', 'DH-1', '--attest', 'observable'], { as: 'claude:coord', fail: true })), NEXT_STEP);
  refused(task(p.project, ['record', 'DH-1', 'verify', '--file', batch], { as: 'human:robert', fail: true }));
  refused(task(p.project, ['record-batch', '--file', batch], { as: 'human:robert', fail: true }));
  const direct = runSync(['direct', 'DH-1', '--range', `${'a'.repeat(40)}..${'b'.repeat(40)}`, '--implementer', 'claude:builder', '--checks', checks, '--channel', 'chat: "deliver it"', '--as', 'human:robert'],
    { project: p.project, cwd: p.project, env: { ...process.env, HB_ACTOR: '', HB_SESSION: '', HB_FETCH_WINDOW: '0' }, live: [] });
  assert.equal(direct.status, 1);
  refused(direct.stderr);
  assert.equal(ledgerTip(), before, 'a refused receipt writes nothing');
  // DH-3189: a copy whose release is nowhere cannot say that the project has checks, so no evidence is taken on it.
  writeJson(path.join(p.project, '.harness/active.json'), { release: 'gone-1.0.0' });
  for (const args of [['record', 'DH-1', 'verify', '--file', batch], ['record-batch', '--file', batch], ['direct', '--preflight', 'DH-1']]) {
    assert.match(task(p.project, args, { as: 'human:robert', fail: true }), /gone-1\.0\.0/, args[0]);
  }
  assert.equal(ledgerTip(), before, 'a refused receipt writes nothing');
  writeJson(path.join(p.project, '.harness/active.json'), { release: 'graded-1.0.0' });
  const declaration = path.join(p.project, '.harness/releases/graded-1.0.0/archon/hornbook/.shared/checks-declaration.json');
  fs.renameSync(declaration, declaration + '.aside');
  const reasons = [['record', 'DH-1', 'verify', '--file', batch], ['record-batch', '--file', batch], ['direct', '--preflight', 'DH-1']]
    .map((args) => task(p.project, args, { as: 'human:robert', fail: true }));
  for (const reason of reasons) assert.match(reason, /graded-1\.0\.0.*checks: none.*checks-declaration\.json.*update this checkout.*integration branch/);
  assert.equal(ledgerTip(), before);
  fs.renameSync(declaration + '.aside', declaration);
  // The full route is still selectable, and it selects no fast lane.
  assert.match(task(p.project, ['fast-lane', 'DH-1', '--full'], { as: 'claude:coord' }), /Full route selected/);
  makeReady(p.project, 'DH-1');
  assert.equal(task(p.project, ['status', 'DH-1', '--json']).fastLane, null);
});

// A project whose active release is a stand-in for the three workflows, with `checks: none` or without the declaration.
function launchProject(root, none) {
  const { project } = setup(1);
  const rel = path.join(project, '.harness/releases/test');
  fs.mkdirSync(rel, { recursive: true });
  const facts = writeWorkflows(rel, { 'hornbook-groom': ['x'], 'hornbook-task': ['x'], 'hornbook-integrate': ['x'] });
  if (none) writeIn(rel, 'archon/hornbook/.shared/checks-declaration.json', { checks: 'none', file: 'hornbook.json', line: 'checks: none' });
  const tools = { archon: { version: 'test', bin: { [`${process.platform}-${process.arch}`]: path.basename(process.execPath) } } };
  const lockFingerprint = writeLock(rel, tools), content = releaseContent(rel), builder = builderIdentity();
  writeJson(path.join(rel, 'release.json'), { id: 'test', skills: {}, content, lockFingerprint, ...facts, tools, archon: { provider: 'claude' }, ...(none && { checks: 'none' }) });
  writeJson(path.join(project, '.harness/active.json'), { release: 'test', content, lockFingerprint, builder });
  writeJson(path.join(project, '.harness/ledger.json'), { release: 'test', files: {}, preexisting: {}, reused: {} });
  installWorkflows(project, rel);
  importHost(ROOT, builder, { HB_HOME: path.join(root, 'home') });
  return project;
}

test('a paid run in a project without checks warns first', () => {
  const root = tmp('hb-none-launch');
  const state = path.join(root, 'state'), shim = path.join(root, 'shim.cjs');
  const bin = path.join(root, 'home/.dev-harness/tools/archon/test', path.basename(process.execPath));
  fs.mkdirSync(state);
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  placeStandIn(bin);
  fs.writeFileSync(shim, standInSource({ STATE: state, PIPE: path.join(root, 'ipc'), UUID: 'abcdef01-2345-4789-abcd-ef0123456789', HELLO_GRANDCHILD: '' }));
  writeJson(path.join(state, 'state.json'), { runs: [] });
  const saved = { HB_HOME: process.env.HB_HOME, NODE_OPTIONS: process.env.NODE_OPTIONS, error: console.error };
  const errs = [];
  const warned = (lines) => lines.filter((l) => l.includes('cannot land'));
  const launch = (project, workflow) => { errs.length = 0; prepareRun(project, workflow, 'x', { noWorktree: true }); return warned(errs); };
  const preflight = (project, workflow) => warned(preflightReport(project, workflow, { message: 'x', noWorktree: true }).lines);
  Object.assign(process.env, { HB_HOME: path.join(root, 'home'), NODE_OPTIONS: `--require="${shim.replaceAll('\\', '/')}"` });
  console.error = (...a) => errs.push(a.join(' '));
  try {
    const none = launchProject(root, true), checked = launchProject(root, false);
    for (const workflow of ['hornbook-groom', 'hornbook-task']) {
      for (const lines of [preflight(none, workflow), launch(none, workflow)]) {
        assert.equal(lines.length, 1, `${workflow}: ${JSON.stringify(lines)}`);
        assert.match(lines[0], NEXT_STEP);
      }
      assert.deepEqual([preflight(checked, workflow), launch(checked, workflow)], [[], []], workflow);
    }
    // A landing is no paid work: its own refusal says it.
    assert.deepEqual(preflight(none, 'hornbook-integrate'), []);
  } finally {
    console.error = saved.error;
    for (const k of ['HB_HOME', 'NODE_OPTIONS']) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  }
});

test('a lane without checks names the next step', () => {
  const { project } = laneFixture();
  assert.equal(lanePrep(project, ['DH-1', 'DH-2']).ok, true);
  writeIn(project, '.harness/releases/test/archon/hornbook/.shared/checks.json', {});
  const refusal = message(() => laneCheck(project));
  assert.match(refusal, NEXT_STEP);
  assert.match(refusal, /the finished build is kept/);
});

for (const trick of ['a path as release id', 'a replacement for the claim commit']) {
  test(`the project check still runs with ${trick}`, () => {
    const r = gateRepo();
    r.writeIn(`${SHARED}/checks.json`, { test: 'node -e "process.exit(1)"' });
    if (trick.startsWith('a path')) {
      r.writeIn(`${SHARED}/identity.json`, { release: '../releases/r1' });
    } else {
      const save = () => {
        r.git('add', '-f', '.harness/releases/r1');
        r.git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'release');
        return r.git('rev-parse', 'HEAD');
      };
      const replacement = save();
      r.writeIn('.harness/releases/r1/release.json', { id: 'r1' });
      const claimBaseline = save();
      fs.rmSync(path.join(r.repo, '.harness/releases/r1'), { recursive: true });
      r.git('replace', claimBaseline, replacement);
      writeIn(r.out, 'provenance.json', { run: 'run', claimBaseline });
      r.writeIn('.harness/runs.jsonl', `${JSON.stringify({ run: 'run', workflow: 'hornbook-task', deliveryLaunch: { claimBaseline } })}\n`);
    }
    const result = r.gate(['checks', r.out, 'verify'], { WORKFLOW_ID: 'run' });
    assert.equal(result.status, 1, result.stdout);
    assert.deepEqual(r.ran(), ['setup']);
    assert.equal(r.record('checks.json')[0].exitCode, 1);
    assert.ok(!fs.existsSync(r.outFile('checks-not-applicable.json')));
  });
}
