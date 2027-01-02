// An ordinary pump lane that cannot land any more, or has already landed.
import assert from 'node:assert/strict';
import test from 'node:test';
import { laneCheck, laneDrop, laneIdentity, laneLand, lanePrep, laneRefresh, laneStatus } from '../src/lane.mjs';
import { pumpCycle } from '../src/pump.mjs';
import { commitOnTaskBranch, git, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { COORD, fixture, message, originMain, receipts } from './lane-fixture.mjs';

const tasks = ['DH-1', 'DH-2'];
for (const sent of [true, false]) test(`a pump lane names the drop after a task is ${sent ? 'sent back' : 'reviewed again'}`, () => {
  const p = fixture(), { project } = p, before = originMain(p);
  assert.ok(lanePrep(project, tasks, { byPump: true }).ok);
  assert.ok(laneCheck(project).ok);
  if (sent) {
    task(project, ['reject', 'DH-1', '--to', 'IMPLEMENTING', '--reason', 'one more change', '--channel', 'chat: send it back'], { as: 'human:robert' });
  } else {
    const head = commitOnTaskBranch(project, 'DH-1', 'src/dh-1/later.txt');
    const base = task(project, ['status', 'DH-1', '--json']).batchBaseline;
    task(project, ['record', 'DH-1', 'review', '--file', writeJsonFile(tmp(), 'r.json', { base, head, findings: [] })], { as: 'claude:reviewer' });
    git(project, 'checkout', '-q', 'main');
  }
  const status = laneStatus(project).lines.join('\n'), refused = message(() => laneLand(project, { actor: COORD }));
  assert.equal(originMain(p), before);
  assert.doesNotMatch(status, /next: hb lane land/);
  for (const line of [status, refused]) assert.match(line, /DH-1.*hb lane drop|hb lane drop.*DH-1/);
});

for (const contained of [false, true]) test(`a refusal after the receipts leaves the ${contained ? 'contained' : 'pushed'} lane and the error for its coordinator`, async () => {
  const p = fixture(), { project } = p, calls = [], lines = [];
  if (contained) {
    git(project, 'fetch', '-q', 'origin');
    git(project, 'checkout', '-q', 'main');
    for (const id of tasks) git(project, 'merge', '-q', '--no-ff', '-m', `merge ${id}`, `origin/hb/task/${id}`);
    git(project, 'push', '-q', 'origin', 'main');
  }
  let requests;
  const read = () => task(project, ['list', '--json']).tasks.filter((r) => r.stage === 'VERIFY');
  const io = {
    max: () => 0, runs: () => [], recorded: () => new Map(), refining: () => [], propose: () => ({ ids: [], free: 0 }), launches: () => ({ tasks: [], unnamed: [] }), holds: () => [],
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true } }, decisions: [] }),
    roles: () => ({ coordinator: COORD, po: COORD }), status: (id) => task(project, ['status', id, '--json']),
    verifying: read, landings: () => [], landAfterYes: () => false, activeRelease: () => 'test',
    requests: (list) => { requests = list.open; },
    lane: async (sub, ids) => {
      calls.push(sub);
      if (sub === 'status') return laneStatus(project);
      if (sub === 'prep') return lanePrep(project, ids, { byPump: true });
      if (sub === 'check') return laneCheck(project);
      if (sub === 'drop') return laneDrop(project);
      if (sub === 'land') return laneLand(project, { actor: COORD });
      throw new Error(`unexpected lane command ${sub}`);
    },
  };
  process.env.HB_TEST_LANE_FAIL = 'after-receipts';
  try {
    const memo = { said: new Set(), tried: new Set() };
    for (let i = 0; i < 2; i++) await (await pumpCycle({ actor: COORD, builds: 0, grooms: 0, land: true, io, memo, say: (line) => lines.push(line) })).landing;
  } finally { delete process.env.HB_TEST_LANE_FAIL; }
  const current = laneStatus(project), log = lines.join('\n');
  for (const id of tasks) assert.equal(receipts(p, id, 'verify')[0]?.integrated, originMain(p), log);
  assert.ok(current.lane && (contained ? current.hasReceipts : current.pushed) && !current.recorded, log);
  assert.deepEqual(calls.slice(calls.indexOf('land')), ['land', 'status', 'status'], log);
  assert.ok(requests.some((r) => r.text.includes('stopped by HB_TEST_LANE_FAIL')), log);
  assert.doesNotMatch(log, /dropped/);
});

test('a changed pump lane is refused inside the lock on land, refresh and drop', () => {
  const p = fixture(), { project } = p, before = originMain(p);
  assert.ok(lanePrep(project, tasks, { byPump: true }).ok);
  assert.ok(laneCheck(project).ok);
  const current = laneStatus(project);
  process.env.HB_PUMP_EXPECT_LANE = laneIdentity({ ...current, steps: current.steps.slice(0, 1) });
  try {
    for (const attempt of [() => laneLand(project, { actor: COORD }), () => laneRefresh(project), () => laneDrop(project)]) {
      assert.throws(attempt, /lane changed/);
    }
    assert.equal(originMain(p), before);
    assert.ok(laneStatus(project).lane);
    process.env.HB_PUMP_EXPECT_LANE = laneIdentity(current);
    assert.ok(laneLand(project, { actor: COORD }).ok);
  } finally { delete process.env.HB_PUMP_EXPECT_LANE; }
});
