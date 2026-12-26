// hornbook-integrate end to end against a stand-in Archon, a real backlog and a local bare origin (fixture evidence only).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { preloadEnv } from './runtime-fakes.cjs';
import { git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';
import { finishIntegrate } from '../src/integrate.mjs';
import { CHECK_LIMIT_SECONDS, COORD, check, fixture, GATE_NODE, hb, integrate, journal, journalFiles, originMain, refusal, useArchon, verifies } from './integrate-helpers.mjs';

test('a repeat finish reuses its kept pass; once a retained log is gone it runs fresh checks and keeps the original verify evidence', async () => {
  const p = fixture();
  const st = useArchon(p);
  const counter = path.join(st.state, 'output-count');
  const preload = path.join(st.state, process.platform === 'win32' ? 'count check.cjs' : 'count \\check.cjs');
  fs.writeFileSync(preload, `if (process.argv[1]?.endsWith('check.cjs')) { const fs = require('node:fs'); const f = ${JSON.stringify(counter)}; const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) + 1 : 1; fs.writeFileSync(f, String(n)); process.stdout.write(Buffer.from([255, n])); if (process.env.FAKE_CHECK_FAIL) process.stderr.write('first diagnostic\\n'); }`);
  const options = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = preloadEnv(preload, process.env).NODE_OPTIONS;
  try {
    const first = await integrate(p);
    const original = verifies(p)[0];
    // The passed checks of the same candidate are reused while their retained log matches its hash (DH-697).
    process.env.FAKE_CHECK_FAIL = '1';
    assert.equal((await check(p, first.run)).recorded.status, 'ACCEPTANCE');
    assert.equal(fs.readFileSync(counter, 'utf8'), '1');
    const kept = path.join(p.project, journal(p, first.run).hostChecks[0].output);
    fs.renameSync(kept, `${kept}.aside`);
    assert.equal(await refusal(check(p, first.run)), 'check-failed');
    fs.renameSync(`${kept}.aside`, kept);
    delete process.env.FAKE_CHECK_FAIL;
    await check(p, first.run);
    const folder = path.join(p.project, '.harness/integration/host-checks', first.run);
    const records = fs.readdirSync(folder).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(fs.readFileSync(path.join(folder, f))));
    assert.equal(records.length, 3);
    for (const record of records) {
      const bytes = fs.readFileSync(path.join(p.project, record.output));
      assert.equal(record.candidate, journal(p, first.run).candidate);
      assert.equal(record.outputSha256, createHash('sha256').update(bytes).digest('hex'));
      assert.equal(bytes[0], 255);
    }
    assert.deepEqual(records.map((r) => fs.readFileSync(path.join(p.project, r.output))[1]).sort(), [1, 2, 3]);
    const successfulOutputs = records.filter((r) => r.exitCode === 0).map((r) => fs.readFileSync(path.join(p.project, r.output))).sort((a, b) => a[1] - b[1]);
    assert.deepEqual(successfulOutputs, [Buffer.from([255, 1]), Buffer.from([255, 3])]);
    const failed = records.filter((r) => r.exitCode !== 0);
    assert.equal(failed.length, 1);
    assert.deepEqual(fs.readFileSync(path.join(p.project, failed[0].output)), Buffer.concat([Buffer.from([255, 2]), Buffer.from('first diagnostic\n')]));
    const fresh = journal(p, first.run).hostChecks;
    assert.equal(fs.readFileSync(counter, 'utf8'), '3');
    assert.notEqual(original.checks[0].outputSha256, fresh[0].outputSha256);
    assert.deepEqual(fresh.map(({ name, command, exitCode }) => ({ name, command, exitCode })), original.checks.map(({ name, command, exitCode }) => ({ name, command, exitCode })));
    assert.deepEqual(verifies(p), [original]);
    console.log('Original and repeated host checks:', JSON.stringify({ original: original.checks, fresh }));
  } finally { process.env.NODE_OPTIONS = options; }
});

test('a plain run merges, checks on the host, updates main by compare-and-swap and records one verify receipt', async () => {
  const p = fixture();
  const st = useArchon(p);
  const before = originMain(p);
  const reviewed = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  const r = await integrate(p);
  assert.equal(r.verdict, 'passed', JSON.stringify(r.problems));
  assert.deepEqual(r.problems, []);
  const candidate = originMain(p);
  assert.equal(git(p.project, 'rev-parse', `${candidate}^1`), before);
  assert.equal(git(p.project, 'rev-parse', `${candidate}^2`), reviewed);
  assert.equal(git(p.project, 'log', '-1', '--format=%cn <%ce>|%s', candidate), `hb-integrate <hb-integrate@localhost>|Integrate DH-1 (${reviewed.slice(0, 12)})`);
  assert.equal(git(p.project, 'rev-parse', `refs/hb/integrate/${r.run}`), candidate);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  // The journal was written before Archon started, the run was cut from the per-launch base, and that base is gone.
  const [seen] = st.seen();
  assert.equal(seen.journalSeen, true);
  assert.equal(seen.base, 'main');
  assert.match(seen.from, /^hb\/integrate-base\/[\w-]+$/);
  assert.equal(git(p.project, 'branch', '--list', seen.from), '');
  assert.deepEqual(journalFiles(p), [`${r.run}.json`]);
  const j = journal(p, r.run);
  assert.equal(j.phase, 'done');
  assert.equal(j.target, before);
  assert.equal(j.reviewedHead, reviewed);
  assert.equal(j.actor, COORD);
  assert.deepEqual(j.intent, { at: j.intent.at, from: before, to: candidate, attempt: j.intent.attempt, ledger: j.intent.ledger, fence: j.intent.fence });
  assert.equal(git(p.project, 'rev-parse', `${j.intent.fence}^`), j.intent.ledger);
  assert.match(j.intent.attempt, /^[0-9a-f]{16}$/);
  assert.equal(j.pushProof.attempt, j.intent.attempt);
  assert.equal(j.pushProof.from, before);
  // git wrote the push's own output to the attempt's record, which is what a crash-safe reconcile reads.
  assert.match(fs.readFileSync(path.join(p.project, '.harness/integration/attempts', `${j.intent.attempt}.push`), 'utf8'), /^ \t\S+:refs\/heads\/main\t/m);
  const [v] = verifies(p);
  assert.equal(v.node, 'host');
  assert.equal(v.actor.id, COORD);
  assert.deepEqual([v.integration, v.integrated, v.reviewedHead, v.range], ['main', candidate, reviewed, { base: before, head: candidate }]);
  assert.deepEqual(v.checks.map((c) => [c.name, c.exitCode]), [['test', 0]]);
  assert.match(v.checks[0].command, /check.cjs"$/);
  // Each journal and receipt check names the release's configured execution contract (DH-678).
  const execution = { node: GATE_NODE, platform: process.platform, arch: process.arch, limitSeconds: CHECK_LIMIT_SECONDS };
  assert.deepEqual(v.checks.map((c) => c.execution), [execution]);
  assert.deepEqual(journal(p, r.run).hostChecks.map((c) => c.execution), [execution]);
  assert.ok(Number.isInteger(v.checks[0].durationMs) && v.checks[0].durationMs >= 0);
  assert.ok(v.checks[0].loadAverage === null || Number.isFinite(v.checks[0].loadAverage));
  assert.match(v.checks[0].outputSha256, /^[0-9a-f]{64}$/);
  assert.equal(st.checksRun(), 1);
  // hb run --check reuses the kept pass of the same candidate (DH-697) and does not record a second receipt.
  const again = await check(p, r.run);
  assert.equal(again.recorded.status, 'ACCEPTANCE');
  assert.equal(st.checksRun(), 1);
  assert.equal(verifies(p).length, 1);
  // Only the launch actor finishes it.
  assert.equal(await refusal(check(p, r.run, 'claude:other')), 'wrong-actor');
  assert.equal(journal(p, r.run).phase, 'done');
  // A finished run whose kept pass is gone is checked again: a failing check refuses, keeps the push evidence and records nothing.
  fs.rmSync(path.join(p.project, journal(p, r.run).hostChecks[0].output));
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(check(p, r.run)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  assert.deepEqual([journal(p, r.run).refusal.from, journal(p, r.run).pushProof.to], ['done', candidate]);
  assert.equal((await check(p, r.run)).recorded.status, 'ACCEPTANCE');
  assert.equal(journal(p, r.run).phase, 'done');
  // A changed pin refuses a finished run for good, too: another installed release becomes active.
  const releases = path.join(p.project, '.harness/releases');
  fs.cpSync(path.join(releases, 'test'), path.join(releases, 'test-2'), { recursive: true });
  const rel = JSON.parse(fs.readFileSync(path.join(releases, 'test-2/release.json'), 'utf8'));
  fs.writeFileSync(path.join(releases, 'test-2/release.json'), JSON.stringify({ ...rel, id: 'test-2' }));
  fs.writeFileSync(path.join(p.project, '.harness/active.json'), JSON.stringify({ release: 'test-2' }));
  assert.equal(await refusal(check(p, r.run)), 'release-changed');
  assert.deepEqual([journal(p, r.run).refusal.kind, journal(p, r.run).refusal.from], ['final', 'done']);
  assert.equal(verifies(p).length, 1);
});

test('a configured merge suffix reaches the pushed merge subject, with one verify receipt and ACCEPTANCE', async () => {
  const p = fixture({ suffix: '[skip ci]' });
  useArchon(p);
  const before = originMain(p);
  const reviewed = git(p.project, 'rev-parse', 'origin/hb/task/DH-1');
  const r = await integrate(p);
  assert.equal(r.verdict, 'passed', JSON.stringify(r.problems));
  const candidate = originMain(p);
  assert.equal(git(p.project, 'rev-parse', `${candidate}^1`), before);
  assert.equal(git(p.project, 'rev-parse', `${candidate}^2`), reviewed);
  assert.equal(git(p.project, 'log', '-1', '--format=%s', candidate), `Integrate DH-1 (${reviewed.slice(0, 12)}) [skip ci]`);
  const j = journal(p, r.run);
  assert.equal(j.mergeSuffix, '[skip ci]');
  assert.equal(j.message, `DH-1 target=${before} reviewed=${reviewed} launch=${j.launch} suffix=%5Bskip%20ci%5D actor=${COORD}`);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  // hb run --check finishes again from the kept pass and does not record a second receipt.
  const again = await check(p, r.run);
  assert.equal(again.recorded.status, 'ACCEPTANCE');
  assert.equal(verifies(p).length, 1);
});

test('a malformed merge suffix refuses the launch before Archon starts, with no journal and no base branch', () => {
  const p = fixture({ suffix: { marker: true } });
  const st = useArchon(p);
  const r = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /integrate refused \[bad-merge-suffix\]: .*not a string/);
  assert.deepEqual(journalFiles(p), []);
  assert.equal(git(p.project, 'branch', '--list', 'hb/integrate-base/*'), '');
  assert.equal(st.argv().some((args) => args[0] === 'run'), false);
});

test('a failing host check blocks the update; forged run checks are ignored; the retry passes once it is fixed', async () => {
  const p = fixture();
  const st = useArchon(p, 'forged-checks');
  const before = originMain(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  const [name] = journalFiles(p);
  const j = journal(p, name.replace('.json', ''));
  assert.equal(j.phase, 'refused');
  assert.deepEqual([j.refusal.code, j.refusal.kind, j.refusal.from], ['check-failed', 'retry', 'checked']);
  assert.equal(j.hostChecks[0].exitCode, 4);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
  delete process.env.FAKE_CHECK_FAIL;
  const r = await check(p, j.run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(st.checksRun(), 2);
});

test('checks changed in the release after launch refuse the update for good', async () => {
  const p = fixture();
  useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  const [name] = journalFiles(p);
  const run = name.replace('.json', '');
  fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/checks.json'), JSON.stringify({ test: 'node -e ""' }));
  assert.equal(await refusal(check(p, run)), 'checks-altered');
  assert.equal(journal(p, run).refusal.kind, 'final');
  assert.equal(await refusal(check(p, run)), 'checks-altered');
  assert.equal(verifies(p).length, 0);
});

test('empty and whitespace-only host checks refuse before updating', async () => {
  for (const command of ['', '   ']) {
    const p = fixture();
    useArchon(p);
    const before = originMain(p);
    process.env.FAKE_CHECK_FAIL = '1';
    assert.equal(await refusal(integrate(p)), 'check-failed');
    delete process.env.FAKE_CHECK_FAIL;
    const run = journalFiles(p)[0].replace('.json', '');
    const file = path.join(p.project, '.harness/integration', `${run}.json`);
    const j = journal(p, run);
    j.checks = { test: command };
    fs.writeFileSync(file, JSON.stringify(j));
    fs.writeFileSync(path.join(p.project, '.harness/releases/test/archon/hornbook/.shared/checks.json'), JSON.stringify(j.checks));
    assert.equal(await refusal(check(p, run)), 'no-checks');
    assert.equal(journal(p, run).refusal.code, 'no-checks');
    assert.equal(originMain(p), before);
    assert.equal(verifies(p).length, 0);
  }
});

test('a run whose journal is gone is refused as no-journal; a candidate moved off its pinned ref is candidate-changed', async () => {
  const p = fixture();
  useArchon(p);
  const r = await integrate(p);
  const file = path.join(p.project, '.harness/integration', `${r.run}.json`);
  const saved = fs.readFileSync(file, 'utf8');
  fs.rmSync(file);
  assert.equal(await refusal(check(p, r.run)), 'no-journal');
  fs.writeFileSync(file, saved);
  git(p.project, 'update-ref', `refs/hb/integrate/${r.run}`, journal(p, r.run).reviewedHead);
  assert.equal(await refusal(check(p, r.run)), 'candidate-changed');
  assert.equal(journal(p, r.run).refusal.kind, 'final');
  assert.equal(verifies(p).length, 1);
});

test('a run still going is refused as run-active, retryably and without a verdict; the finish once it has ended records once', async () => {
  const p = fixture();
  const st = useArchon(p);
  process.env.FAKE_CHECK_FAIL = '1';
  assert.equal(await refusal(integrate(p)), 'check-failed');
  delete process.env.FAKE_CHECK_FAIL;
  const run = journalFiles(p)[0].replace('.json', '');
  // Archon still reports the run as running. finishIntegrate is called directly, so the test does not wait out settle().
  const dbFile = path.join(st.state, 'db.json');
  const setStatus = (status) => { const db = JSON.parse(fs.readFileSync(dbFile, 'utf8')); db.details[run].status = status; fs.writeFileSync(`${dbFile}.${process.pid}.tmp`, JSON.stringify(db)); fs.renameSync(`${dbFile}.${process.pid}.tmp`, dbFile); };
  setStatus('running');
  const finishNow = () => Promise.resolve().then(() => finishIntegrate(p.project, run, COORD));
  assert.equal(await refusal(finishNow()), 'run-active');
  assert.deepEqual([journal(p, run).refusal.kind, journal(p, run).refusal.from], ['retry', 'checked']);
  assert.equal(st.checksRun(), 1);
  assert.equal(verifies(p).length, 0);
  setStatus('completed');
  const r = await check(p, run);
  assert.equal(r.recorded.status, 'ACCEPTANCE');
  assert.equal(verifies(p).length, 1);
});

test('an attested small documentation change integrates and waits for owner acceptance', async () => {
  const p = fixture({ fastLane: true });
  useArchon(p);
  const project = p.project;
  git(project, 'checkout', '-q', 'work-DH-1');
  fs.writeFileSync(path.join(project, 'src/dh-1/DH-1.txt'), 'User guide: open the app to begin.\n');
  git(project, 'add', 'src/dh-1/DH-1.txt');
  git(project, 'commit', '-qm', 'write user guidance');
  git(project, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/task/DH-1');
  const head = git(project, 'rev-parse', 'HEAD');
  const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
  task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'review.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
  git(project, 'checkout', '-q', 'main');
  assert.equal(await refusal(integrate(p)), 'fast-lane-ineligible');
  const diff = task(project, ['fast-lane-diff', 'DH-1', '--json']);
  task(project, ['fast-lane-diff', 'DH-1', '--attest', 'eligible', '--digest', diff.digest], { as: COORD });
  const result = await integrate(p);
  assert.equal(result.verdict, 'passed', JSON.stringify(result.problems));
  assert.equal(result.recorded.status, 'ACCEPTANCE');
  task(project, ['accept', 'DH-1', '--channel', 'accepted'], { as: 'human:robert' });
  assert.equal(task(project, ['status', 'DH-1', '--json']).stage, 'DONE');
});

test('host runs pinned setup before checks and refuses a changed setup', async () => {
  const setup = ['node', '-e', "require('fs').writeFileSync('setup-marker','ok')"];
  const p = fixture({ checkSetup: setup, hostCheck: 'node -e "if(!require(\'fs\').existsSync(\'setup-marker\'))process.exit(9)"' }); useArchon(p);
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const r = await integrate(p);
  const j = journal(p, r.run);
  assert.deepEqual(j.hostSetup.command, setup); assert.equal(j.hostSetup.exitCode, 0); assert.match(j.hostSetup.outputSha256, /^[a-f0-9]{64}$/);
  fs.writeFileSync(path.join(shared, 'check-setup.json'), JSON.stringify(['node', '-e', '0']));
  assert.equal(await refusal(check(p, r.run)), 'checks-altered');
});

test('malformed and failing host setup refuse safely', async () => {
  {
    const p = fixture({ checkSetup: {} }); const st = useArchon(p);
    const r = hb(p, ['run', 'hornbook-integrate', '--task', 'DH-1', '--as', COORD]);
    assert.match(r.stderr, /integrate refused \[no-checks\]/); assert.equal(st.argv().some((x) => x[0] === 'run'), false);
  }
  {
    const p = fixture({ checkSetup: ['node', '-e', 'process.exit(7)'] }); useArchon(p); const before = originMain(p);
    assert.equal(await refusal(integrate(p)), 'check-failed');
    const j = journal(p, journalFiles(p)[0].replace('.json', ''));
    assert.equal(j.hostSetup.exitCode, 7); assert.match(j.refusal.message, /setup .* exited 7/); assert.equal(originMain(p), before); assert.equal(verifies(p).length, 0);
  }
});

test('host setup exceeding the release check limit refuses before checks or update', async () => {
  const setup = ['node', '-e', 'const end=Date.now()+2000;while(Date.now()<end){}'];
  const p = fixture({ checkSetup: setup, checkLimit: 0.1 });
  const st = useArchon(p); const before = originMain(p);
  assert.equal(await refusal(integrate(p)), 'check-failed');
  const j = journal(p, journalFiles(p)[0].replace('.json', ''));
  assert.deepEqual(j.hostSetup.command, setup);
  assert.equal(j.hostSetup.timedOut, true);
  assert.match(j.refusal.message, /timed out after 0\.1 s/);
  assert.equal(st.checksRun(), 0);
  assert.equal(originMain(p), before);
  assert.equal(verifies(p).length, 0);
});


test('timed out host setup ends its descendant before refusing', async () => {
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-setup-tree-'));
  const ready = path.join(dir, 'ready');
  const code = `const {spawn}=require('child_process'); const c=spawn(process.execPath,['-e', ${JSON.stringify("require('fs').writeFileSync(process.argv[1], String(process.pid));setInterval(()=>{},1000)")},${JSON.stringify(ready)}],{stdio:'ignore',windowsHide:true}); setInterval(()=>{},1000);`;
  const p = fixture({ checkSetup: ['node', '-e', code], checkLimit: 1 });
  useArchon(p); const before = originMain(p);
  process.env.HB_TEST_SETUP_READY_FILE = ready;
  let pid; let needsCleanup = true;
  try {
    assert.equal(await refusal(integrate(p)), 'check-failed');
    pid = Number(fs.readFileSync(ready, 'utf8'));
    const state = (() => {
      if (process.platform === 'linux') { try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(' ')[2]; } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
      try { process.kill(pid, 0); return 'running'; } catch (e) { if (e.code === 'ESRCH') return null; throw e; }
    })();
    needsCleanup = state !== null && state !== 'Z';
    assert.equal(needsCleanup, false, `setup descendant ${pid} is still running (${state})`);
    const j = journal(p, journalFiles(p)[0].replace('.json', ''));
    assert.equal(j.hostSetup.timedOut, true); assert.equal(originMain(p), before); assert.equal(verifies(p).length, 0);
  } finally {
    delete process.env.HB_TEST_SETUP_READY_FILE;
    if (!pid && fs.existsSync(ready)) pid = Number(fs.readFileSync(ready, 'utf8'));
    if (pid && needsCleanup) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    removeFolder(dir);
  }
});
