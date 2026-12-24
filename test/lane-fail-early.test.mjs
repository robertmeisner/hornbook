import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { TEST_TMP } from './temp-root.mjs';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { sweepLaneCheckTemps } from '../src/clean.mjs';
import { lockDirectory } from '../components/backlog/lib/heavy-checks.mjs';
import { COORD, fixture } from './lane-fixture.mjs';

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
    const result = process.env.HB_TEST_RESULTS, id = 'app.mjs';
    const report = status => JSON.stringify([{id, status}]);
    const log = line => fs.appendFileSync(events, line + '\\n');
    const clock = events + '.clock';
    const advance = seconds => fs.writeFileSync(clock, String(Number(fs.readFileSync(clock)) + seconds));
    if (process.argv[2]) {
      if (process.argv[2] !== id) process.exit(2);
      const fail = ['repeat', 'unconfirmed', 'end-only'].includes(mode) && fs.existsSync('src/dh-2/DH-2.txt');
      if (mode !== 'missing') fs.writeFileSync(result, report(fail ? 'failed' : 'passed'));
      advance(1);
      log('retry');
      process.exit(fail ? 1 : 0);
    }
    if (mode === 'no-list') process.exit(1);
    // Inject a one-second solo run and a sixty-second suite. Only events advance this clock.
    fs.writeFileSync(clock, '0');
    if (mode === 'repeat') process.on('SIGTERM', () => {
      advance(1);
      log('stopped');
      process.exit(1);
    });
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
    if (!['repeat', 'unconfirmed'].includes(mode)) setInterval(() => {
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
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, singleTest: [process.execPath, script, '{test}'] }));
  const prep = lanePrep(p.project, ['DH-1', 'DH-2']);
  assert.ok(prep.ok, prep.lines.join('\n'));
  const r = laneCheck(p.project);
  return { p, prep, r, lines: r.lines.join('\n'), events: fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim().split('\n') : [] };
}

test('repeat failure stops before the slow file finishes and bisects', liveOnly, () => {
  const { p, r, lines, events } = check('repeat');
  assert.equal(r.ok, false, lines);
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  assert.ok(Number(fs.readFileSync(path.join(p.root, 'events.clock'))) <= 15, events.join(' '));
  // The retry, then the bisect at the base, DH-1's and DH-2's merges, and the base twice more before DH-2 is named (DH-2376);
  // DH-2's change is not linked to app.mjs, so two more runs at its merge reproduce the failure (DH-2416, an intended change).
  assert.deepEqual(events, ['failure', 'retry', 'stopped', 'retry', 'retry', 'retry', 'retry', 'retry', 'retry', 'retry']);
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
      const code = "require('fs').writeFileSync(process.env.READY, String(process.pid)); setTimeout(() => {}, 30000)";
      spawn(process.execPath, ['-e', code], { env: { ...process.env, READY: ${JSON.stringify(pid)} }, detached: true, stdio: 'ignore', windowsHide: true }).unref();
      setTimeout(resolve, 20000);
    }));`);
  fs.writeFileSync(path.join(p.project, 'broken.test.mjs'), `
    import fs from 'node:fs';
    import test from 'node:test';
    test('broken', async () => {
      if (!fs.existsSync('src/dh-2/DH-2.txt')) return;
      await new Promise(resolve => {
        const ready = ${JSON.stringify(pid)};
        const watcher = fs.watch(${JSON.stringify(p.root)}, check);
        const recheck = setInterval(check, 250); // Watches can miss a change.
        const deadline = setTimeout(done, 10000);
        function done() { watcher.close(); clearInterval(recheck); clearTimeout(deadline); resolve(); }
        function check() { if (fs.existsSync(ready) && fs.statSync(ready).size) done(); }
        check();
      });
      throw Error('second merge');
    });`);
  git(p.project, 'add', 'slow.test.mjs', 'broken.test.mjs');
  git(p.project, 'commit', '-qm', 'unchanged tests');
  git(p.project, 'push', '-q', 'origin', 'main');
  const runner = path.resolve('test/run-suite.mjs');
  const full = { test: `HB_HEAVY_WORKERS=2 "${process.execPath}" "${runner}" slow.test.mjs broken.test.mjs` };
  fs.writeFileSync(path.join(shared, 'checks.json'), JSON.stringify(full));
  fs.writeFileSync(path.join(shared, 'check-tiers.json'), JSON.stringify({ full, singleTest: [process.execPath, runner, '{test}'] }));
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
  assert.match(result.lines.join('\n'), /bisected: broken.test.mjs .*DH-2/);
  assert.equal(fs.readFileSync(pid + '.checks', 'utf8').trim().split('\n')[0], 'gone');
  assert.match(fs.readFileSync(path.join(p.project, result.checks[0].output), 'utf8'), /leaked Node process .*stopped\)/);
});

test('unconfirmed cleanup keeps custody and survives a later sweep without bisect', liveOnly, t => {
  const prior = process.env.HB_HEAVY_CHECKS;
  process.env.HB_HEAVY_CHECKS = '1';
  t.after(() => { process.env.HB_HEAVY_CHECKS = prior; });
  const { prep, r, lines, events } = check('unconfirmed');
  assert.equal(r.ok, false, lines);
  assert.deepEqual(events, ['failure', 'retry']);
  // DH-2350: the skipped bisect is said, with the file and the lane's base, and the verdict points to it.
  const skipped = r.lines.filter((l) => l.startsWith('bisect not run:'));
  assert.equal(skipped.length, 1, lines);
  assert.ok(skipped[0].includes('app.mjs') && skipped[0].includes(prep.steps[0].base.slice(0, 12)), skipped[0]);
  assert.equal(r.bisectSkipped?.file, 'app.mjs', lines);
  assert.doesNotMatch(lines, /No single task is named by the failing output/);
  assert.ok(fs.existsSync(path.join(lockDirectory(), 'slot-1.lock')), lines);
  const wt = lines.match(/cleanup unconfirmed; worktree retained at (.+)/)?.[1];
  assert.ok(wt, lines);
  const dir = path.dirname(wt);
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: 2147483647, host: 'gone' }));
  sweepLaneCheckTemps(path.dirname(dir));
  assert.ok(fs.existsSync(wt));
});

test('end-only failure keeps the completed suite exit code', () => {
  const { r, lines } = check('end-only');
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  assert.equal(r.checks[0].exitCode, 2);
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
  const child = spawn(process.execPath, [path.resolve('components/backlog/lib/heavy-check-run.mjs'), '', '', handoff,
    `"${process.execPath}" check.cjs`, JSON.stringify(options)], {
    cwd, detached: true, env: { ...process.env, HB_TEST_RESULTS: path.join(cwd, 'results.json') }, windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const watcher = fs.watch(cwd, checkReady);
  const recheck = setInterval(checkReady, 250); // Watches can miss a change.
  const stopLooking = () => { watcher.close(); clearInterval(recheck); };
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
