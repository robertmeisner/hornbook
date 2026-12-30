// Groom baseline checks (components/workflows/.shared/gate.mjs groom-baseline): the basic baseline cases, the check
// tiers, and the DH-869 groom setup cases. Fixtures and builders are in test/groom-baseline-fixture.mjs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as archon from '../src/run-verify.mjs';
import {
  gate, hash, write, json, tmp, repo, runs, git, gitTry, baseline, sharedRel, shared, command, count, prepare, groomEnv,
  run, record, recordFile, execution, journalFile, clearIntegration, integrationJournal, saveJournal, saveLedger, receiptOf,
  integrationDir, laneRecord, saveLedgers, laneReceipt, groom,
} from './groom-baseline-fixture.mjs';
import { preloadEnv } from './runtime-fakes.cjs';
const FAKES = path.join(import.meta.dirname, 'runtime-fakes.cjs');

test('runs configured checks at baseline, records red and permits only an explicitly evidenced repair', () => {
  const marker = path.join(tmp, 'other-fails');
  const otherCheck = [process.execPath, '-e', `if (require('fs').existsSync(${JSON.stringify(marker)})) process.exit(2)`];
  const checks = { bad: 'node -e "process.exit(1)"', ok: command, other: otherCheck };
  const red = run(checks);
  assert.equal(red.proc.status, 0); assert.deepEqual(red.result.red, ['bad']); assert.match(red.proc.stderr, new RegExp(`bad at ${baseline}.*${red.result.checks[0].log}`));
  assert.equal(red.result.checks[0].exitCode, 1);
  assert.match(spawnSync(process.execPath, [gate, 'groom-baseline-report', red.art], { encoding: 'utf8', windowsHide: true }).stdout, /FAIL bad/);
  const evidence = archon.groomBaselineEvidence([{ nodeId: 'baseline-check', state: 'completed', outputPreview: red.proc.stdout.trim() }], red.art);
  assert.equal(evidence.failures[0].name, 'bad');
  record(red, 'failed');
  const note = `baseline-repair ${JSON.stringify({ task: 'T-1', check: 'bad', run: red.id, sha256: hash(red.file) })}`;
  const repair = run(checks, { notes: [note] });
  assert.equal(repair.proc.status, 0, repair.proc.stderr); assert.equal(repair.result.checks[0].exitCode, 1);
  assert.match(repair.proc.stderr, /FAIL bad/);
  fs.writeFileSync(marker, 'fail');
  const other = run(checks, { notes: [note] });
  assert.notEqual(other.proc.status, 0); assert.match(other.proc.stderr, /other at/);
  fs.unlinkSync(marker);
  const invalid = run({ bad: 'node -e "process.exit(1)"' }, { notes: [note.replace('T-1', 'T-2')] });
  assert.notEqual(invalid.proc.status, 0);
});

test('missing baseline blocks and no checks is explicit', () => {
  const missing = run({}, { ref: 'does-not-exist' }); assert.notEqual(missing.proc.status, 0); assert.match(missing.proc.stderr, /unavailable/);
  const unavailable = run({ missing: ['definitely-no-such-hb-command'] }); assert.notEqual(unavailable.proc.status, 0); assert.equal(unavailable.result.checks[0].exitCode, null);
  const empty = run({}); assert.equal(empty.proc.status, 0, empty.proc.stderr); assert.match(empty.proc.stderr, /no configured checks/);
});

test('groom resolves a commit-message search as written', () => {
  const ref = ':/^baseline';
  assert.equal(git('rev-parse', '--verify', ref), baseline);
  const result = run({}, { ref });
  assert.equal(result.proc.status, 0, result.proc.stderr);
  assert.equal(result.result.contract.baseline, baseline);
});

test('groom resolves a commit abbreviation shared with a blob', () => {
  const cwd = path.join(tmp, 'ambiguous-baseline');
  git('init', '-q', '--object-format=sha1', '-b', 'main', cwd);
  const object = (type, input) => execFileSync('git', ['hash-object', '-w', '-t', type, '--stdin'], { cwd, input, encoding: 'utf8', windowsHide: true }).trim();
  // Fixed object bytes produce the same four-digit prefix under SHA-1.
  const identity = 'Test <test@example.test> 1700000000 +0000';
  const commit = object('commit', `tree ${object('tree', '')}\nauthor ${identity}\ncommitter ${identity}\n\nAbbreviated baseline\n`);
  const ref = commit.slice(0, 4);
  const blob = object('blob', 'Collision 108696');
  assert.equal(blob.slice(0, 4), ref);
  assert.notEqual(gitTry('-C', cwd, 'rev-parse', '--verify', ref).status, 0);
  const options = { cwd, sharedDir: path.join(cwd, sharedRel) };
  const result = run({}, { ...options, ref });
  assert.equal(result.proc.status, 0, result.proc.stderr);
  assert.equal(result.result.contract.baseline, commit);

  const nonCommit = run({}, { ...options, ref: blob });
  assert.equal(nonCommit.proc.status, 1, nonCommit.proc.stderr);
  assert.match(nonCommit.proc.stderr, new RegExp(`groom baseline ${blob} is unavailable`));
});

test('with check tiers a fresh groom runs the setup and the quick tier only and names the tier', () => {
  const tiers = {
    full: { check: [...command, 'tier-full'] }, quick: { check: [...command, 'tier-quick'] },
    singleTest: [...command, '{test}'], baselineSetup: [process.execPath, '-e', ''],
  };
  clearIntegration();
  try {
    const before = count();
    const first = run(tiers.full, { tiers });
    assert.equal(first.proc.status, 0, first.proc.stderr);
    assert.equal(first.result.reusedFrom, undefined);
    assert.equal(count(), before + 1);
    assert.deepEqual(first.result.checks.map((x) => x.name), ['check']);
    assert.equal(first.result.contract.tier, 'quick');
    assert.deepEqual(first.result.contract.checks, tiers.quick);
    assert.ok(first.result.setup);
    assert.match(spawnSync(process.execPath, [gate, 'groom-baseline-report', first.art], { encoding: 'utf8', windowsHide: true }).stdout, /quick tier/);
    record(first);
    const middle = count();
    const second = run(tiers.full, { tiers });
    assert.equal(second.result.reusedFrom, first.id);
    assert.equal(second.result.reusedSource, 'groom');
    assert.equal(second.result.setup.sha256, first.result.setup.sha256);
    assert.equal(hash(path.join(second.art, 'groom-baseline/setup.log')), second.result.setup.sha256);
    assert.equal(count(), middle);
  } finally {
    fs.rmSync(path.join(shared, 'check-tiers.json'), { force: true });
    clearIntegration({ step: false });
  }
});

test('with check tiers an integration or lane pass of tiers.full is reused as the full tier, and other checks are not', () => {
  const tiers = {
    full: { check: [...command, 'host-full'] }, quick: { check: [...command, 'host-quick'] },
    singleTest: [...command, '{test}'], baselineSetup: [process.execPath, '-e', ''],
  };
  try {
    for (const make of [(checks) => { const j = integrationJournal({ checks }); saveLedger(receiptOf(j)); return [j.run, 'integration']; },
      (checks) => { const f = laneRecord({ checks }); saveLedgers([laneReceipt(f)]); return [f.lane.id, 'lane']; }]) {
      clearIntegration();
      const [id, source] = make(tiers.full);
      const before = count();
      const r = run(tiers.quick, { tiers });
      assert.equal(r.proc.status, 0, r.proc.stderr);
      assert.equal(r.result.reusedFrom, id); assert.equal(r.result.reusedSource, source);
      assert.equal(r.result.setup, null);
      assert.equal(r.result.contract.tier, 'full');
      assert.deepEqual(r.result.contract.checks, tiers.full);
      assert.equal(count(), before);
      assert.match(spawnSync(process.execPath, [gate, 'groom-baseline-report', r.art], { encoding: 'utf8', windowsHide: true }).stdout, /full tier/);
      assert.ok(record(r));
      // A full-tier manifest is not chained: the next groom finds the host source itself.
      const next = run(tiers.quick, { tiers });
      assert.equal(next.result.reusedSource, source);
      // The host pass of the quick tier is not a full-tier pass, and the groom then runs its quick tier.
      clearIntegration();
      make(tiers.quick);
      const other = run(tiers.quick, { tiers });
      assert.equal(other.result.reusedSource, undefined);
      assert.equal(count(), before + 1);
    }
  } finally {
    fs.rmSync(path.join(shared, 'check-tiers.json'), { force: true });
    clearIntegration({ step: false });
  }
});

test('DH-869 groom setup precedes baseline setup and checks, with groom and sibling proof reuse', async () => {
  const order = path.join(tmp, 'setup-order');
  const argv = letter => [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(order)},${JSON.stringify(letter)});console.log(${JSON.stringify(letter)})`];
  const checkSetup = argv('s'), config = { check: argv('c') };
  const tiers = { quick: config, full: config, singleTest: ['node', '{test}'], baselineSetup: argv('b') };
  const options = { release: 'setup-order', tiers, checkSetup };
  const first = run(config, options);
  assert.equal(first.proc.status, 0, first.proc.stderr);
  assert.equal(fs.readFileSync(order, 'utf8'), 'sbc');
  assert.deepEqual(first.result.contract.checkSetup, checkSetup);
  assert.deepEqual(first.result.checkSetup.command, checkSetup);
  assert.equal(first.result.checkSetup.exitCode, 0);
  assert.equal(first.result.checkSetup.timedOut, false);
  assert.ok(Number.isInteger(first.result.checkSetup.durationMs));
  assert.equal(hash(path.join(first.art, 'groom-baseline/check-setup.log')), first.result.checkSetup.sha256);
  record(first);
  const second = run(config, options);
  assert.equal(second.result.reusedSource, 'groom');
  assert.equal(fs.readFileSync(order, 'utf8'), 'sbc');
  assert.equal(hash(path.join(second.art, 'groom-baseline/check-setup.log')), first.result.checkSetup.sha256);
  assert.ok(record(second));
  const a = await groom(config, { ...options, release: 'setup-sibling' });
  const b = await groom(config, { ...options, release: 'setup-sibling' });
  assert.equal(b.result.reusedSource, 'sibling');
  assert.equal(hash(path.join(b.art, 'groom-baseline/check-setup.log')), a.result.checkSetup.sha256);
  assert.equal(fs.readFileSync(order, 'utf8'), 'sbcsbc');
});

test('DH-869 groom setup failure and timeout stop baseline setup and checks', () => {
  const marker = path.join(tmp, 'setup-must-not-check');
  const later = [process.execPath, '-e', `require('fs').appendFileSync(${JSON.stringify(marker)},'x')`];
  for (const [tag, code, timedOut] of [['failed', 'console.error("setup failed");process.exit(7)', false], ['timeout', 'setInterval(()=>{},1000)', true]]) {
    const config = { check: later };
    const r = run(config, { release: 'setup-' + tag, seconds: timedOut ? 0.2 : 120, checkSetup: [process.execPath, '-e', code], tiers: { quick: config, full: config, singleTest: ['node', '{test}'], baselineSetup: later } });
    assert.equal(r.proc.status, 1, r.proc.stderr);
    assert.equal(fs.existsSync(marker), false);
    assert.deepEqual(r.result.checks, []);
    assert.equal(r.result.setup, null);
    assert.equal(r.result.checkSetup.timedOut, timedOut);
    assert.ok(fs.existsSync(path.join(r.art, 'groom-baseline/check-setup.log')));
  }
});

test('DH-869 groom reuse requires matching setup and intact successful output', () => {
  const config = { check: [...command, 'setup-integrity'] };
  const options = { release: 'setup-integrity', checkSetup: [process.execPath, '-e', 'console.log("prepared")'] };
  const original = run(config, options); record(original);
  const originalResult = JSON.stringify(original.result), setupFile = path.join(original.art, 'groom-baseline/check-setup.log');
  const setupBytes = fs.readFileSync(setupFile);
  for (const [tag, mutate] of [
    ['command', r => r.checkSetup.command.push('changed')],
    ['failed', r => r.checkSetup.exitCode = 7],
    ['timeout', r => r.checkSetup.timedOut = true],
    ['missing', () => fs.rmSync(setupFile)],
    ['altered', () => fs.appendFileSync(setupFile, 'changed')],
  ]) {
    original.result = JSON.parse(originalResult); fs.writeFileSync(setupFile, setupBytes);
    mutate(original.result); write(original.file, original.result);
    const digest = hash(original.file), rr = json(recordFile(original));
    rr.baselineEvidence = digest; rr.outputs['baseline-check'] = 'baseline evidence ' + digest; write(recordFile(original), rr);
    const before = count(), next = run(config, options);
    assert.equal(next.proc.status, 0, next.proc.stderr);
    assert.equal(next.result.reusedSource, undefined, tag);
    assert.equal(count(), before + 1, tag);
  }
  original.result = JSON.parse(originalResult); write(original.file, original.result); fs.writeFileSync(setupFile, setupBytes); record(original);
  assert.equal(run(config, { ...options, checkSetup: [process.execPath, '-e', 'console.log("two")'] }).result.reusedSource, undefined);
});

test('DH-869 integration and lane setup copies survive a groom reuse chain', () => {
  clearIntegration();
  try {
    const checkSetup = [process.execPath, '-e', 'console.log("host setup")'];
    for (const source of ['integration', 'lane']) {
      clearIntegration();
      const config = { check: [...command, 'setup-host-' + source] };
      const j = integrationJournal({ checks: config });
      const output = `.harness/integration/host-checks/${j.run}/${'f'.repeat(32)}.log`;
      fs.writeFileSync(path.join(repo, output), 'host setup\n');
      // Successful command, but startup/I/O makes the diagnostic outer duration exceed the 30-second contract.
      const setup = { command: checkSetup, candidate: baseline, execution: execution(), exitCode: 0, timedOut: false, durationMs: 31_000, output, outputSha256: hash(path.join(repo, output)), cleanupConfirmed: true };
      j.checkSetup = checkSetup; j.hostSetup = setup; j.hostChecks = j.hostChecks.map(c => ({ ...c, setup }));
      if (source === 'integration') { saveJournal(j); saveLedger(receiptOf(j)); }
      else {
        fs.rmSync(journalFile(j.run));
        write(path.join(integrationDir, 'lane', j.run, 'lane.json'), { v: 1, id: j.run, steps: [{ task: j.task }], result: { head: baseline, release: j.release, checks: config, records: j.hostChecks, setup }, outcome: 'landed' });
        saveLedger(receiptOf(j));
      }
      fs.appendFileSync(path.join(repo, output), 'changed');
      const fresh = run(config, { checkSetup });
      assert.equal(fresh.result.reusedSource, undefined, 'altered host setup output is not proof');
      fs.writeFileSync(path.join(repo, output), 'host setup\n');
      const before = count(), r = run(config, { checkSetup });
      assert.equal(r.result.reusedSource, source);
      assert.equal(count(), before);
      assert.equal(hash(path.join(r.art, 'groom-baseline/check-setup.log')), setup.outputSha256);
      record(r); clearIntegration();
      const chained = run(config, { checkSetup });
      assert.equal(chained.result.reusedSource, 'groom');
      assert.equal(hash(path.join(chained.art, 'groom-baseline/check-setup.log')), setup.outputSha256);
      assert.equal(count(), before);
    }
  } finally { clearIntegration({ step: false }); }
});


test('DH-870 controlled groom and all adoption records keep literal bytes', async () => {
  const preload = path.join(tmp, 'record-inputs.cjs');
  fs.writeFileSync(preload, 'if(process.argv[1]===' + JSON.stringify(gate) + '&&process.argv[2]!=="check-supervisor"){Object.defineProperty(globalThis,"performance",{value:{now:()=>0}});require("node:os").loadavg=()=>[7,0,0];require(' + JSON.stringify(FAKES) + ').syncBuiltins();}');
  const env = preloadEnv(preload, process.env);
  const argv = text => [process.execPath, '-e', 'process.stdout.write(' + JSON.stringify(text) + ')'];
  const checkSetup = argv('setup\n'), config = { bytes: argv('check\n') };
  const tiers = { quick: config, full: config, singleTest: ['node', '{test}'], baselineSetup: argv('baseline\n') };
  const options = { release: 'literal-groom', seconds: 30, tiers, checkSetup };
  const digest = text => createHash('sha256').update(text).digest('hex');
  const contract = { project: fs.realpathSync(runs), checks: config, tiers, execution: execution(), release: options.release, baseline, tier: 'quick', checkSetup };
  const entry = { name: 'bytes', exitCode: 0, timedOut: false, log: digest('bytes').slice(0, 16) + '.log', sha256: digest('check\n'), durationMs: 0, loadAverage: 7 };
  const setupProof = { command: checkSetup, exitCode: 0, timedOut: false, durationMs: 0, log: 'check-setup.log', sha256: digest('setup\n') };
  const fresh = { contract, checks: [entry], setup: { exitCode: 0, timedOut: false, sha256: digest('baseline\n') }, checkSetup: setupProof, repair: null, red: [] };
  const runControlled = opts => {
    const r = prepare(config, opts);
    const proc = spawnSync(process.execPath, [gate, 'groom-baseline', r.art], { cwd: repo, encoding: 'utf8', env: groomEnv(r.id, env), windowsHide: true });
    assert.equal(proc.status, 0, proc.stderr);
    return { ...r, proc, result: json(r.file) };
  };
  const assertBytes = (r, expected) => {
    assert.equal(fs.readFileSync(r.file, 'utf8'), JSON.stringify(expected, null, 2) + '\n');
    assert.equal(fs.readFileSync(path.join(r.art, 'groom-baseline', entry.log), 'utf8'), 'check\n');
    assert.equal(fs.readFileSync(path.join(r.art, 'groom-baseline/check-setup.log'), 'utf8'), 'setup\n');
  };
  const first = runControlled(options); assertBytes(first, fresh); record(first);
  const next = runControlled(options);
  assertBytes(next, { ...fresh, checks: [{ ...entry, origin: { source: 'groom', run: first.id } }], reusedFrom: first.id, reusedSource: 'groom' });
  const siblingOptions = { ...options, release: 'literal-sibling', env };
  const one = await groom(config, siblingOptions), two = await groom(config, siblingOptions);
  assert.equal(one.proc.status, 0, one.proc.stderr); assert.equal(two.proc.status, 0, two.proc.stderr);
  const sibling = { contract: { ...contract, release: siblingOptions.release }, checks: [{ ...entry, origin: { source: 'sibling', run: one.id } }], setup: fresh.setup, checkSetup: setupProof, reusedFrom: one.id, reusedSource: 'sibling', repair: null, red: [] };
  assertBytes(two, sibling);
  clearIntegration();
  try {
    for (const source of ['integration', 'lane']) {
      clearIntegration();
      const hostConfig = { bytes: [...config.bytes, source] }, release = 'literal-host-' + source;
      const j = integrationJournal({ checks: hostConfig, release, execution: execution() });
      if (source === 'integration') saveLedger(receiptOf(j));
      else {
        fs.rmSync(journalFile(j.run));
        write(path.join(integrationDir, 'lane', j.run, 'lane.json'), { v: 1, id: j.run, steps: [{ task: j.task }], result: { head: baseline, release, checks: hostConfig, records: j.hostChecks }, outcome: 'landed' });
        saveLedger(receiptOf(j));
      }
      const r = prepare(hostConfig, { release, seconds: 30 });
      const proc = spawnSync(process.execPath, [gate, 'groom-baseline', r.art], { cwd: repo, encoding: 'utf8', env: groomEnv(r.id, env), windowsHide: true });
      assert.equal(proc.status, 0, proc.stderr);
      const expected = {
        contract: { project: fs.realpathSync(runs), checks: hostConfig, tiers: null, execution: execution(), release, baseline },
        checks: [{ name: 'bytes', exitCode: 0, timedOut: false, log: entry.log, sha256: j.hostChecks[0].outputSha256, durationMs: j.hostChecks[0].durationMs, origin: { source, run: j.run } }],
        setup: null, checkSetup: null, reusedFrom: j.run, reusedSource: source, repair: null, red: [],
      };
      assert.equal(fs.readFileSync(r.file, 'utf8'), JSON.stringify(expected, null, 2) + '\n');
      assert.deepEqual(fs.readFileSync(path.join(r.art, 'groom-baseline', entry.log)), fs.readFileSync(path.join(repo, j.hostChecks[0].output)));
    }
  } finally { clearIntegration({ step: false }); }
});
