// DH-2738: hb lane lands exactly one unchanged task on the passed checks of its reviewed build, by the single-task
// integration's own rule, and runs the checks for everything else. Fixture evidence only: a stand-in Archon plays the build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { git, task } from './backlog-helpers.mjs';
import { COORD, originMain, verifies } from './integrate-helpers.mjs';
import { ordinaryReuse } from './integrate-tier-reuse-helper.mjs';
import { laneCheck, laneCheckRequest, laneDrop, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';

// No case here exercises heavy-slot admission, so a check runs without waiting for a slot (docs/testing.md).
process.env.HB_HEAVY_CHECKS = '0';

const once = (make) => { let made; return () => (made ??= make()); };
const FULL = 'checks to run: full';
// One reviewed build serves every case: the cases that need no landing drop their lane and put back what they changed.
const built = once(() => ordinaryReuse(null, { integrate: false, second: true }));

// Prepares a lane, hands its first check to `fn`, then removes the lane and restores the build's log, main and the tiers.
function inLane(tasks, { before = () => {}, fn }) {
  const ctx = built(), { p, log, shared } = ctx, tiers = path.join(shared, 'check-tiers.json');
  const saved = { log: fs.readFileSync(log), tiers: fs.readFileSync(tiers), main: originMain(p) };
  try {
    before({ ...ctx, tiersFile: tiers });
    const prep = lanePrep(p.project, tasks);
    assert.equal(prep.ok, true, prep.lines.join('\n'));
    return fn(ctx);
  } finally {
    fs.writeFileSync(log, saved.log);
    fs.writeFileSync(tiers, saved.tiers);
    git(p.remote, 'update-ref', 'refs/heads/main', saved.main);
    if (laneStatus(p.project).lane) laneDrop(p.project);
  }
}

// The landing cases 1 and 2 read: prep, a check as the detached worker asks for it, a repeated check, status and land.
const landing = once(() => {
  const { p, archon, review } = built(), before = archon.checksRun();
  const prep = lanePrep(p.project, ['DH-1']);
  let started = 0;
  const check = laneCheck(p.project, { ...laneCheckRequest(p.project), started: () => { started += 1; } });
  const again = laneCheck(p.project), status = laneStatus(p.project);
  const land = laneLand(p.project, { actor: COORD });
  return { p, review, prep, check, again, status, land, started, ran: archon.checksRun() - before };
});

// The check of `tasks` started the release's check command; the shared rule was asked at most `asked` times.
function runsChecks(t, tasks, before, asked = 1) {
  const said = t.mock.method(console, 'error', () => {});
  inLane(tasks, { before, fn: ({ p, archon }) => {
    const ran = archon.checksRun(), check = laneCheck(p.project);
    assert.equal(check.ok, true, check.lines.join('\n'));
    assert.equal(archon.checksRun(), ran + 1, check.lines.join('\n'));
    assert.ok(check.lines.some((line) => line.startsWith(FULL)), check.lines.join('\n'));
  } });
  const reasons = said.mock.calls.filter((c) => String(c.arguments[0]).includes("the reviewed build's checks run again"));
  said.mock.restore();
  assert.ok(reasons.length <= asked, `${reasons.length} lines name a reason`);
}

test('a moved branch, a second task and a missing log each run the checks', (t) => {
  // Another change landed before prep, so the lane's files are not the reviewed ones.
  runsChecks(t, ['DH-1'], ({ p }) => {
    git(p.project, 'checkout', '-q', '--detach', 'origin/main');
    fs.writeFileSync(path.join(p.project, 'other.txt'), 'landed meanwhile\n');
    git(p.project, 'add', 'other.txt');
    git(p.project, 'commit', '-qm', 'another change');
    git(p.project, 'push', '-q', 'origin', 'HEAD:main');
    git(p.project, 'checkout', '-q', 'main');
  });
  runsChecks(t, ['DH-1', 'DH-2'], undefined, 0);
  runsChecks(t, ['DH-1'], ({ log }) => fs.rmSync(log));
  // A release with an afterFix tier leaves the whole suite to the lane, so the lane does not ask for the build's result.
  runsChecks(t, ['DH-1'], ({ tiersFile }) => {
    const tiers = JSON.parse(fs.readFileSync(tiersFile, 'utf8'));
    fs.writeFileSync(tiersFile, JSON.stringify({ ...tiers, afterFix: { changed: 'node -e 0' } }));
  }, 0);
});

test('land refuses a reused result whose proof is gone', () => {
  inLane(['DH-1'], { fn: ({ p, archon, log }) => {
    const ran = archon.checksRun(), main = originMain(p);
    assert.equal(laneCheck(p.project).reused, true, 'the check did not reuse the build');
    assert.equal(archon.checksRun(), ran);
    fs.rmSync(log);
    assert.throws(() => laneLand(p.project, { actor: COORD }), /build .*; run hb lane check/);
    assert.equal(originMain(p), main);
    assert.equal(task(p.project, ['status', 'DH-1', '--json']).stage, 'VERIFY');
    const check = laneCheck(p.project);
    assert.equal(check.ok && !check.reused, true, check.lines.join('\n'));
    assert.equal(archon.checksRun(), ran + 1, 'the named check did not run in full');
  } });
});

test("a lane of one unchanged task lands on the build's checks", () => {
  const { p, prep, check, again, land, started, ran } = landing();
  assert.equal(ran, 0, 'a check command started');
  assert.deepEqual([prep.ok, check.ok, check.reused, again.reused, land.ok], [true, true, true, true, true], land.lines.join('\n'));
  assert.equal(started, 0, 'a check attempt was announced');
  assert.equal(originMain(p), prep.head);
});

test('check, status and the receipt name the reused build', () => {
  const { p, review, check, again, status } = landing();
  for (const { lines } of [check, again, status]) {
    const named = lines.filter((line) => line.includes(review.run));
    assert.equal(named.length, 1, lines.join('\n'));
    assert.match(named[0], /no check ran/);
    assert.equal(lines.some((line) => line.includes(FULL)), false, lines.join('\n'));
  }
  assert.equal(status.selection.checks, 'reused');
  const [{ checks }] = verifies(p);
  assert.ok(checks.length > 0 && checks.every((c) => c.sourceRun === review.run && c.sourceHead === review.head), JSON.stringify(checks));
});
