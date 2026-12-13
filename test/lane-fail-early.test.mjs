import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep } from '../src/lane.mjs';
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
    if (process.argv[2]) {
      if (process.argv[2] !== id) process.exit(2);
      const fail = mode === 'repeat' && fs.existsSync('src/dh-2/DH-2.txt');
      fs.writeFileSync(result, report(fail ? 'failed' : 'passed'));
      log('retry');
      process.exit(fail ? 1 : 0);
    }
    if (mode === 'no-list') process.exit(1);
    // Virtual suite clock advances to 60 s on completion, held by a retry rendezvous.
    log('failure');
    const watcher = fs.watch(events, () => {
      if (mode !== 'repeat' && fs.readFileSync(events, 'utf8').includes('retry')) finish();
    });
    function finish() {
      log('60');
      if (mode === 'interrupt') process.kill(process.pid, 'SIGTERM');
      else fs.writeFileSync(result, report('failed'));
      process.exit(1);
    }
    setTimeout(finish, 2000);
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
  const { r, lines, events } = check('repeat');
  assert.equal(r.ok, false, lines);
  assert.match(lines, /bisected: app.mjs .*DH-2/);
  assert.ok((events.includes('60') ? 60 : 0) <= 15, events.join(' '));
  assert.deepEqual(events, ['failure', 'retry', 'retry', 'retry', 'retry']);
});

test('recovery retries once before completion', () => {
  const { r, lines, events } = check('recover');
  assert.ok(r.ok, lines);
  assert.match(lines, /load-sensitive: app.mjs/);
  assert.deepEqual(events, ['failure', 'retry', '60']);
});

test('interruption cannot land or reuse a pass', () => {
  const { p, r, lines } = check('interrupt');
  assert.equal(r.ok, false, lines);
  assert.ok(r.checks.every(c => c.exitCode !== 0));
  assert.throws(() => laneLand(p.project, { actor: COORD }), /the checks did not pass/);
  assert.equal(laneCheck(p.project).ok, false);
});

test('no-list failure keeps split advice', () => {
  const { r, lines, events } = check('no-list');
  assert.equal(r.ok, false);
  assert.match(lines, /next: hb lane split \(keeps the first half/);
  assert.deepEqual(events, []);
});
