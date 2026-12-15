// DH-1775: hb ui's read-only Pipeline view. The view's route is called in-process on a fixture project folder under
// TEST_TMP with a stubbed task-list read and lane state files written into its state folder; the page clock is fixed.
// No server, network, git, task script or Archon.
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { statePath } from '../src/names.mjs';
import { laneStatus } from '../src/lane.mjs';
import { HELP_VIEW } from '../src/ui-help.mjs';
import { PIPELINE_VIEW } from '../src/ui-pipeline.mjs';
import { REGISTERED } from '../src/ui-views.mjs';

const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const ago = (hours) => new Date(NOW - hours * 3600_000).toISOString();
let n = 0;

// A project folder of its own with `lane` as the open lane's state and `closed` as closed lanes' records.
function fixture({ lane = null, closed = [] } = {}) {
  const dir = path.join(TEST_TMP, `project-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const write = (rel, value) => { const f = statePath(dir, 'integration', 'lane', ...rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(value)); };
  if (lane) write(['current.json'], lane);
  closed.forEach((l, i) => write([`closed-${i}`, 'lane.json'], l));
  return dir;
}

const project = (dir) => ({ key: 'shop', name: 'shop', ledger: 'abc', dir });
const render = (dir, tasks, read = async (_, [command]) => command === 'list' ? { tasks } : { history: [], findings: [] }) => PIPELINE_VIEW.route({ project: project(dir), parts: ['p', 'shop', 'pipeline'], query: new URLSearchParams(), ctx: { now: NOW }, read });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const panel = (body, title) => {
  const found = body.split(/(?=<section class="panel pl-panel">)/).find((s) => s.includes(`<h2>${title}</h2>`));
  assert.ok(found, `the page has the ${title} panel`);
  // DH-1881: every panel is the shared panel.
  assert.ok(found.startsWith('<section class="panel'), `the ${title} panel is the shared panel`);
  return found.trim();
};
const task = (id, stage, priority = null) => ({ id, title: `Title ${id}`, stage, priority });
const sha = (c) => c.repeat(40);

// One step whose patch is the reviewed one, one whose patch differs, one conflict on a.mjs and a passed check.
const openLane = (extra = {}) => ({
  v: 1, id: 'lane-1', integration: 'main', remote: 'origin', base: sha('b'), worktree: path.join(TEST_TMP, 'lane-worktree'), at: ago(3), pushed: null,
  steps: [{ task: 'DH-1', base: sha('b'), reviewedHead: sha('c'), merge: sha('1'), how: 'merged', samePatch: true },
    { task: 'DH-2', base: sha('1'), reviewedHead: sha('d'), merge: sha('2'), how: 'merged', samePatch: false }],
  conflicts: [{ task: 'DH-3', files: ['a.mjs'], record: 'hand-off.md', at: ago(2) }],
  result: { head: sha('2'), at: ago(1), checks: { unit: 'npm test' }, records: [{ id: 'unit', exitCode: 0 }] },
  ...extra,
});

test('stages', async () => {
  const counts = { IDEA: 2, REFINING: 1, READY: 3, IMPLEMENTING: 3, REVIEW: 1, VERIFY: 2, ACCEPTANCE: 0, DONE: 5, CLOSED: 1 };
  const tasks = Object.entries(counts).flatMap(([stage, k]) => Array.from({ length: k }, (_, i) => task(`${stage}-${i + 1}`, stage)));
  const body = await render(fixture(), tasks);
  const stages = panel(body, 'Stages');
  // DH-1886: the shared stage strip, IDEA to ACCEPTANCE; Pipeline's DONE block went.
  const blocks = [...stages.matchAll(/<li data-stage="([A-Z]+)"[^>]*>([\s\S]*?)<\/li>/g)].map(([, stage, inner]) => ({ stage, inner }));
  assert.deepEqual(blocks.map((b) => b.stage), ['IDEA', 'REFINING', 'READY', 'IMPLEMENTING', 'REVIEW', 'VERIFY', 'ACCEPTANCE'], 'one tile per open stage, no DONE or CLOSED');
  for (const b of blocks) assert.match(b.inner, new RegExp(`<span class="strip-count">${counts[b.stage]}</span>`), `${b.stage} shows its count`);
  // With no history READY and IMPLEMENTING each hold 3 waiting tasks none of which moved on: the later stage piles up;
  // DONE holds more but is no open stage.
  assert.deepEqual(blocks.filter((b) => b.inner.includes('piles up here')).map((b) => b.stage), ['IMPLEMENTING'], 'the one stage where work waits longest');
  assert.equal(body.split('piles up here').length - 1, 1, 'said once');
});

test('open lane', async () => {
  const dir = fixture({ lane: openLane() });
  const body = await render(dir, [task('DH-1', 'VERIFY'), task('DH-2', 'VERIFY'), task('DH-3', 'VERIFY')]);
  const lane = panel(body, 'Open lane');
  const node = (id) => text(/<li class="pl-node[^"]*">[\s\S]*?<\/li>/g[Symbol.match](lane).find((li) => li.includes(`/p/shop/task/${id}"`)) ?? '');
  assert.match(node('DH-1'), /DH-1 merged cleanly/);
  assert.match(node('DH-2'), /DH-2 patch differs, land needs its recheck/);
  assert.match(node('DH-3'), /DH-3 left out, conflict on a\.mjs/);
  const track = /<ol class="pl-track"[^>]*>([\s\S]*?)<\/ol>/.exec(lane)?.[1] ?? '';
  assert.ok(track.indexOf('task/DH-1"') >= 0 && track.indexOf('task/DH-1"') < track.indexOf('task/DH-2"'), 'the steps sit on one track in lane order');
  assert.ok(!track.includes('task/DH-3"'), 'the task left out is drawn off the track');
  const { checks, next } = laneStatus(dir);
  assert.equal(checks, 'passed');
  assert.match(text(lane), /Landing Checks passed · 1 h 00 min What to do The coordinator lands/);
  assert.ok(lane.includes(`<time class="ticking" datetime="${ago(1)}" title="10 Dec 2026, 11:00 UTC">1 h 00 min</time>`));
  assert.ok(lane.includes(`<code>${next.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</code>`), `the next step as hb lane status words it: ${next}`);
});

for (const live of [true, false]) {
  test(live ? 'running checks need no action' : 'stopped checks need a retry', async () => {
    const checking = { head: sha('2'), at: ago(1), pid: live ? process.ppid : process.pid, identity: null };
    const dir = fixture({ lane: openLane({ result: null, checking }) });
    const lane = panel(await render(dir, []), 'Open lane');
    assert.match(text(lane), live
      ? /Landing Checks running · 1 h 00 min What to do Nothing to do\.$/
      : /Landing Checks stopped without a result · 1 h 00 min What to do The coordinator reruns the checks\. hb lane check$/);
    assert.doesNotMatch(lane, /pid |checking,|interrupted,/);
    assert.ok(lane.includes(`<time class="ticking" datetime="${checking.at}"`));
  });
}

for (const partial of [null, { at: ago(2), left: [{ task: 'DH-2' }] }]) {
  for (const status of ['running', 'stopped without a result', 'failed']) {
    test(`${partial ? 'partly recorded' : 'pushed'} lane with checks ${status}`, async () => {
      const lane = openLane({ pushed: sha('2'), partial });
      if (status === 'failed') {
        lane.result.onOrigin = true;
        lane.result.records[0].exitCode = 1;
      } else {
        lane.result.at = ago(3);
        lane.checking = { head: lane.pushed, at: ago(1), pid: status === 'running' ? process.ppid : process.pid, identity: null };
      }
      const html = panel(await render(fixture({ lane }), []), 'Open lane');
      assert.ok(text(html).includes(`Landing Checks ${status} · 1 h 00 min What to do`));
      assert.ok(html.includes(`<time class="ticking" datetime="${ago(1)}"`));
      assert.doesNotMatch(html, /hb lane land|pid /);
      if (status === 'running') assert.match(text(html), /Nothing to do\.$/);
      else assert.match(html, /The coordinator [^<]+<br><code>hb lane check<\/code>/);
    });
  }
}

test('failed checks show the split command below the advice', async () => {
  const lane = openLane();
  lane.result.records[0].exitCode = 1;
  const html = panel(await render(fixture({ lane }), []), 'Open lane');
  assert.match(text(html), /Landing Checks failed · 1 h 00 min What to do The coordinator splits/);
  assert.match(html, /<code>hb lane split \[&lt;task&gt;\.\.\.\]<\/code>/);
});

test('only a recorded code recheck of this merge satisfies the lane label', async () => {
  const lane = openLane();
  const step = lane.steps[1];
  lane.steps.push({ ...step, task: 'DH-4', merge: sha('4') }, { ...step, task: 'DH-5', merge: sha('5') });
  const calls = [];
  const body = await render(fixture({ lane }), [], async (_, args) => {
    const [command, id] = args;
    if (command === 'list') return { tasks: [] };
    calls.push(args);
    if (command === 'findings') return { findings: [] };
    return { history: id === 'DH-5' ? [] : [{ type: 'recheck', subject: 'code', head: step.merge, receipt: 'review.json' }] };
  });
  const track = text(panel(body, 'Open lane'));
  assert.match(track, /DH-2 patch differs, recheck recorded/);
  for (const id of ['DH-4', 'DH-5']) assert.ok(track.includes(id + ' patch differs, land needs its recheck'));
  // DH-2196: besides the review reads, the stage strip's one read of the whole ledger history.
  const ledger = calls.filter((args) => args[1] === '--ref');
  assert.deepEqual(ledger, [['history', '--ref', 'abc', '--no-fetch']], 'one ledger history read for the stage strip');
  const reviews = calls.filter((args) => args[1] !== '--ref');
  assert.ok(reviews.every((args) => args[1] !== 'DH-1'), 'no read for a clean merge');
  for (const args of reviews) assert.deepEqual(args, [args[0], args[1], ...(args[0] === 'findings' ? ['--subject', 'code'] : []), '--ref', 'abc', '--no-fetch']);
});

test('the lane shows open findings for the merge and distinguishes unreadable history', async () => {
  const lane = openLane();
  lane.steps.push({ ...lane.steps[1], task: 'DH-4', merge: sha('4') });
  const body = await render(fixture({ lane }), [], async (_, [command, id]) => {
    if (command === 'list') return { tasks: [] };
    if (id === 'DH-4') throw new Error('unavailable');
    if (command === 'history') return { history: [{ type: 'recheck', subject: 'code', head: sha('2'), receipt: 'merge.json' }] };
    return { findings: [{ receipt: 'merge.json', finding: 'F1' }, { receipt: 'other.json', finding: 'F2' }] };
  });
  const track = text(panel(body, 'Open lane'));
  assert.match(track, /DH-2 patch differs, recheck recorded, 1 open finding\b/);
  assert.match(track, /DH-4 patch differs, recheck status unknown/);
});

test('verify groups', async () => {
  const lane = openLane({ steps: [{ task: 'DH-15', base: sha('b'), reviewedHead: sha('c'), merge: sha('1'), how: 'merged', samePatch: true }], conflicts: [], result: null });
  // A dropped lane that held steps still counts: every closed lane's record does, whatever its outcome.
  const closed = [{ id: 'old', outcome: 'dropped', steps: [{ task: 'DH-9' }], closed: ago(1), conflicts: [
    { task: 'DH-11', files: ['x.mjs'], at: ago(1) }, { task: 'DH-12', files: ['x.mjs', 'y.mjs'], at: ago(1) },
    { task: 'DH-13', files: ['z.mjs'], at: ago(1) }, { task: 'DH-14', files: ['w.mjs'], at: ago(25) }] }];
  const tasks = [task('DH-11', 'VERIFY', 'medium'), task('DH-12', 'VERIFY', 'high'), task('DH-13', 'VERIFY'), task('DH-14', 'VERIFY'), task('DH-15', 'VERIFY'), task('DH-16', 'REVIEW')];
  const body = await render(fixture({ lane, closed }), tasks);
  const verify = panel(body, 'Waiting at VERIFY');
  const ready = /<div class="pl-ready">([\s\S]*?)<\/div>/.exec(verify)?.[1] ?? '';
  assert.match(ready, /Ready for the next lane/);
  assert.deepEqual([...ready.matchAll(/task\/(DH-\d+)"/g)].map((m) => m[1]), ['DH-14'], 'D only: its conflict is 25 hours old');
  // DH-1887: each waiting task reads as its id link and its title.
  assert.match(text(ready), /DH-14 Title DH-14/, 'a ready task shows its title after its id');
  const groups = [...verify.matchAll(/<article class="pl-group">([\s\S]*?)<\/article>/g)].map((m) => m[1]);
  assert.equal(groups.length, 2);
  const ab = groups.find((g) => g.includes('task/DH-11"'));
  assert.deepEqual([...ab.matchAll(/task\/(DH-\d+)"/g)].map((m) => m[1]), ['DH-12', 'DH-11'], 'A and B, the higher priority first');
  assert.match(text(ab), /Files: x\.mjs y\.mjs/);
  assert.match(text(ab), /DH-12 repair first/, 'B is marked to repair first');
  assert.equal(ab.split('repair first').length - 1, 1, 'one task is marked');
  assert.ok(ab.includes(`datetime="${ago(1)}"`), 'with the time each was left out');
  // DH-1887: a member is its id, its title and a muted `<priority> · left out <age> ago`; the age is the board's form in a
  // time element whose hover is the exact UTC time, and the line names no file: the Files line lists them once.
  const members = [...ab.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => m[1]);
  assert.deepEqual(members.map(text), ['DH-12 repair first Title DH-12 high · left out 1h ago', 'DH-11 Title DH-11 medium · left out 1h ago']);
  for (const m of members) {
    assert.match(m, new RegExp(`<span class="pl-state">[a-z ]+ · left out <time datetime="${ago(1)}" title="10 Dec 2026, 11:00 UTC">1h ago</time></span>`), 'the left-out line with its time element');
    assert.ok(!m.includes('<code>') && !/\.mjs/.test(m), `a member line names no file: ${m}`);
  }
  assert.equal(text(ab).split('x.mjs').length - 1, 1, 'each file is listed once per group');
  const c = groups.find((g) => !g.includes('task/DH-11"'));
  assert.deepEqual([...c.matchAll(/task\/(DH-\d+)"/g)].map((m) => m[1]), ['DH-13']);
  assert.match(text(c), /Files: z\.mjs/);
  assert.equal(text(c).replace(/.*Files: z\.mjs /, ''), 'DH-13 repair first Title DH-13 no priority · left out 1h ago', 'with no priority, it says so');
  assert.ok(!verify.includes('task/DH-15"'), 'E, a step of the open lane, is in neither part');
  assert.ok(!verify.includes('task/DH-16"'), 'a task outside VERIFY is not listed');
});

test('empty', async () => {
  const body = await render(fixture(), [task('DH-1', 'READY')]);
  for (const title of ['Open lane', 'Waiting at VERIFY']) {
    const html = panel(body, title);
    assert.match(html, /^<section class="panel pl-panel"><div class="pl-line"><h2>[^<]+<\/h2><a class="how-link"[^>]*>\?<\/a><span class="pl-none">[^<]+<\/span><\/div><\/section>$/, `${title} is its title and one line: ${html}`);
  }
});

test('no process', async () => {
  const dir = fixture({ lane: openLane() });
  // One declaration per saved member, the form test/windows-hidden.test.mjs allows for a patched start function.
  const spawn = cp.spawn;
  const spawnSync = cp.spawnSync;
  const exec = cp.exec;
  const execSync = cp.execSync;
  const execFile = cp.execFile;
  const execFileSync = cp.execFileSync;
  const fork = cp.fork;
  let calls = 0;
  const stub = () => { calls += 1; throw new Error('no process expected'); };
  cp.spawn = stub; cp.spawnSync = stub; cp.exec = stub; cp.execSync = stub; cp.execFile = stub; cp.execFileSync = stub; cp.fork = stub;
  module.syncBuiltinESMExports();
  let body;
  try {
    body = await render(dir, [task('DH-1', 'VERIFY'), task('DH-3', 'VERIFY')]);
  } finally {
    cp.spawn = spawn; cp.spawnSync = spawnSync; cp.exec = exec; cp.execSync = execSync; cp.execFile = execFile; cp.execFileSync = execFileSync; cp.fork = fork;
    module.syncBuiltinESMExports();
  }
  assert.equal(calls, 0, 'rendering starts no process');
  assert.match(body, /patch differs, land needs its recheck/, 'the lane was drawn');
});

test('help', async () => {
  const views = REGISTERED;
  const help = await HELP_VIEW.route({ project: project(fixture()), parts: ['p', 'shop', 'help'], named: [], views });
  const words = PIPELINE_VIEW.help.replace(/<[^>]*>/g, ' ').split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 80, `the Help sentence is at most 80 words (${words})`);
  assert.ok(help.includes(PIPELINE_VIEW.help), 'Help lists the Pipeline view\'s sentence');
  assert.ok(help.includes('href="/p/shop/pipeline"'), 'and links the view');
  const body = await render(fixture(), []);
  // DH-1846: the page opens with its content; its one-sentence purpose is in the manual's Pipeline page.
  assert.ok(!body.includes('<p class="lead">'), 'the page has no lead');
  const manual = fs.readFileSync(new URL('../docs/guide/manual/pipeline.md', import.meta.url), 'utf8');
  assert.ok(manual.includes('See where the tasks stand, what the open lane holds and which reviewed tasks wait to land.'), 'the manual states the purpose');
});

// DH-1775 rejection: the view read at 390 and 1440 px. The style is read as served; each rule is `selectors{declarations}`.
const STYLE = PIPELINE_VIEW.style;
const phoneAt = STYLE.indexOf('@media (max-width:600px){');
const wide = STYLE.slice(0, phoneAt);
const phone = STYLE.slice(phoneAt + '@media (max-width:600px){'.length, -1);
const decl = (css, sel, prop) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, sels]) => sels.split(',').map((s) => s.trim()).includes(sel))
  .map(([, , body]) => new RegExp(`(?:^|;)${prop}:([^;]+)`).exec(body)?.[1]).filter(Boolean);

test('task ids stay on one line', () => {
  assert.ok(phoneAt > 0, 'the style has its phone block');
  assert.deepEqual(decl(wide, '.pl-panel .task-link', 'white-space'), ['nowrap'], 'a task id never wraps inside itself');
  assert.deepEqual(decl(wide, '.pl-panel .task-link', 'overflow-wrap'), ['normal'], 'nor breaks anywhere, whatever the shell sets');
});

// DH-1886: 'stage names never break inside a word' moved to test/ui-stage-strip.test.mjs with the strip's style.

test('every lane step reads without a sideways scroll', async () => {
  const body = await render(fixture({ lane: openLane() }), [task('DH-1', 'VERIFY'), task('DH-2', 'VERIFY'), task('DH-3', 'VERIFY')]);
  assert.ok(!body.includes('pl-scroll'), 'the track sits in no sideways-scrolling box');
  assert.deepEqual(decl(wide, '.pl-track', 'flex-wrap'), ['wrap'], 'steps wrap onto the next row');
  assert.deepEqual(decl(wide, '.pl-track', 'width'), [], 'the track is never wider than its panel');
  assert.deepEqual(decl(phone, '.pl-track', 'flex-direction'), ['column'], 'on a phone the steps stack');
});

test('a parent is never ready for the next lane', async () => {
  const parent = { ...task('DH-20', 'VERIFY'), children: ['DH-21', 'DH-22'] };
  const body = await render(fixture(), [parent, task('DH-21', 'VERIFY'), task('DH-22', 'DONE')]);
  const verify = panel(body, 'Waiting at VERIFY');
  assert.deepEqual([...verify.matchAll(/task\/(DH-\d+)"/g)].map((m) => m[1]), ['DH-21'], 'its child is listed, the parent is not');
});

// DH-1887: only the task to repair first is amber; a conflict group's card has no warning edge and keeps its own height.
test('only the task to repair first is amber', () => {
  const group = decl(wide, '.pl-group', 'border-left').concat(decl(wide, '.pl-group', 'border'), decl(wide, '.pl-group', 'border-color'));
  assert.ok(group.length && group.every((v) => !v.includes('--warn')), `the group card has no warning-colour border: ${group}`);
  assert.deepEqual(decl(wide, '.pl-groups', 'align-items'), ['start'], 'the groups grid does not stretch a card to its row');
  assert.deepEqual(decl(wide, '.pl-first', 'color'), ['var(--warn)'], 'repair first keeps the warning colour');
});

// DH-1894: a ready row holds a title that wraps on a phone, so it takes the row radius, not the pill radius.
test('a ready task whose title wraps reads as a rounded row', () => {
  for (const css of [wide, phone]) assert.ok(decl(css, '.pl-chips li', 'border-radius').every((v) => v === 'var(--radius)'), 'no pill radius at any width');
  assert.deepEqual(decl(wide, '.pl-chips li', 'border-radius'), ['var(--radius)'], 'the ready rows take the row radius');
});
