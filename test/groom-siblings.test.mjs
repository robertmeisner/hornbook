// Groom baseline concurrency (components/workflows/.shared/gate.mjs groom-baseline): two grooms of one contract run the
// checks once, a dead lock is taken over by exactly one contender, and a stalled wait runs alone. Fixtures are in
// test/groom-baseline-fixture.mjs.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { endTree } from '../components/backlog/lib/process-tree.mjs';
import { processStart } from '../components/workflows/.shared/heavy-checks.mjs';
import { collectLeaks } from './process-leaks.mjs';
import * as archon from '../src/run-verify.mjs';
import {
  command, count, counter, clearIntegration, integrationJournal, saveJournal, receiptOf, saveLedger, groom, prepare, recordFile,
  resultOf, run, repo, shared, sharedFolder, lockOf, keyOf, json, tmp, write, hash, start, settled,
} from './groom-baseline-fixture.mjs';

test('an integration journal is not reused when candidate, release, commands, contract, duration, receipt or a log differs', () => {
  const one = { check: [...command, 'reject'] };
  const two = { first: [...command, 'reject-a'], second: [...command, 'reject-b'] };
  const fresh = (mutate, { receipt = (j) => receiptOf(j), checks = one } = {}) => {
    clearIntegration();
    const j = integrationJournal({ checks });
    const recorded = JSON.parse(JSON.stringify(receiptOf(j)));
    mutate?.(j);
    saveJournal(j);
    saveLedger(receipt(j, recorded));
    const before = count();
    const r = run(checks);
    assert.equal(r.proc.status, 0, r.proc.stderr);
    assert.equal(r.result.reusedFrom, undefined);
    assert.equal(count(), before + Object.keys(checks).length);
  };
  try {
    fresh((j) => { j.candidate = 'f'.repeat(40); });
    fresh((j) => { j.release = 'other'; });
    fresh((j) => { j.checks = { second: two.second, first: two.first }; j.hostChecks.reverse(); }, { checks: two });
    fresh((j) => { j.hostChecks[0].execution = { ...j.hostChecks[0].execution, node: 'v0.0.0' }; });
    fresh((j) => { j.hostChecks[0].durationMs = 30 * 1000 + 1; });
    fresh((j) => { j.hostChecks[0].exitCode = 4; });
    fresh((j) => { j.phase = 'checked'; });
    // The journal disagrees with the receipt recorded before the mutation.
    fresh((j) => { j.hostChecks[0].command = 'other'; }, { receipt: (j, recorded) => recorded });
    fresh(null, { receipt: (j) => receiptOf(j, { integrated: 'f'.repeat(40) }) });
    fresh(null, { receipt: (j) => receiptOf(j, { checks: j.hostChecks.map((c) => ({ ...c, command: 'other' })) }) });
    fresh((j) => { fs.rmSync(path.join(repo, j.hostChecks[0].output)); });
    fresh((j) => { fs.appendFileSync(path.join(repo, j.hostChecks[0].output), 'altered'); });
  } finally { clearIntegration({ step: false }); }
});

const until = async (condition, ...grooms) => {
  const deadline = performance.now() + 20000;
  while (!condition()) {
    if (performance.now() >= deadline) assert.fail(`timed out waiting for ${condition}: ${JSON.stringify(grooms.map((g) => g.output()))}`);
    if (grooms.length && grooms.every((g) => g.child.exitCode !== null || g.child.signalCode !== null)) {
      assert.fail(`the grooms exited before the condition held: ${JSON.stringify((grooms[0].peers ?? grooms).map((g) => g.output()))}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
// A check that counts its runs; its first run waits until the test opens it and, with failFirst, then fails.
function gated(tag, { failFirst = false, limitMs = 30000 } = {}) {
  const open = path.join(tmp, `open-${tag}`), seen = path.join(tmp, `seen-${tag}`);
  const code = `const fs=require("fs");const first=!fs.existsSync(${JSON.stringify(seen)});fs.appendFileSync(${JSON.stringify(seen)},"x");fs.appendFileSync(${JSON.stringify(counter)},"x");`
    + `if(first){const t=Date.now();while(!fs.existsSync(${JSON.stringify(open)})&&Date.now()-t<${limitMs})Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);${failFirst ? 'process.exit(1);' : ''}}`;
  return { config: { check: [process.execPath, '-e', code] }, seen, release: () => fs.writeFileSync(open, '') };
}
const logsMatch = (g) => g.result.checks.every((x) => hash(path.join(g.art, 'groom-baseline', x.log)) === x.sha256);
const waits = (g, run) => (g.stderr().match(new RegExp(`waiting for run ${run},`, 'g')) ?? []).length;

test('two grooms started together run the check once; the second names the run it waits for and takes its result', async () => {
  const c = gated('together');
  const before = count();
  const a = start(c.config);
  await until(() => fs.existsSync(c.seen));
  const b = start(c.config);
  await until(() => waits(b, a.id) >= 2);
  c.release();
  const [first, second] = [await settled(a), await settled(b)];
  assert.equal(first.proc.status, 0, first.proc.stderr); assert.equal(second.proc.status, 0, second.proc.stderr);
  assert.equal(count(), before + 1);
  assert.equal(first.result.reusedSource, undefined);
  assert.equal(second.result.reusedSource, 'sibling'); assert.equal(second.result.reusedFrom, a.id);
  assert.deepEqual(second.result.checks.map((x) => x.origin), [{ source: 'sibling', run: a.id }]);
  assert.ok(logsMatch(second)); assert.deepEqual(second.result.checks.map((x) => x.sha256), first.result.checks.map((x) => x.sha256));
  assert.ok(archon.groomBaselineEvidence([{ nodeId: 'baseline-check', state: 'completed', outputPreview: second.proc.stdout.trim() }], second.art));
  assert.equal(fs.existsSync(lockOf(c.config)), false);
});

test('a groom that starts after the result was published and the lock released, before any run record, takes it without waiting', async () => {
  const config = { check: [...command, 'late'] };
  const before = count();
  const first = await groom(config);
  assert.equal(first.proc.status, 0, first.proc.stderr);
  assert.equal(fs.existsSync(recordFile(first)), false);
  const second = await groom(config);
  assert.equal(second.proc.status, 0, second.proc.stderr);
  assert.equal(count(), before + 1);
  assert.equal(second.result.reusedSource, 'sibling'); assert.equal(second.result.reusedFrom, first.id);
  assert.doesNotMatch(second.proc.stderr, /waiting for run/);
  assert.ok(logsMatch(second));
});

test('a shared result of another contract, with a wrong log hash or past the retention window is ignored and then pruned', async () => {
  const tamper = {
    contract: (file) => write(file, { ...json(file), contract: { ...json(file).contract, release: 'other' } }),
    hash: (file) => fs.appendFileSync(path.join(path.dirname(file), json(file).checks[0].log), 'altered'),
    expired: (file) => write(file, { ...json(file), publishedAt: new Date(Date.now() - 11 * 60 * 1000).toISOString() }),
  };
  for (const [name, change] of Object.entries(tamper)) {
    const config = { check: [...command, `ignore-${name}`] };
    assert.equal((await groom(config)).proc.status, 0);
    const before = count();
    change(path.join(resultOf(config), 'result.json'));
    const next = await groom(config);
    assert.equal(next.proc.status, 0, next.proc.stderr);
    assert.equal(next.result.reusedSource, undefined, name);
    assert.equal(count(), before + 1, name);
  }
  // The next groom that takes a lock removes the expired result of any contract.
  const old = { check: [...command, 'prune-old'] }, other = { check: [...command, 'prune-other'] };
  await groom(old);
  tamper.expired(path.join(resultOf(old), 'result.json'));
  assert.ok(fs.existsSync(resultOf(old)));
  await groom(other);
  assert.equal(fs.existsSync(resultOf(old)), false);
  assert.ok(fs.existsSync(resultOf(other)));
});

test('a holder whose check fails shares its red result; the waiting groom takes it with the same warning and runs nothing', async () => {
  const c = gated('holder-fails', { failFirst: true });
  const before = count();
  const a = start(c.config);
  await until(() => fs.existsSync(c.seen));
  const b = start(c.config);
  await until(() => waits(b, a.id) >= 1);
  c.release();
  const [first, second] = [await settled(a), await settled(b)];
  assert.equal(first.proc.status, 0, first.proc.stderr); assert.match(first.proc.stderr, /baseline warning: check at /);
  assert.equal(second.proc.status, 0, second.proc.stderr); assert.match(second.proc.stderr, /baseline warning: check at /);
  assert.equal(second.result.reusedSource, 'sibling'); assert.equal(second.result.reusedFrom, a.id);
  assert.equal(count(), before + 1);
  assert.deepEqual(second.result.red, ['check']); assert.deepEqual(first.result.red, ['check']);
  assert.equal(second.result.checks[0].exitCode, 1);
  assert.ok(logsMatch(second)); assert.deepEqual(second.result.checks.map((x) => x.sha256), first.result.checks.map((x) => x.sha256));
  assert.equal(fs.existsSync(lockOf(c.config)), false);
});

async function finish(grooms) {
  for (const { child } of grooms) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
  }
  await Promise.all(grooms.map((g) => g.done));
}

const clockEnv = (file) => ({ HB_TEST_GROOM_MARGIN_MS: '0', HB_TEST_GROOM_CLOCK_FILE: file });

for (const how of ['stopped', 'timeout']) {
  test(`holder ${how}: the waiting groom runs one fresh check without sharing partial work`, async () => {
    const seconds = how === 'timeout' ? 3 : 30;
    const c = gated(`holder-${how}`, { limitMs: 60000 });
    const before = count();
    const lock = lockOf(c.config, { seconds });
    const ownerFile = path.join(lock, 'owner.json');
    const clock = path.join(tmp, 'stop-clock');
    const inputs = [prepare(c.config, { seconds }), prepare(c.config, { seconds })];
    // An abruptly stopped gate can leave its detached checkout behind.
    const env = { TMPDIR: tmp, TMP: tmp, TEMP: tmp };
    if (how === 'timeout') env.HB_TEST_CHECK_READY = tmp;
    const a = start(c.config, { prepared: inputs[0], env });
    const pair = [a];
    try {
      await until(() => fs.existsSync(c.seen), a);
      const owner = json(ownerFile);
      assert.equal(owner.run, a.id);
      assert.equal(owner.pid, a.child.pid);
      const b = start(c.config, { prepared: inputs[1], env: how === 'stopped' && !Number.isFinite(owner.start) ? clockEnv(clock) : {} });
      pair.push(b);
      await until(() => waits(b, a.id) >= 1, b);
      if (how === 'stopped') assert.ok(a.child.kill('SIGTERM'));
      else {
        const log = createHash('sha256').update('check').digest('hex').slice(0, 16);
        fs.writeFileSync(path.join(tmp, `groom-${log}.log.ready`), '');
      }
      const first = await settled(a);
      assert.notEqual(first.proc.status, 0, how);
      if (how === 'timeout') assert.equal(first.result.checks[0].timedOut, true);
      c.release();
      const abandoned = how === 'stopped' && first.proc.status !== 143 && !Number.isFinite(owner.start);
      if (abandoned) {
        assert.deepEqual(json(ownerFile), owner);
        fs.writeFileSync(clock, String(seconds * 1000));
      }
      const second = await settled(b);
      assert.equal(second.proc.status, 0, second.proc.stderr);
      assert.equal(second.result.reusedSource, undefined, how);
      assert.equal(second.result.reusedFrom, undefined);
      assert.equal(second.result.checks[0].exitCode, 0);
      assert.equal(count(), before + 2, how);
      if (abandoned) {
        assert.match(second.proc.stderr, /ran out/);
        assert.deepEqual(json(ownerFile), owner);
      } else {
        assert.doesNotMatch(second.proc.stderr, /ran out/);
        assert.equal(fs.existsSync(lock), false);
      }
    } finally {
      c.release();
      await finish(pair);
    }
  });
}

// Read the helper's own identity while alive. execFileSync returns only after its exit.
const heavy = pathToFileURL(path.resolve('components/workflows/.shared/heavy-checks.mjs')).href;
const exitedOwner = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
  `import { processIdentity } from ${JSON.stringify(heavy)}; console.log(JSON.stringify(processIdentity(process.pid)))`],
{ windowsHide: true, timeout: 10000 }));
for (const proof of Number.isFinite(exitedOwner.start) ? [true, false] : [false]) {
  test(`an exited owner ${proof ? 'with' : 'without'} a recorded start ${proof ? 'allows takeover' : 'keeps its lock through wait expiry'}`, async () => {
    const config = { check: [...command, `owner-${proof}`] };
    const lock = lockOf(config);
    const file = path.join(lock, 'owner.json');
    const owner = { run: 'exited', pid: exitedOwner.pid, start: proof ? exitedOwner.start : null };
    write(file, owner);
    const clock = path.join(tmp, 'owner-clock');
    const before = count();
    const g = start(config, { env: proof ? {} : clockEnv(clock) });
    try {
      if (!proof) {
        await until(() => waits(g, owner.run) >= 1, g);
        assert.deepEqual(json(file), owner);
        fs.writeFileSync(clock, '30000');
      }
      const { proc, result } = await settled(g);
      assert.equal(proc.status, 0, proc.stderr);
      assert.equal(result.reusedSource, undefined);
      assert.equal(result.checks[0].exitCode, 0);
      assert.equal(count(), before + 1);
      if (proof) {
        assert.doesNotMatch(proc.stderr, /ran out/);
        assert.equal(fs.existsSync(lock), false);
      } else {
        assert.match(proc.stderr, /ran out/);
        assert.deepEqual(json(file), owner);
      }
    } finally { await finish([g]); }
  });
}

async function contention({ forceFailure = false, env = {} } = {}) {
  // The check limit is far past any real run, so a slow start under load cannot overrun it.
  const seconds = 600;
  const c = gated(forceFailure ? 'stale-forced' : 'stale', { limitMs: seconds * 1000 });
  const contenders = [], started = [];
  let failure;
  try {
    const dead = spawn(process.execPath, ['-e', 'process.stdin.resume()'], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env: { ...process.env, ...env } });
    started.push(dead);
    await new Promise((resolve) => dead.once('spawn', resolve));
    const owner = { run: 'gone', pid: dead.pid, start: processStart(dead.pid) };
    const exited = new Promise((resolve) => dead.once('exit', resolve));
    dead.kill('SIGKILL'); await exited;
    fs.mkdirSync(lockOf(c.config, { seconds }), { recursive: true }); write(path.join(lockOf(c.config, { seconds }), 'owner.json'), owner);
    const before = count();
    // Check the ordering that prevents one contender from reading a partially rewritten configuration.
    const writeFile = fs.writeFileSync;
    let firstStarted = false, rewriteWhileRunning = false;
    fs.writeFileSync = function (file, ...args) {
      if (firstStarted && file === path.join(shared, 'checks.json')) rewriteWhileRunning = true;
      return writeFile.call(this, file, ...args);
    };
    try {
      const inputs = [prepare(c.config, { seconds }), prepare(c.config, { seconds })];
      for (const prepared of inputs) {
        contenders.push(start(c.config, { prepared, env }));
        firstStarted = true;
      }
    } finally { fs.writeFileSync = writeFile; }
    assert.equal(rewriteWhileRunning, false, 'the shared checks file must be prepared before either contender starts');
    const [a, b] = contenders;
    const ownerFile = path.join(lockOf(c.config, { seconds }), 'owner.json');
    // The takeover removes the dead owner's lock and publishes its own, so the file can vanish between a look and a read:
    // one read that may fail is the whole check, and a failed read means no new holder yet.
    let holder;
    await until(() => {
      if (!fs.existsSync(c.seen)) return false;
      try { holder = json(ownerFile).run; } catch { return false; }
      return holder !== 'gone';
    }, a, b);
    const [winner, waiter] = holder === a.id ? [a, b] : [b, a];
    waiter.peers = [a, b];
    await until(() => waits(waiter, winner.id) >= 1, waiter);
    if (forceFailure) assert.fail('forced contention failure');
    c.release();
    const [won, waited] = [await settled(winner), await settled(waiter)];
    assert.equal(won.proc.status, 0, won.proc.stderr); assert.equal(waited.proc.status, 0, waited.proc.stderr);
    assert.equal(count(), before + 1);
    assert.equal(won.result.reusedSource, undefined);
    assert.equal(waited.result.reusedSource, 'sibling'); assert.equal(waited.result.reusedFrom, winner.id);
    assert.equal(fs.existsSync(path.join(sharedFolder, `${keyOf(c.config, { seconds })}.takeover`)), false);

    // A live owner, or one whose owner file is missing, is never taken over: the groom waits for the limit, which the
    // injected clock reaches by the test writing it to the clock file, then runs alone.
    const clockFile = path.join(tmp, 'groom-clock');
    for (const live of [true, false]) {
      const config = { check: [...command, `limit-${live}`] };
      const lock = lockOf(config);
      fs.mkdirSync(lock, { recursive: true });
      if (live) write(path.join(lock, 'owner.json'), { run: 'live', pid: process.pid, start: processStart(process.pid) });
      fs.rmSync(clockFile, { force: true });
      const n = count();
      const running = start(config, { env: { ...env, HB_TEST_GROOM_MARGIN_MS: '0', HB_TEST_GROOM_CLOCK_FILE: clockFile } });
      contenders.push(running);
      await until(() => running.stderr().includes(live ? 'waiting for run live,' : 'waiting for run unknown,'), running);
      fs.writeFileSync(clockFile, String(30 * 1000));
      const g = await settled(running);
      assert.equal(g.proc.status, 0, g.proc.stderr);
      assert.equal(g.result.reusedSource, undefined);
      assert.equal(count(), n + 1);
      assert.match(g.proc.stderr, live ? /waiting for run live,/ : /waiting for run unknown,/);
      assert.match(g.proc.stderr, /ran out/);
      assert.ok(fs.existsSync(lock), 'the lock of another owner stays');
      fs.rmSync(lock, { recursive: true, force: true });
    }
  } catch (error) {
    failure = error;
  } finally {
    await finish(contenders);
    await Promise.all(started.map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((resolve) => child.once('exit', resolve));
        await endTree(child, { graceMs: 0 });
        await exited;
      }
    }));
  }
  if (failure) {
    failure.message += `; contender output after cleanup: ${JSON.stringify(contenders.map((g) => g.output()))}`;
    throw failure;
  }
}

test('a lock whose owner is gone is taken over by exactly one of two contenders; a wait past the limit runs the checks alone', { skip: process.platform !== 'linux' }, async () => {
  await contention();
});

test('a groom reading the checks file during a rewrite exits, while prepared inputs remain readable', async () => {
  const config = { check: [...command, 'partial-config'] };
  const prepared = prepare(config);
  fs.writeFileSync(path.join(shared, 'checks.json'), '{');
  const broken = start(config, { prepared });
  const failed = await broken.done;
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /JSON|Unexpected|position/i);
  const valid = await groom(config);
  assert.equal(valid.proc.status, 0, valid.proc.stderr);
});

test('a forced contention assertion cleans up the helpers and their groups', { skip: process.platform !== 'linux' }, async () => {
  const registry = path.join(tmp, 'forced-leaks');
  fs.mkdirSync(registry);
  const preload = pathToFileURL(path.resolve('test/process-leaks.mjs')).href;
  const env = { HB_TEST_PROCESS_REGISTRY: registry, HB_TEST_PROCESS_OWNER: 'forced-contention', NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --import=${preload}` };
  await assert.rejects(contention({ forceFailure: true, env }), /forced contention failure/);
  assert.deepEqual(await collectLeaks(registry), []);
});

test('workflow gates model rounds and instructs reviewers on all three premise outcomes', () => {
  const yaml = fs.readFileSync(path.resolve('components/workflows/hornbook-groom/hornbook-groom.yaml'), 'utf8');
  assert.match(yaml, /id: baseline-check # hb:gate/);
  assert.match(yaml, /id: split-state # hb:gate\n(?: *#.*\n)*    depends_on: \[load\]/);
  assert.match(yaml, /id: check-proposal\n(?: *#.*\n)*          depends_on: \[draft, baseline-check\]/);
  assert.match(yaml, /id: context-pack\n(?: *#.*\n)*    depends_on: \[split-state\]/);
  assert.match(yaml, /depends_on: \[context-pack\]\s+hb_rounds:/);
  assert.match(yaml, /expected pre-change failure/);
  assert.equal(yaml.split('an expected pre-change failure on a red check is not evidence').length - 1, 3);
  assert.match(yaml, /contradicted prerequisite or invariant/);
  assert.match(yaml, /already-passing work as potentially delivered/);
  assert.equal(yaml.split('potentially delivered in observations only, never as a finding').length - 1, 2);
  assert.match(yaml, /criterion, command or file and line, and result/);
  assert.match(yaml, /untestable criteria without inventing evidence/);
});
