import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { TEST_TMP } from './temp-root.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep, laneState, laneStatus } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { sweepLaneCheckTemps } from '../src/clean.mjs';
import { ADMITTED_ENV, CUSTODY_ENV, lockDirectory } from '../components/backlog/lib/heavy-checks.mjs';
import { COORD, fixture } from './lane-fixture.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';
const linux = process.platform === 'linux';
const liveOnly = { skip: !linux && 'live lane monitoring requires Linux' };

function check(mode) {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test');
  const shared = path.join(rel, 'archon/hornbook/.shared');
  const script = path.join(rel, 'check.cjs'), events = path.join(p.root, 'events');
  fs.writeFileSync(script, `
    const fs = require('fs'), mode = ${JSON.stringify(mode)}, events = ${JSON.stringify(events)};
    // Five broken files are the limit at which hb ends the command itself (DH-3142).
    const ids = mode === 'unconfirmed' ? ['app.mjs', 'b.mjs', 'c.mjs', 'd.mjs', 'e.mjs'] : ['app.mjs'];
    const result = process.env.HB_TEST_RESULTS, id = process.argv[2];
    const report = status => JSON.stringify((id ? [id] : ids).map(id => ({id, status})));
    const log = line => fs.appendFileSync(events, line + '\\n');
    if (['repeat', 'end-only'].includes(mode) && Object.hasOwn(process.env, 'LANE_CHECK_COUNTER')) log(id ? 'solo probe' : 'suite probe');
    if (mode === 'pass') {
      log('passed');
      fs.writeFileSync(result, report('passed'));
      process.exit(0);
    }
    const clock = events + '.clock';
    const advance = seconds => fs.writeFileSync(clock, String(Number(fs.readFileSync(clock)) + seconds));
    if (id) {
      if (!ids.includes(id)) process.exit(2);
      const fail = ['repeat', 'unconfirmed', 'end-only'].includes(mode) && fs.existsSync('src/dh-2/DH-2.txt');
      if (mode !== 'missing') fs.writeFileSync(result, report(fail ? 'failed' : 'passed'));
      advance(1);
      log('retry');
      process.exit(fail ? 1 : 0);
    }
    if (mode === 'no-list') process.exit(1);
    // Inject a one-second solo run and a sixty-second suite. Only events advance this clock.
    fs.writeFileSync(clock, '0');
    if (mode === 'unconfirmed') fs.writeFileSync(result + '.running', 'registry still pending');
    log('failure');
    if (mode === 'end-only') {
      fs.writeFileSync(result, report('failed'));
      process.exit(2);
    }
    // The supervisor removes the retry log only after observing the child's exit.
    const resultsDir = require('node:path').dirname(result);
    const retryPending = () => fs.readdirSync(resultsDir).some(name => name.endsWith('.json.log'));
    if (process.platform !== 'linux') finish();
    if (mode !== 'unconfirmed') setInterval(() => {
      if (fs.readFileSync(events, 'utf8').endsWith('retry\\n') && !retryPending()) finish();
    }, 20);
    function finish() {
      if (mode === 'interrupt' && retryPending()) log('retry still pending');
      fs.writeFileSync(clock, '60');
      log('60');
      if (mode === 'interrupt') process.kill(process.pid, 'SIGTERM');
      else fs.writeFileSync(result, report('failed'));
      process.exit(1);
    }
    setTimeout(finish, 15000);
    fs.writeFileSync(result + '.live', report('failed'));
  `);
  const full = { test: `"${process.execPath}" "${script}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  if (['repeat', 'end-only'].includes(mode)) fs.writeFileSync(path.join(shared, 'host-check-omit-env.json'), JSON.stringify({ test: ['LANE_CHECK_COUNTER'] }));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, singleTest: [process.execPath, script, '{test}'] }));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const r = laneCheck(p.project);
  return { p, prep, r, lines: r.lines.join('\n'), events: fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim().split('\n') : [] };
}

test('repeat failure lets the slow file finish and then bisects', liveOnly, () => {
  const { r, lines, events } = check('repeat');
  assert.equal(r.ok, false, lines);
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  // The retry, then the bisect at the base, DH-1's and DH-2's merges, and the base twice more before DH-2 is named (DH-2376);
  // DH-2's change is not linked to app.mjs, so two more runs at its merge reproduce the failure (DH-2416, an intended change).
  assert.deepEqual(events, ['failure', 'retry', '60', 'retry', 'retry', 'retry', 'retry', 'retry', 'retry', 'retry']);
});

// DH-3142: a suite whose files end in `groups`: the next group starts once every failed file of the one before ran alone.
// `failed` fail in the suite and `alone` also run alone, there only with DH-2's change. The suite ends with `exit` and the
// results in `last`, by default those it had written while it ran. `solo` is how a file that fails alone ends there: with
// its failure listed and exit 1, or 'exits 0', 'no list' or 'hangs'. The last waits for the suite's end, then starts the time limit.
function several(groups, failed, alone, { exit = 1, last = null, solo = null } = {}) {
  const p = fixture();
  const rel = path.join(p.project, '.harness/releases/test'), shared = path.join(rel, 'archon/hornbook/.shared');
  const script = path.join(rel, 'several.cjs'), events = path.join(p.root, 'events'), ready = path.join(p.root, 'ready');
  fs.writeFileSync(script, `
    const fs = require('fs'), path = require('path'), events = ${JSON.stringify(events)}, solo = ${JSON.stringify(solo)};
    const [groups, failed, alone, last] = ${JSON.stringify([groups, failed, alone, last])}, result = process.env.HB_TEST_RESULTS, file = process.argv[2];
    if (file) {
      const fail = alone.includes(file) && fs.existsSync('src/dh-2/DH-2.txt');
      if (!fail || solo === null || solo === 'exits 0') fs.writeFileSync(result, JSON.stringify([{ id: file, status: fail ? 'failed' : 'passed' }]));
      fs.appendFileSync(events, 'retry ' + file + '\\n');
      if (fail && solo === 'hangs') {
        const suite = Number(fs.readFileSync(events + '.pid', 'utf8'));
        setInterval(() => { try { process.kill(suite, 0); } catch { fs.writeFileSync(${JSON.stringify(ready)}, ''); } }, 20);
        return;
      }
      process.exit(fail && solo !== 'exits 0' ? 1 : 0);
    }
    fs.writeFileSync(events + '.pid', String(process.pid));
    const list = [];
    fs.writeFileSync(events, '');
    const retried = () => (solo === 'hangs' || !fs.readdirSync(path.dirname(result)).some(name => name.endsWith('.json.log')))
      && list.every(x => x.status === 'passed' || fs.readFileSync(events, 'utf8').includes('retry ' + x.id + '\\n'));
    const next = () => {
      if (list.length && process.platform === 'linux' && !retried()) return;
      const group = groups.shift();
      if (!group) {
        fs.writeFileSync(result, JSON.stringify(last ?? list));
        process.exit(${exit});
      }
      fs.appendFileSync(events, 'suite ' + group.join(' ') + '\\n');
      list.push(...group.map(id => ({ id, status: failed.includes(id) ? 'failed' : 'passed' })));
      fs.writeFileSync(result + '.new', JSON.stringify(list));
      fs.renameSync(result + '.new', result + '.live');
    };
    setInterval(next, 20);
    setTimeout(() => process.exit(3), 15000);
  `);
  const full = { test: `"${process.execPath}" "${script}"` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, singleTest: [process.execPath, script, '{test}'] }));
  if (solo === 'hangs') fs.writeFileSync(path.join(shared, 'check-limit.json'), JSON.stringify({ seconds: 1 }));
  sealRelease(rel);
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  if (solo === 'hangs') process.env.HB_TEST_READY_FILE = ready;
  let r;
  try { r = laneCheck(p.project); } finally { delete process.env.HB_TEST_READY_FILE; }
  assert.equal(r.ok, false, r.lines.join('\n'));
  return { p, r, lines: r.lines.join('\n'), named: r.checks[0].broken?.files.map(x => x.file), limit: r.checks[0].broken?.limit, events: fs.readFileSync(events, 'utf8').trim().split('\n') };
}
const others = (count) => Array.from({ length: count }, (_, i) => `other-${i + 1}.mjs`);

test('a check goes on past a confirmed file and names each file that fails alone too, with its output', () => {
  const { r, lines, named, limit, events } = several([['app.mjs'], ['b.mjs'], ['c.mjs']], ['app.mjs', 'b.mjs', 'c.mjs'], ['app.mjs', 'c.mjs']);
  assert.ok(events.includes('suite c.mjs') && events.includes('retry b.mjs'), `the check ended at its first failure: ${events.join(', ')}`);
  assert.deepEqual(named, ['app.mjs', 'c.mjs'], lines);
  assert.equal(limit, undefined);
  const outputs = r.checks[0].broken.files.map(x => x.output);
  assert.ok(outputs.every(Boolean) && outputs[0] !== outputs[1], outputs.join(' '));
  r.checks[0].broken.files.forEach(({ file, output }) => assert.ok(lines.includes(`failed test file: ${file} (output ${output})`), lines));
  // The first file keeps its fields for older readers, and only for it the guilty task is searched.
  assert.deepEqual([r.checks[0].failedAlone, r.checks[0].failedOutput], ['app.mjs', outputs[0]]);
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  assert.doesNotMatch(lines, /bisected: c.mjs/);
  assert.match(lines, /the guilty task was searched for app.mjs only/);
});

test('a file that passes alone after a confirmed one is not named as failed', () => {
  const { lines, named, events } = several([['app.mjs'], ['b.mjs']], ['app.mjs', 'b.mjs'], ['app.mjs']);
  assert.ok(events.includes('suite b.mjs'), `the check ended at its first failure: ${events.join(', ')}`);
  assert.deepEqual(named, ['app.mjs'], lines);
  assert.doesNotMatch(lines, /failed test file: b.mjs/);
});

test('a hopeless check ends early and says what it left out', liveOnly, () => {
  // Five files confirmed: eight of the twelve had finished and three of those failed ones did not run again.
  const twelve = ['app.mjs', ...others(11)];
  // One file confirmed and more than twenty failed: a broken helper, not many separate failures.
  const many = ['app.mjs', ...others(21)];
  // DH-3151: runs alone that end without a list name no file and count all the same.
  for (const [groups, all, ran, finished, left, solo] of [
    [[twelve.slice(0, 8), twelve.slice(8)], twelve, twelve.slice(0, 5), 8, 3],
    [[twelve.slice(0, 8), twelve.slice(8)], twelve, twelve.slice(0, 5), 8, 3, 'no list'],
    [[many.slice(0, 1), many.slice(1), ['last.mjs']], [...many, 'last.mjs'], ['app.mjs'], 22, 21],
  ]) {
    const { lines, named, limit, events } = several(groups, all, all, { solo });
    assert.deepEqual(events.filter((e) => e.startsWith('retry ')).slice(0, solo ? undefined : ran.length), ran.map((name) => `retry ${name}`), lines);
    for (const name of ran) assert.ok(lines.includes(`${name}: failed alone`), `${name} did not run alone: ${lines}`);
    assert.deepEqual(named, solo ? [] : ran, lines);
    assert.deepEqual(limit, { finished, left }, lines);
    assert.ok(!events.includes(`suite ${groups.at(-1).join(' ')}`), events.join(', '));
    assert.ok(lines.includes(`the check ended early: ${finished} test files had finished, ${left} failed ones did not run again alone`), lines);
  }
});

// A command such as `npm test | tee log` ends with 0 whatever its tests did, and its final list can leave the file out.
test('a confirmed file fails the check whatever exit code and final list the command ends with', liveOnly, () => {
  for (const last of [[{ id: 'app.mjs', status: 'passed' }], [{ id: 'b.mjs', status: 'passed' }]]) {
    const { p, r, lines, named } = several([['app.mjs'], ['b.mjs']], ['app.mjs'], ['app.mjs'], { exit: 0, last });
    assert.deepEqual(named, ['app.mjs'], lines);
    assert.match(lines, /failed test file: app.mjs/);
    assert.match(lines, /bisected: app.mjs .*DH-2/);
    assert.match(fs.readFileSync(path.join(p.project, r.checks[0].output), 'utf8'), /ended with exit code 0/);
    const main = git(p.project, 'ls-remote', 'origin', 'refs/heads/main');
    assert.throws(() => laneLand(p.project, { actor: COORD }), /the checks did not pass/);
    assert.equal(git(p.project, 'ls-remote', 'origin', 'refs/heads/main'), main);
  }
});

// DH-3148: such a command also reports success when the failed file's run alone does not pass in another way than hb counted.
for (const solo of ['exits 0', 'no list', 'hangs']) test(`a check that reports success fails when the failed file did not pass alone: ${solo}`, liveOnly, () => {
  const { p, r, lines, named } = several([['app.mjs']], ['app.mjs'], ['app.mjs'], { exit: 0, solo });
  const confirmed = solo === 'exits 0';
  assert.deepEqual(named, confirmed ? ['app.mjs'] : undefined, lines);
  assert.match(lines, /test reported success \(exit code 0\) although app\.mjs failed in it.*hb guide checks#accept-a-known-failure/);
  assert.deepEqual([r.checks[0].exitCode, r.checks[0].suiteExitCode, r.suspects], [1, 0, confirmed ? ['DH-2'] : []], lines);
  if (solo === 'hangs') assert.match(lines, /app\.mjs: ended by hb after \d+ s; output/);
  assert.throws(() => laneLand(p.project, { actor: COORD }), /the checks did not pass/);
});

// DH-3148: 255 stands for no signal: a program such as PHP ends itself with it, perhaps before it listed every failure.
test('a check that ended by itself with exit code 255 is not called killed, and its guilty task is searched for', liveOnly, () => {
  const broken = several([['app.mjs']], ['app.mjs'], ['app.mjs'], { exit: 255 });
  assert.match(broken.lines, /bisected: app.mjs .*DH-2/);
  assert.match(broken.lines, /ended with exit code 255/);
  assert.doesNotMatch(broken.lines, /killed/);
});

test('a check that a person stops accuses no task whose file the check command names', liveOnly, () => {
  const p = fixture(), rel = path.join(p.project, '.harness/releases/test'), script = path.join(rel, 'stopped.cjs');
  // The check's process group is led by hb's own check process, which gets the signal.
  fs.writeFileSync(script, `
    const stat = require('fs').readFileSync('/proc/self/stat', 'utf8');
    process.kill(Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2]), 'SIGTERM');
    setTimeout(() => {}, 15000);
  `);
  fs.writeFileSync(path.join(rel, 'archon/hornbook/.shared/checks.json'), JSON.stringify({ test: `"${process.execPath}" "${script}" \\\n src/dh-2/DH-2.txt` }));
  sealRelease(rel);
  assert.ok(lanePrep(p.project, ['DH-1', 'DH-2']).ok);
  const r = laneCheck(p.project), lines = r.lines.join('\n');
  assert.equal(r.checks[0].exitCode, 143, lines);
  assert.match(fs.readFileSync(path.join(p.project, r.checks[0].output), 'utf8'), /received SIGTERM; stopping the check: [^]*DH-2\.txt/);
  assert.deepEqual(r.suspects, [], lines);
  assert.doesNotMatch(lines, /repair: /);
});

test('a check that is killed after a confirmed failure says that no guilty task was searched for and names the file', liveOnly, () => {
  const { p, r, lines, named } = several([['app.mjs']], ['app.mjs'], ['app.mjs'], { exit: 137 });
  assert.deepEqual(named, ['app.mjs'], lines);
  assert.equal(r.bisect, undefined);
  const skipped = r.lines.filter((l) => l.startsWith('bisect not run:'));
  assert.equal(skipped.length, 1, lines);
  assert.match(skipped[0], /app\.mjs: the check was killed/);
  assert.doesNotMatch(lines, /No single task is named by the failing output/);
  for (const next of [r.lines.at(-1), laneState(p.project).next]) {
    // A split that leaves the guilty task out helps, so the advice to split does not say that every check fails (DH-3148).
    assert.match(next, /app\.mjs fails alone too, so the same tasks fail again until that is repaired or the task that broke it is left out/);
    assert.doesNotMatch(next, /another check fails/);
  }
});

test('recovery retries once, early where supported', () => {
  const { r, lines, events } = check('recover');
  assert.ok(r.ok, lines);
  assert.match(lines, /load-sensitive: app.mjs/);
  assert.deepEqual(events, linux ? ['failure', 'retry', '60'] : ['failure', '60', 'retry']);
});

test('interruption cannot land or reuse a pass', () => {
  const { p, r, lines, events } = check('interrupt');
  assert.deepEqual(events, linux ? ['failure', 'retry', '60'] : ['failure', '60']);
  assert.deepEqual((r.checks[0].reruns ?? []).map(x => x.outcome), linux ? ['passed'] : []);
  assert.equal(r.ok, false, lines);
  assert.ok(r.checks.every(c => c.exitCode !== 0));
  assert.throws(() => laneLand(p.project, { actor: COORD }), /the checks did not pass/);
  assert.equal(laneCheck(p.project).ok, false);
});

test('missing retry evidence neither cancels the command nor confirms a suspect', liveOnly, () => {
  const { r, lines, events } = check('missing');
  assert.equal(r.ok, false, lines);
  assert.deepEqual(events, ['failure', 'retry', '60']);
  assert.doesNotMatch(lines, /bisected:/);
});

test('no-list failure keeps split advice', () => {
  const { r, lines, events } = check('no-list');
  assert.equal(r.ok, false);
  assert.match(lines, /next: hb lane split \(keeps the first half/);
  assert.deepEqual(events, []);
});

test('the real runner drains a registered detached child before the first bisect checkout', liveOnly, () => {
  const p = fixture();
  const shared = path.join(p.project, '.harness/releases/test/archon/hornbook/.shared');
  const pid = path.join(p.root, 'pid');
  fs.writeFileSync(path.join(p.project, 'slow.test.mjs'), `
    import { spawn } from 'node:child_process';
    import test from 'node:test';
    test('slow', () => new Promise(resolve => {
      const code = "require('fs').writeFileSync(process.env.READY, String(process.pid)); setTimeout(() => {}, 90000)";
      spawn(process.execPath, ['-e', code], { env: { ...process.env, READY: ${JSON.stringify(pid)} }, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      setTimeout(resolve, 60000);
    }));`);
  // hb ends the command itself only at its limit of five broken files (DH-3142), long before the slow file would end;
  // the first waits until the slow one has started its child.
  const broken = Array.from({ length: 5 }, (_, i) => `broken-${i + 1}.test.mjs`);
  for (const file of broken) fs.writeFileSync(path.join(p.project, file), `
    import fs from 'node:fs';
    import test from 'node:test';
    test('broken', async () => {
      if (!fs.existsSync('src/dh-2/DH-2.txt')) return;
      if (${file === broken[0]}) await new Promise(resolve => {
        const ready = ${JSON.stringify(pid)};
        const recheck = setInterval(check, 250);
        const deadline = setTimeout(done, 10000);
        function done() { clearInterval(recheck); clearTimeout(deadline); resolve(); }
        function check() { if (fs.existsSync(ready) && fs.statSync(ready).size) done(); }
        check();
      });
      throw Error('second merge');
    });`);
  git(p.project, 'add', 'slow.test.mjs', ...broken);
  git(p.project, 'commit', '-qm', 'unchanged tests');
  git(p.project, 'push', '-q', 'origin', 'main');
  const runner = path.resolve('test/run-suite.mjs');
  const full = { test: `HB_HEAVY_WORKERS=2 "${process.execPath}" "${runner}" slow.test.mjs ${broken.join(' ')}` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  // The suite's end is under test, so the runs alone need no runner.
  const alone = path.join(p.root, 'alone.cjs');
  fs.writeFileSync(alone, `const fail = require('fs').existsSync('src/dh-2/DH-2.txt');
    require('fs').writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: process.argv[2], status: fail ? 'failed' : 'passed' }]));
    process.exit(fail ? 1 : 0);`);
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, singleTest: [process.execPath, alone, '{test}'] }));
  sealRelease(path.join(p.project, '.harness/releases/test'));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const hook = path.join(p.project, '.git/hooks/post-checkout');
  fs.writeFileSync(hook, `#!/bin/sh
if test -s "${pid}"; then
  if kill -0 "$(cat "${pid}")" 2>/dev/null; then echo alive; else echo gone; fi >>"${pid}.checks"
fi
`, { mode: 0o755 });
  delete process.env.NODE_TEST_CONTEXT;
  const result = laneCheck(p.project);
  assert.match(result.lines.join('\n'), /bisected: broken-\d.test.mjs .*DH-2/);
  assert.equal(result.checks[0].broken.files.length, 5);
  assert.equal(fs.readFileSync(pid + '.checks', 'utf8').trim().split('\n')[0], 'gone');
  assert.match(fs.readFileSync(path.join(p.project, result.checks[0].output), 'utf8'), /leaked Node process .*stopped\)/);
});

// Only the supervisor sees a synthetic group. Advance its clock past the cleanup deadline
// on each listing, and never deliver a signal for the made-up member or its group.
function fakeGroup(home, state) {
  const preload = path.join(home, 'group.cjs');
  fs.writeFileSync(preload, `
    if (process.argv[1]?.endsWith('/heavy-check-run.mjs')) {
      const fs = require('node:fs'), read = fs.readFileSync, list = fs.readdirSync;
      const state = ${JSON.stringify(state)}, pid = '12345678';
      const fields = read('/proc/self/stat', 'utf8').split(') ').pop().split(' ');
      const stat = [pid, '(child)', state, 1, process.pid, ...fields.slice(3)].join(' ');
      let now = 0;
      performance.now = () => now;
      fs.readdirSync = (dir, ...args) => {
        if (dir !== '/proc') return list(dir, ...args);
        now += 11000;
        return state ? [String(process.pid), pid] : [String(process.pid)];
      };
      fs.readFileSync = (file, ...args) => file === '/proc/' + pid + '/stat' ? stat : read(file, ...args);
      process.kill = (target, signal) => {
        if ((target === -process.pid && signal === 'SIGTERM') || (target === Number(pid) && signal === 'SIGKILL')) return true;
        process.exit(2);
      };
    }
  `);
  process.env.NODE_OPTIONS = [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(preload)].filter(Boolean).join(' ');
}

test('unconfirmed cleanup keeps custody and survives a later sweep without bisect', liveOnly, t => {
  // Bun does not load NODE_OPTIONS preloads. The pending registry case needs no preload.
  for (const state of process.versions.bun ? ['registry'] : ['registry', '', 'S', 'Z']) {
    const home = fs.mkdtempSync(path.join(TEST_TMP, 'hb-cleanup-'));
    const proc = path.join(home, 'proc');
    fs.mkdirSync(proc);
    const prior = { ...process.env };
    try {
      Object.assign(process.env, { HB_HOME: home, HB_TEST_PROC_ROOT: proc, HB_HEAVY_CHECKS: '1', TMPDIR: home });
      delete process.env[ADMITTED_ENV];
      delete process.env[CUSTODY_ENV];
      const pending = state === 'registry';
      if (!pending) fakeGroup(home, state);
      const { p, prep, r, lines, events } = check(pending ? 'unconfirmed' : 'pass');
      const status = laneStatus(p.project);
      assert.equal(status.head, r.head);
      assert.deepEqual(status.checkLines, r.lines);
      assert.deepEqual(events, pending ? ['failure', ...Array(5).fill('retry')] : ['passed']);
      assert.equal(r.bisect, undefined);
      if (state !== 'Z') assert.doesNotMatch(lines, /--init|PID 1/);
      const lock = path.join(lockDirectory(), 'slot-1.lock');
      if (!state) {
        assert.ok(r.ok, lines);
        assert.equal(r.checks[0].exitCode, 0);
        assert.doesNotMatch(lines, /cleanup unconfirmed|worktree retained/);
        assert.ok(!fs.existsSync(lock));
        continue;
      }
      assert.equal(r.ok, false, lines);
      assert.equal(r.checks[0].exitCode, 1);
      if (pending) {
        // DH-2350: the skipped bisect is said, with the file and the lane's base, and the verdict points to it.
        const skipped = r.lines.filter((l) => l.startsWith('bisect not run:'));
        assert.equal(skipped.length, 1, lines);
        assert.ok(skipped[0].includes('app.mjs') && skipped[0].includes(prep.steps[0].base.slice(0, 12)), skipped[0]);
        assert.equal(r.bisectSkipped?.file, 'app.mjs', lines);
        assert.doesNotMatch(lines, /No single task is named by the failing output/);
      }
      assert.ok(fs.existsSync(lock), lines);
      const wt = lines.match(/cleanup unconfirmed; worktree retained at (.+)/)?.[1];
      assert.ok(wt, lines);
      const dir = path.dirname(wt);
      fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: 2147483647, host: 'gone' }));
      sweepLaneCheckTemps(path.dirname(dir));
      assert.ok(fs.existsSync(wt));
      assert.ok(fs.existsSync(lock));
      if (state === 'Z') {
        const group = JSON.parse(fs.readFileSync(lock)).supervisor.pid;
        t.diagnostic(lines);
        assert.match(lines, new RegExp('check group ' + group + ' .*exited children.*state Z.*PID 1.*container.*docker run --init'));
      }
    } finally {
      for (const key of ['HB_HOME', 'HB_TEST_PROC_ROOT', 'HB_HEAVY_CHECKS', 'TMPDIR', 'NODE_OPTIONS', 'LANE_CHECK_COUNTER', ADMITTED_ENV, CUSTODY_ENV]) {
        if (prior[key] === undefined) delete process.env[key];
        else process.env[key] = prior[key];
      }
      fs.rmSync(home, { recursive: true, force: true });
    }
  }
});

test('end-only failure keeps the completed suite exit code', () => {
  const { r, lines, events } = check('end-only');
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  assert.equal(r.checks[0].exitCode, 2);
  assert.ok(events.includes('retry') && !events.some(e => e.endsWith('probe')), events.join(', '));
});

test('SIGTERM stops the suite and the held live retry before its deadline', liveOnly, async () => {
  const cwd = fs.mkdtempSync(path.join(TEST_TMP, 'cancel-'));
  const handoff = path.join(cwd, 'handoff');
  fs.writeFileSync(path.join(cwd, 'check.cjs'), `
    const fs = require('fs');
    if (process.argv[2] === 'app.mjs') {
      fs.writeFileSync('ready', String(process.pid));
    } else {
      fs.writeFileSync('suite', String(process.pid));
      fs.writeFileSync(process.env.HB_TEST_RESULTS + '.live', JSON.stringify([{id:'app.mjs',status:'failed'}]));
    }
    setTimeout(() => { fs.writeFileSync('expired', ''); process.exit(2); }, 5000);
  `);
  const options = { project: cwd, run: 'cancel', module: new URL('../src/lane-failure-watch.mjs', import.meta.url).href,
    singleTest: [process.execPath, 'check.cjs', '{test}'], execution: { limitSeconds: 30 } };
  // Other programs can hold every file watcher of the user, so the supervisor gets none (DH-3114).
  const preload = path.join(cwd, 'no-watcher.cjs');
  fs.writeFileSync(preload, `require('node:fs').watch = () => { throw Object.assign(Error('EMFILE: too many open files, watch'), { code: 'EMFILE' }); };`);
  const NODE_OPTIONS = [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(preload)].filter(Boolean).join(' ');
  const child = spawn(process.execPath, [path.resolve('components/backlog/lib/heavy-check-run.mjs'), '', '', handoff,
    `"${process.execPath}" check.cjs`, JSON.stringify(options)], {
    cwd, detached: true, env: { ...process.env, NODE_OPTIONS, HB_TEST_RESULTS: path.join(cwd, 'results.json') }, windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const recheck = setInterval(checkReady, 250);
  const stopLooking = () => clearInterval(recheck);
  function checkReady() {
    if (!fs.statSync(path.join(cwd, 'ready'), { throwIfNoEntry: false })?.size) return;
    stopLooking();
    child.kill('SIGTERM');
  }
  checkReady();
  const [code] = await once(child, 'close');
  stopLooking();
  assert.equal(fs.existsSync(path.join(cwd, 'expired')), false, 'retry or suite had to expire before cancellation');
  assert.equal(code, 143, stderr);
  const state = JSON.parse(fs.readFileSync(handoff));
  assert.ok(state.interrupted && state.cleanupConfirmed);
  for (const name of ['suite', 'ready']) {
    const pid = Number(fs.readFileSync(path.join(cwd, name)));
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  }
});
