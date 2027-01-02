// DH-2970: with pump.landAfterYes a task lands only after its coordinator's yes to its reviewed commit. A real ledger, on a
// normal remote and on a private workflow route, holds the yes; the pump reads it through its own facts, while the runs and
// the lane commands are fakes and the pump's time is injected.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { brief, briefText } from '../src/brief.mjs';
import { statePath } from '../src/names.mjs';
import { projectIo, pumpCycle } from '../src/pump.mjs';
import { advance, git, makeReady, run, setup, sharedSnapshot, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { PRIVATE, privateRoute } from './private-route-fixture.mjs';

process.env.HB_FETCH_WINDOW = '0';

const COORD = 'claude:coord';
const MINUTE = 60000;

// DH-1 and DH-2 reviewed (VERIFY), DH-3 still in review.
const board = () => sharedSnapshot('landing yes board', () => {
  const p = setup(3);
  fs.writeFileSync(path.join(p.project, 'harness.json'), `${JSON.stringify({ name: 'fixture', pump: { landAfterYes: true } }, null, 2)}\n`);
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'fixture');
  git(p.project, 'push', '-q', 'origin', 'main');
  for (const id of ['DH-1', 'DH-2', 'DH-3']) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: 'codex:w1' });
    advance(p.project, id, id === 'DH-3' ? 'REVIEW' : 'VERIFY');
  }
  git(p.project, 'checkout', '-q', 'main');
  return p;
});
// The private route fetches its ledger and its task files, as any command of a real project has done before.
const onPrivate = () => { const p = { ...privateRoute(board()), alias: PRIVATE }; task(p.project, ['init']); return p; };
const ROUTES = { 'a normal remote': () => ({ ...board(), alias: 'origin' }), 'a private workflow route': onPrivate };
const onEach = (name, fn) => { for (const [route, make] of Object.entries(ROUTES)) test(`${name} (${route})`, () => fn(make())); };

const status = (p, id) => task(p.project, ['status', id, '--json']);
const tip = (p) => git(p.project, 'ls-remote', p.alias, 'refs/heads/hb/backlog').split('\t')[0];
const headOf = (p, id) => git(p.project, 'ls-remote', p.alias, `refs/heads/hb/task/${id}`).split('\t')[0];
const review = (p, id) => task(p.project, ['record', id, 'review', '--file', writeJsonFile(tmp(), 'r.json', { base: status(p, id).batchBaseline, head: headOf(p, id), findings: [] })], { as: 'claude:reviewer' });
const yes = (p, named, as = COORD) => run(p.project, ['land-yes', ...named], { as });
const given = (p, id) => status(p, id).landYes ?? null;
const back = (id, reason = 'a measurement raised a doubt') => [id, '--take-back', '--reason', reason];
const accepted = (r) => assert.equal(r.status, 0, r.stderr);
const refused = (p, named, as, pattern) => {
  const before = tip(p);
  const r = yes(p, named, as);
  assert.notEqual(r.status, 0);
  assert.match(`${r.stderr}${r.stdout}`, pattern);
  assert.equal(tip(p), before);
};

onEach('a yes counts for the reviewed commit it names and for no later one, and until it is taken back', async (p) => {
  const [one, two] = [headOf(p, 'DH-1'), headOf(p, 'DH-2')];
  accepted(yes(p, [`DH-1@${one}`, `DH-2@${two.slice(0, 12)}`]));
  const { at, ...said } = given(p, 'DH-1');
  assert.deepEqual(said, { commit: one, by: COORD });
  assert.ok(Date.parse(at));
  assert.equal(given(p, 'DH-2').commit, two);
  const rows = task(p.project, ['list', '--json']).tasks;
  assert.deepEqual(rows.map((r) => [r.id, r.reviewedHead, r.landYes?.commit]), [['DH-1', one, one], ['DH-2', two, two], ['DH-3', undefined, undefined]]);
  // Taken back, the task waits for a yes again, for the pump too, until it is given again.
  const b = pumpOf(p);
  await b.cycle(0, { last: true });
  accepted(yes(p, back('DH-1')));
  assert.deepEqual([given(p, 'DH-1'), given(p, 'DH-2').commit], [null, two]);
  // DH-3170: the list says so too, only for a task whose yes to its reviewed commit was taken back.
  const taken = task(p.project, ['list', '--json']).tasks.map((r) => r.landYesTakenBack);
  assert.ok(Date.parse(taken[0]?.at), JSON.stringify(taken));
  assert.deepEqual(taken, [{ commit: one, by: COORD, at: taken[0].at, reason: 'a measurement raised a doubt' }, null, undefined]);
  await b.cycle(1, { last: true });
  assert.ok(b.lines.some((l) => l.startsWith('NEEDS COORDINATOR:') && l.includes(`hb task land-yes DH-1@${one} --as ${COORD}`)), b.lines.join('\n'));
  accepted(yes(p, [`DH-1@${one}`]));
  assert.equal(task(p.project, ['list', '--json']).tasks[0].landYesTakenBack, null);
  await b.cycle(2, { last: true });
  assert.deepEqual(b.landed, [['DH-1', 'DH-2'], ['DH-2'], ['DH-1', 'DH-2']]);
  // A new commit goes through its own review, and its landing waits for a yes of its own.
  git(p.project, 'checkout', '-q', '--detach', one);
  fs.appendFileSync(path.join(p.project, 'src/dh-1/DH-1.txt'), 'more\n');
  git(p.project, 'commit', '-qam', 'more work on DH-1');
  git(p.project, 'push', '-q', p.alias, 'HEAD:refs/heads/hb/task/DH-1');
  git(p.project, 'checkout', '-q', 'main');
  review(p, 'DH-1');
  assert.deepEqual([status(p, 'DH-1').stage, given(p, 'DH-1'), given(p, 'DH-2').commit], ['VERIFY', null, two]);
  refused(p, [`DH-1@${one}`], COORD, /DH-1: .* is not its reviewed commit/);
});

onEach('a yes is refused as a whole for a wrong actor, commit or stage, and a take-back that could not count too; a recorded delegate of the coordinator may give and take back', (p) => {
  const [one, two] = [headOf(p, 'DH-1'), headOf(p, 'DH-2')];
  refused(p, [`DH-1@${one}`], 'codex:w1', /DH-1: codex:w1 may not/);
  refused(p, [`DH-1@${one}`], 'human:robert', /DH-1: human:robert may not/);
  refused(p, [`DH-1@${one}`, `DH-2@${one}`], COORD, /DH-2: .* is not its reviewed commit/);
  refused(p, [`DH-1@${one}`, `DH-3@${headOf(p, 'DH-3')}`], COORD, /DH-3: it is REVIEW, not VERIFY/);
  refused(p, ['DH-1'], COORD, /usage: land-yes/);
  assert.equal(given(p, 'DH-1'), null);
  // Only a person who holds the role can delegate it, so DH-2 first gets one as its coordinator.
  const file = taskPath(p.project, 'DH-2');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^coordinator:.*$/m, 'coordinator: human:lead'));
  task(p.project, ['save', 'DH-2', '--channel', 'chat: a person coordinates it'], { as: 'human:robert' });
  task(p.project, ['delegate', 'DH-2', '--role', 'coordinator', '--delegate', 'claude:deputy', '--channel', 'chat: say the yes for me'], { as: 'human:lead' });
  refused(p, [`DH-1@${one}`, `DH-2@${two}`], 'claude:deputy', /DH-1: claude:deputy may not/);
  accepted(yes(p, [`DH-2@${two}`], 'claude:deputy'));
  assert.equal(given(p, 'DH-2').by, 'claude:deputy');
  accepted(yes(p, back('DH-2'), 'claude:deputy'));
  assert.equal(given(p, 'DH-2'), null);

  refused(p, back('DH-2'), 'claude:deputy', /DH-2: there is no yes to its reviewed commit/);
  refused(p, back('DH-1'), COORD, /DH-1: there is no yes to its reviewed commit/);
  refused(p, back('DH-3'), COORD, /DH-3: it is REVIEW, not VERIFY/);
  accepted(yes(p, [`DH-1@${one}`]));
  refused(p, back('DH-1'), 'codex:w1', /DH-1: codex:w1 may not/);
  refused(p, ['DH-1', '--take-back'], COORD, /--reason "<why>"/);
  refused(p, back('DH-1', ' '), COORD, /--reason "<why>"/);
  refused(p, [`DH-1@${one}`, '--reason', 'a doubt'], COORD, /--take-back/);
  const lane = statePath(p.project, 'integration/lane/current.json');
  fs.mkdirSync(path.dirname(lane), { recursive: true });
  fs.writeFileSync(lane, JSON.stringify({ id: 'lane-1', preparedBy: 'pump', steps: [{ task: 'DH-1', reviewedHead: one }], pushed: 'f'.repeat(40) }));
  refused(p, back('DH-1'), COORD, /DH-1: lane lane-1 .*pushed/);
  fs.rmSync(lane);
  task(p.project, ['pause', 'DH-1', '--reason', 'hold it'], { as: COORD });
  refused(p, back('DH-1'), COORD, /DH-1: it is paused/);
});

onEach('hb brief lists the tasks that wait for a yes with the command that gives it, only while the setting is on', (p) => {
  const text = () => briefText(brief(p.project, { fetch: false, archon: { runs: () => ({ runs: [] }), get: () => ({}) }, as: COORD }));
  const [one, two] = [headOf(p, 'DH-1'), headOf(p, 'DH-2')];
  assert.ok(text().includes(`hb task land-yes DH-1@${one} DH-2@${two} --as ${COORD}`), text());
  accepted(yes(p, [`DH-1@${one}`]));
  assert.ok(text().includes(`hb task land-yes DH-2@${two} --as ${COORD}`), text());
  accepted(yes(p, back('DH-1')));
  assert.ok(text().includes(`hb task land-yes DH-1@${one} DH-2@${two} --as ${COORD}`), text());
  // Without the setting there is no list; the next step and its task row name the command, for the yes that was taken back (DH-3193).
  setting(p, undefined);
  const named = () => text().split('\n').filter((l) => l.includes('land-yes'));
  assert.equal(named().length, 2, text());
  assert.match(named()[1], /a measurement raised a doubt.*hb task land-yes DH-1@/);
  assert.match(named()[0], new RegExp(`^  next, for DH-1: .*hb task land-yes DH-1@${one} --as ${COORD}; DH-2 can land: .*hb lane prep DH-2,`));
  accepted(yes(p, [`DH-1@${one}`]));
  assert.deepEqual(named(), []);
});

function setting(p, landAfterYes) {
  const file = path.join(p.project, 'harness.json');
  const { pump, ...rest } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...rest, ...(landAfterYes !== undefined && { pump: { ...pump, landAfterYes } }) }));
}

// The pump of `p` at minutes after now, with the project's own facts about its tasks and setting.
function pumpOf(p) {
  const real = projectIo(p.project, COORD);
  const b = { runs: [], preps: [], lines: [], landed: [], start: Date.now() };
  let current = null;
  const io = {
    ...Object.fromEntries(['roles', 'status', 'verifying', 'landingTasks', 'landAfterYes'].flatMap((k) => (real[k] ? [[k, real[k]]] : []))),
    runs: () => b.runs,
    recorded: () => new Map(),
    brief: () => ({ claims: [], next: [], delegations: [], settings: { pumpConfirm: { value: true, source: 'default' } }, decisions: [] }),
    refining: () => [],
    propose: () => ({ ids: [], free: 0 }),
    launches: () => ({ tasks: [], unnamed: [] }),
    landings: () => [{ id: 'lane-old', steps: [{ task: 'DH-90' }], landedSteps: 1, outcome: 'landed', closed: new Date(b.start - 90 * MINUTE).toISOString(),
      result: { records: [], timing: { runningAt: new Date(b.start - 120 * MINUTE).toISOString(), finishedAt: new Date(b.start - 100 * MINUTE).toISOString() } } }],
    lane(sub, tasks) {
      if (sub === 'status') return { lane: null, steps: [] };
      if (sub === 'prep') { b.preps.push(tasks); current = tasks.map((id) => ({ task: id, reviewedHead: b.prepHead?.(id) ?? headOf(p, id) })); return { ok: true, steps: current }; }
      if (sub === 'check') return { ok: true, lines: [] };
      if (sub === 'drop') { current = null; return { ok: true, lines: [] }; }
      if (sub === 'land') { b.landed.push(current.map((s) => s.task)); return { ok: true, tasks: current.map((s) => s.task), integration: 'main', integrated: 'f'.repeat(40), lines: [] }; }
      throw new Error(`unexpected lane command ${sub}`);
    },
  };
  const memo = { said: new Set(), tried: new Set() };
  b.cycle = async (minutes = 0, over = {}) => { await (await pumpCycle({ actor: COORD, builds: 0, grooms: 0, land: true, io, memo, now: b.start + minutes * MINUTE, say: (l) => b.lines.push(l), ...over })).landing; };
  return b;
}

onEach('two tasks with a yes wait for one in review; its yes comes in time and all three land together', async (p) => {
  const b = pumpOf(p);
  accepted(yes(p, [`DH-1@${headOf(p, 'DH-1')}`, `DH-2@${headOf(p, 'DH-2')}`]));
  b.runs = [{ id: 'run-3', workflow: 'hornbook-task', task: 'DH-3', subject: null, status: 'running', stale: false, live: true, step: 'review-r1', started: b.start, ended: 0 }];
  await b.cycle(0);
  assert.deepEqual(b.landed, []);
  // Its review ended and only its yes is missing: it is still close, and the log asks for the yes.
  b.runs = [];
  review(p, 'DH-3');
  await b.cycle(5);
  assert.deepEqual(b.landed, []);
  assert.ok(b.lines.some((l) => l.startsWith('NEEDS COORDINATOR:') && l.includes(`hb task land-yes DH-3@${headOf(p, 'DH-3')} --as ${COORD}`)), b.lines.join('\n'));
  accepted(yes(p, [`DH-3@${headOf(p, 'DH-3')}`]));
  await b.cycle(6);
  assert.deepEqual(b.landed, [['DH-1', 'DH-2', 'DH-3']]);
});

onEach('a task without a yes stays out and the others land once the wait is over', async (p) => {
  // Reviewed now: the shared board may be older than the last check took, and a yes that late is waited for no longer.
  review(p, 'DH-1');
  const b = pumpOf(p);
  accepted(yes(p, [`DH-2@${headOf(p, 'DH-2')}`]));
  await b.cycle(0);
  assert.deepEqual(b.landed, []);
  await b.cycle(25);
  assert.deepEqual(b.landed, [['DH-2']]);
});

onEach('a setting that is neither true nor false lands nothing and says so; false and none need no yes', async (p) => {
  const b = pumpOf(p);
  setting(p, 'yes');
  await b.cycle(0, { last: true });
  await b.cycle(1, { last: true });
  assert.deepEqual(b.preps, []);
  assert.equal(b.lines.filter((l) => /pump\.landAfterYes in \S+ is "yes", not true or false/.test(l)).length, 1, b.lines.join('\n'));
  setting(p, false);
  await b.cycle(2, { last: true });
  setting(p, undefined);
  await b.cycle(3, { last: true });
  assert.deepEqual(b.landed, [['DH-1', 'DH-2'], ['DH-1', 'DH-2']]);
});

test('a reviewed commit that changed while the lane was prepared does not land on the yes to the earlier one', async () => {
  const p = ROUTES['a normal remote']();
  const b = pumpOf(p);
  accepted(yes(p, [`DH-1@${headOf(p, 'DH-1')}`, `DH-2@${headOf(p, 'DH-2')}`]));
  b.prepHead = (id) => (id === 'DH-2' ? 'e'.repeat(40) : null);
  await b.cycle(0, { last: true });
  assert.deepEqual([b.preps, b.landed], [[['DH-1', 'DH-2']], []]);
});
