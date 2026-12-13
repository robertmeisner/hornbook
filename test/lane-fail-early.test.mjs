import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
import { git } from './backlog-helpers.mjs';
import { sweepLaneCheckTemps } from '../src/clean.mjs';
import { lockDirectory } from '../components/backlog/lib/heavy-checks.mjs';
import { COORD, fixture } from './lane-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';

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
      const fail = ['repeat', 'unconfirmed'].includes(mode) && fs.existsSync('src/dh-2/DH-2.txt');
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
    const watcher = fs.watch(events, () => {
      if (!['repeat', 'unconfirmed'].includes(mode) && fs.readFileSync(events, 'utf8').includes('retry')) finish();
    });
    function finish() {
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
  return { p, r, lines: r.lines.join('\n'), events: fs.existsSync(events) ? fs.readFileSync(events, 'utf8').trim().split('\n') : [] };
}

test('repeat failure stops before the slow file finishes and bisects', () => {
  const { p, r, lines, events } = check('repeat');
  assert.equal(r.ok, false, lines);
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  assert.ok(Number(fs.readFileSync(path.join(p.root, 'events.clock'))) <= 15, events.join(' '));
  assert.deepEqual(events, ['failure', 'retry', 'stopped', 'retry', 'retry', 'retry']);
});

test('recovery retries once before completion', () => {
  const { r, lines, events } = check('recover');
  assert.ok(r.ok, lines);
  assert.match(lines, /load-sensitive: app.mjs/);
  assert.deepEqual(events, ['failure', 'retry', '60']);
});

test('interruption cannot land or reuse a pass', () => {
  const { p, r, lines, events } = check('interrupt');
  assert.deepEqual(events, ['failure', 'retry', '60']);
  assert.deepEqual(r.checks[0].reruns.map(x => x.outcome), ['passed']);
  assert.equal(r.ok, false, lines);
  assert.ok(r.checks.every(c => c.exitCode !== 0));
  assert.throws(() => laneLand(p.project, { actor: COORD }), /the checks did not pass/);
  assert.equal(laneCheck(p.project).ok, false);
});

test('missing retry evidence neither cancels the command nor confirms a suspect', () => {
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

test('the real runner drains a registered detached child before the first bisect checkout', () => {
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
        const deadline = setTimeout(done, 10000);
        function done() { watcher.close(); clearTimeout(deadline); resolve(); }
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

test('unconfirmed cleanup keeps custody and survives a later sweep without bisect', t => {
  const prior = process.env.HB_HEAVY_CHECKS;
  process.env.HB_HEAVY_CHECKS = '1';
  t.after(() => { process.env.HB_HEAVY_CHECKS = prior; });
  const { r, lines, events } = check('unconfirmed');
  assert.equal(r.ok, false, lines);
  assert.deepEqual(events, ['failure', 'retry']);
  assert.ok(fs.existsSync(path.join(lockDirectory(), 'slot-1.lock')), lines);
  const wt = lines.match(/cleanup unconfirmed; worktree retained at (.+)/)?.[1];
  assert.ok(wt, lines);
  const dir = path.dirname(wt);
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: 2147483647, host: 'gone' }));
  sweepLaneCheckTemps(path.dirname(dir));
  assert.ok(fs.existsSync(wt));
});
