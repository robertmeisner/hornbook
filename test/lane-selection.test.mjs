// DH-2615: the line saying whether a lane gets the short or the full checks, and the first reason. The reasons are decided in
// process on commits built with git commit-tree; one real lane shows the line in prep, check, status and the closed lane.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { laneCheck, laneLand, lanePrep, laneStatus } from '../src/lane.mjs';
import { selectChecks, selectionLine } from '../src/lane-selection.mjs';
import { tierDigest } from '../src/lane-report-proof.mjs';
import { COORD, fixture } from './lane-fixture.mjs';
import { git, tmp } from './backlog-helpers.mjs';
import { sealRelease } from './release-fixture.mjs';

process.env.HB_HEAVY_CHECKS = '0';
const DIR = 'docs/investigations';
const NOT_DECIDED = 'checks to run: not decided, because no decision was saved for this lane head';
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)); };
const pass = (r) => { assert.equal(r.ok, true, r.lines.join('\n')); return r; };

// A repository whose start commit holds one report, a release with a short route, and `lane(edit)`: a lane of one commit on it.
function repository() {
  const project = tmp(), shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  git(project, 'init', '-q');
  git(project, 'config', 'user.name', 'tester');
  git(project, 'config', 'user.email', 'tester@example.invalid');
  // Git for Windows refuses the file name with a line break below without this; nothing here is checked out.
  git(project, 'config', 'core.protectNTFS', 'false');
  const tiers = { quick: { test: 'quick' }, full: { test: 'full' }, singleTest: ['run', '{test}'], reportOnly: { directory: DIR, checks: { guide: 'guide' } } };
  const policy = (name, value) => (value ? write(path.join(shared, name), value) : fs.rmSync(path.join(shared, name)));
  policy('check-tiers.json', tiers);
  policy('checks.json', tiers.full);
  policy('check-limit.json', { seconds: 300 });
  fs.writeFileSync(path.join(project, 'text'), 'text');
  sealRelease(path.join(project, '.harness/releases/test'));
  const blob = git(project, 'hash-object', '-w', 'text');
  fs.writeFileSync(path.join(project, 'text'), 'other');
  const other = git(project, 'hash-object', '-w', 'text');
  const put = (file, mode = '100644', id = blob) => git(project, 'update-index', '--add', '--cacheinfo', mode, id, file);
  const commit = (...parent) => git(project, 'commit-tree', git(project, 'write-tree'), ...parent.flatMap((p) => ['-p', p]), '-m', 'commit');
  put(`${DIR}/old.md`);
  const base = commit();
  const lane = (edit, ...parent) => {
    git(project, 'read-tree', base);
    edit();
    const merge = commit(...(parent.length ? parent : [base]));
    return { id: 'lane-b-00000002', integration: 'main', route: 'origin', base, steps: [{ task: 'DH-1', base, merge }], result: null };
  };
  const decide = (l, { tip = base, closed = [], given = tiers } = {}) =>
    selectChecks(project, l, { candidate: l.steps.at(-1)?.merge ?? l.base, release: 'test', tiers: given, tip, closed: () => closed });
  const full = (reason, l, opts) => {
    const { report, selection } = decide(l, opts);
    assert.deepEqual([report, selection], [null, { checks: 'full', reason, head: l.steps.at(-1)?.merge ?? l.base, release: 'test' }]);
  };
  return { project, base, other, put, lane, full, tiers, policy, remove: (file) => git(project, 'update-index', '--force-remove', file) };
}

test('the first file that does not qualify is named with why', () => {
  const { project, put, remove, lane, full, other, base } = repository();
  const report = () => put(`${DIR}/new.md`);
  for (const [why, edit] of [
    ['src/app.mjs is not a new report', () => { report(); put('src/app.mjs'); put('src/later.mjs'); }],
    [`${DIR}/old.md is an existing report, not a new one`, () => put(`${DIR}/old.md`, '100644', other)],
    [`${DIR}/old.md is deleted, not a new report`, () => remove(`${DIR}/old.md`)],
    [`${DIR}/new.md is executable or not a regular file`, () => put(`${DIR}/new.md`, '100755')],
    [`${DIR}/new.md is executable or not a regular file`, () => put(`${DIR}/new.md`, '120000')],
    [`${DIR}/sub/new.md is in a subfolder of the reports folder`, () => put(`${DIR}/sub/new.md`)],
    [`${DIR}/new.txt is not named like a report (<name>.md)`, () => put(`${DIR}/new.txt`)],
    ['"src/a\\nb" is not a new report', () => put('src/a\nb')],
    ['the lane changes no file', () => {}],
  ]) full(why, lane(edit));
  // A lane of contained tasks only holds no merge and is checked at its start commit.
  full('the lane changes no file', { ...lane(report), steps: [], contained: [{ task: 'DH-1' }] });
  full("the lane's commits do not follow from its starting commit", lane(report, git(project, 'commit-tree', `${base}^{tree}`, '-m', 'elsewhere')));
  const lost = lane(report);
  full("the lane's changes cannot be read", { ...lost, steps: [{ ...lost.steps[0], merge: '0'.repeat(40) }] });
});

test('a release without a usable short route, a moved branch and an earlier short check are named first', () => {
  const { base, put, lane, full, tiers, policy } = repository();
  const code = lane(() => put('src/app.mjs')), noRoute = 'the active release has no short route';
  // Several causes hold for this lane; the one the check tests first is named.
  full(noRoute, code, { given: {}, tip: null });
  full(noRoute, code, { given: { ...tiers, reportOnly: undefined } });
  full('the integration branch cannot be read', code, { tip: null });
  full(`the integration branch is no longer at the lane's start ${base.slice(0, 12)}`, code, { tip: code.steps[0].merge });
  const record = (tier, exitCode = 0) => ({ exitCode, timing: { tier } });
  const after = (...records) => ({ ...code, result: { reportBase: {}, records } });
  full('an earlier short pass of this lane no longer holds', after(record('quick'), record('report')));
  full('an earlier short check of this lane stopped because its quick pass could not be proven', after(record('quick')));
  full('an earlier short check of this lane stopped at its setup', after());
  full('src/app.mjs is not a new report', after(record('quick'), record('report', 1)));
  // A setup, time limit or full tier the short route cannot stand on counts as a release without one.
  for (const [name, bad, good] of [['check-setup.json', [], null], ['check-limit.json', { seconds: 0 }, { seconds: 300 }], ['checks.json', { test: 'other' }, tiers.full]]) {
    policy(name, bad);
    full(noRoute, code);
    policy(name, good);
  }
  full('src/app.mjs is not a new report', code);
  policy('check-tiers.json', { ...tiers, reportOnly: {} });
  full('deciding failed: checkTiers.reportOnly requires checks and a directory, a nonempty edits list or both, each path literal and relative', code);
});

test('the missing part of the full pass of the starting commit is named', () => {
  const { base, put, lane, full, tiers } = repository();
  const report = lane(() => put(`${DIR}/new.md`)), id = 'lane-a-00000001', from = 'f'.repeat(40);
  const landed = (edit = {}, result = {}) => ({
    id, outcome: 'landed', integration: 'main', route: 'origin', base: from, pushed: base, recorded: 'then', closed: 'then', steps: [{ merge: base }],
    pushProof: { run: id, to: base, from }, result: { head: base, release: 'test', tierDigest: tierDigest(tiers), checkSetup: null, checks: tiers.full, records: [], ...result }, ...edit,
  });
  for (const [why, ...closed] of [
    ['no landed lane pushed it (a release activation, for example)', landed({ route: 'elsewhere' }), landed({ outcome: 'dropped' }), null],
    ['more than one landed lane is recorded as pushing it', landed(), landed()],
    [`${id} landed it on a short pass itself`, landed({}, { reportBase: {} })],
    [`${id} checked it under another release`, landed({}, { release: 'old', tierDigest: 'old' })],
    [`${id} checked it under another check policy`, landed({}, { tierDigest: 'old' })],
    [`the saved evidence of ${id} is incomplete or no longer matches`, landed()],
    [`the saved evidence of ${id} is incomplete or no longer matches`, landed({ pushProof: undefined })],
    [`the saved evidence of ${id} is incomplete or no longer matches`, landed({ result: null })],
  ]) full(`the starting commit ${base.slice(0, 12)} has no usable full pass: ${why}`, report, { closed });
});

test('prep, check, status and the closed lane show the line of one real lane', () => {
  const p = fixture({ base: { 'trace.cjs': `const fs = require('fs'), tier = process.argv[2];
if (tier === 'setup') fs.copyFileSync(process.env.LANE_STATE, process.env.LANE_STATE + '.during');
if (tier === 'quick') {
  fs.writeFileSync(process.env.HB_TEST_RESULTS + '.expected', JSON.stringify(['q']));
  if (!process.env.QUICK_MISSING) fs.writeFileSync(process.env.HB_TEST_RESULTS, JSON.stringify([{ id: 'q', status: 'passed' }]));
}` }, adds: { 'DH-2': { [`${DIR}/new.md`]: '# Findings' } } });
  const { project } = p, shared = path.join(project, '.harness/releases/test/archon/hornbook/.shared');
  const state = path.join(project, '.harness/integration/lane/current.json');
  process.env.LANE_STATE = state;
  const tiers = { quick: { test: 'node trace.cjs quick' }, full: { test: 'node trace.cjs full' }, singleTest: ['node', 'trace.cjs', '{test}'], reportOnly: { directory: DIR, checks: { guide: 'node trace.cjs guide' } } };
  write(path.join(shared, 'check-tiers.json'), tiers);
  write(path.join(shared, 'checks.json'), tiers.full);
  write(path.join(shared, 'check-setup.json'), ['node', 'trace.cjs', 'setup']);
  sealRelease(path.join(project, '.harness/releases/test'));
  const shown = (lines) => lines.map((l) => l.trim()).filter((l) => l.startsWith('checks to run:'));
  const status = () => { const s = laneStatus(project); return { lines: shown(s.lines), json: s.lane ? s.selection : s.last.selection, checks: s.checks }; };
  // The status the coordinator reads while the check runs: the state its first command saw, owned by another live process,
  // as hb never takes its own for a check in progress.
  const during = () => {
    const after = fs.readFileSync(state), seen = read(state + '.during');
    write(state, { ...seen, checking: { ...seen.checking, pid: process.ppid, identity: null } });
    try { return status(); } finally { fs.writeFileSync(state, after); }
  };
  const prep = (id) => {
    const { lines } = pass(lanePrep(project, [id]));
    assert.deepEqual([shown(lines).length, shown([lines.at(-2)]).length], [1, 1], lines.join('\n'));
    assert.match(lines.at(-1), /^lane head .*next: hb lane check$/);
    return lines.at(-2);
  };

  const first = prep('DH-1');
  assert.equal(first, 'checks to run: full, because src/dh-1/DH-1.txt is not a new report');
  const { head } = laneStatus(project);
  assert.deepEqual(status(), { lines: [first], json: { checks: 'full', reason: 'src/dh-1/DH-1.txt is not a new report', head, release: 'test' }, checks: 'not run on this head' });
  assert.deepEqual(shown(pass(laneCheck(project)).lines), [first]);
  assert.deepEqual([during().checks, during().lines], ['checking', [first]]);
  assert.deepEqual(status().lines, [first]);
  const lane = laneStatus(project).lane;
  pass(laneLand(project, { actor: COORD }));
  assert.deepEqual([status().lines, status().json.reason], [[first], 'src/dh-1/DH-1.txt is not a new report']);

  const short = prep('DH-2');
  assert.equal(short, `checks to run: short, because every change is a new report in ${DIR} and ${lane} passed the full checks on the starting commit ${head.slice(0, 12)}`);
  process.env.QUICK_MISSING = '1';
  let stopped;
  try { stopped = laneCheck(project); } finally { delete process.env.QUICK_MISSING; }
  assert.deepEqual([stopped.ok, shown(stopped.lines), status().lines], [false, [short], [short]]);

  // The check decides again: its line replaces the forecast, and the stopped check's own lines stay below it while it runs.
  const again = pass(laneCheck(project));
  const full = 'checks to run: full, because an earlier short check of this lane stopped because its quick pass could not be proven';
  assert.deepEqual([shown(again.lines), during().lines, status().lines, status().json.checks], [[full], [full, short], [full], 'full']);
  // A pass that is reused, and a prep that adds nothing to it, keep the decision.
  const reused = laneCheck(project);
  assert.deepEqual([reused.reused, shown(reused.lines), prep('DH-2'), status().lines], [true, [full], full, [full]]);

  // The forecast is made again by the check: here the evidence it stood on changes in between.
  write(state, { ...read(state), result: null });
  assert.equal(prep('DH-2'), short);
  const landed = read(path.join(path.dirname(state), lane, 'lane.json'));
  fs.appendFileSync(path.join(project, landed.result.records[0].output), 'changed');
  const changed = `checks to run: full, because the starting commit ${head.slice(0, 12)} has no usable full pass: the saved evidence of ${lane} is incomplete or no longer matches`;
  assert.deepEqual([shown(pass(laneCheck(project)).lines), status().lines], [[changed], [changed]]);

  // A lane without a decision for its head reads as not decided; one that holds no task shows no line.
  const saved = read(state);
  for (const selection of [undefined, { ...saved.selection, head: saved.base }]) {
    write(state, { ...saved, selection, result: null });
    assert.deepEqual(status(), { lines: [NOT_DECIDED], json: null, checks: 'not run on this head' });
  }
  write(state, { ...saved, selection: undefined, result: null, steps: [] });
  assert.deepEqual(status().lines, []);
});

test('a lane closed by an older version says that no decision was saved', () => {
  const project = tmp(), closed = '2026-01-01T00:00:00.000Z', head = 'a'.repeat(40);
  write(path.join(project, '.harness/integration/lane/lane-old/lane.json'), { id: 'lane-old', outcome: 'landed', closed, base: 'b'.repeat(40), steps: [{ merge: head }], result: { head, at: closed, lines: ['passed'], records: [] } });
  const { lines, last } = laneStatus(project);
  assert.equal(last.selection, null);
  assert.deepEqual(lines.slice(1), [`last closed lane lane-old: landed at ${closed}`, NOT_DECIDED, `last check on ${head.slice(0, 12)} at ${closed}:`, '  passed']);
  assert.equal(selectionLine(null), NOT_DECIDED);
});
