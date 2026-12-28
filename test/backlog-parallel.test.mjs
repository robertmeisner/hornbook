// DH-39: graded path overlap, the parallel settings in hb.json, `set`, `next --parallel` and the coarse-paths rule.
// The rules run in the test process on a small model; two end-to-end tests cover the script's reads and writes.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { setGitSpawn } from '../components/backlog/lib/ledger.mjs';
import { setMetaField } from '../components/backlog/task.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { BUILTIN, PARALLEL_DEFAULTS, claimChecks, parallelSettings, pathHolders, pathOverlap, proposeSet, withAdditive } from '../components/backlog/lib/groom.mjs';
import { taskSize } from '../components/backlog/lib/format.mjs';
import { proposalOf } from '../src/pump.mjs';
import { git, ledgerTip, makeProject, makeReady, refine, run, setup, task, taskPath } from './backlog-helpers.mjs';

const COORD = 'claude:coord';
const PERSON = 'human:robert';
const PATTERN = 'src/forms/Entry*.test.tsx';
const NAV = 'src/forms/Navigation.tsx';
const ROOT_NOTE = '*.md would reserve the repository root. List exact files to narrow the claim.';
const FORMS_NOTE = `${PATTERN} would reserve src/forms. List exact files to narrow the claim.`;
const agent = (id) => ({ id, kind: 'agent', session: 'unknown' });
const person = (id) => ({ id, kind: 'human', session: 'unknown' });

// The sections every stub task has; paths also contribute to its run-text size.
const RUN = { description: 'The outcome.', scope: 'The change.', excluded: 'Nothing else.', acceptance: [{ checked: false, text: 'It works' }], dod: [{ checked: false, text: 'Tests pass' }], plan: '1. Build it' };
const VERSION = 'f'.repeat(64);
// The run-text size of a stub task with this id: its title is its id.
const sized = (id, paths) => taskSize({ id, version: VERSION, title: id, sections: RUN, meta: { paths } }, {}).chars;

// A model with what the claim rules and the proposal read: tasks in ordinal order and their derived stage, claim, condition
// and gates. Each spec: { id, paths, stage = 'READY', by (claimant), paused, dep (unfinished dependency), implementer }.
function model(specs) {
  const tasks = new Map(specs.map((s, i) => [s.id, { id: s.id, version: VERSION, sections: RUN, meta: { title: s.id, ordinal: i + 1, paths: s.paths, implementer: s.implementer ?? 'pool:agents' } }]));
  const derived = (id) => {
    const s = specs.find((x) => x.id === id);
    return {
      stage: s.stage ?? 'READY', condition: s.paused ? 'PAUSED' : null,
      claim: s.by ? { actor: { id: s.by }, paths: s.paths, at: '2026-11-05T00:00:00.000Z' } : null,
      gates: [{ into: 'READY', ok: true, reasons: [] }, { into: 'IMPLEMENTING', ok: !s.dep, reasons: s.dep ? [`dependency ${s.dep} is IMPLEMENTING`] : [] }],
    };
  };
  // No task here has children, parents or dependencies (DH-44): claimChecks reads the parent links first. A claimed task
  // has its claim receipt, since pathHolders derives only a task with one (DH-1386).
  return { tasks, derived, children: new Map(), parents: new Map(), receipts: new Map(specs.filter((s) => s.by).map((s) => [s.id, [{ type: 'claim' }]])) };
}

function putRef(backlog, ref, sha) {
  git(backlog.root, 'update-ref', ref, sha);
  backlog.refs.set(ref, sha);
}

test('pathHolders derives only running tasks among tasks with claim receipts', () => {
  const specs = ['DONE', 'IMPLEMENTING', 'CLOSED', 'REVIEW', 'DONE', 'DONE'].map((stage, i) => ({
    id: `DH-${i + 1}`, stage, paths: [`src/${i}`], by: `codex:w${i}`,
  }));
  const backlog = model(specs);
  for (const { id, stage } of specs) backlog.tasks.get(id).meta.status = stage;
  const branch = 'refs/remotes/origin/hb/task/DH-1';
  backlog.root = makeProject().project;
  const accepted = git(backlog.root, 'rev-parse', 'HEAD');
  git(backlog.root, 'commit', '-qm', 'refresh', '--allow-empty');
  const refresh = git(backlog.root, 'rev-parse', 'HEAD');
  backlog.refs = new Map();
  putRef(backlog, 'refs/remotes/origin/main', refresh);
  putRef(backlog, branch, refresh);
  // DH-5 has no branch. DH-6 predates acceptance receipts.
  putRef(backlog, 'refs/remotes/origin/hb/task/DH-6', accepted);
  backlog.receipts.set('DH-6', [{ type: 'migrated', legacyStage: 'DONE', claim: { implementer: 'codex:w5' } }]);
  backlog.receipts.get('DH-1').push(
    { type: 'verify', file: 'verification', reviewedHead: accepted },
    { type: 'owner-decision', outcome: 'accept', verify: 'verification' },
  );
  // The closed task retains its claim receipt after release.
  backlog.receipts.get('DH-3').push({ type: 'release' });
  const calls = [];
  const derive = backlog.derived;
  backlog.derived = (id) => {
    calls.push(id);
    const state = derive(id);
    if (state.stage === 'CLOSED') state.claim = null;
    return state;
  };
  assert.deepEqual(pathHolders(backlog), [
    { id: 'DH-2', paths: ['src/1'], by: 'claimed by codex:w1' },
    { id: 'DH-4', paths: ['src/3'], by: 'claimed by codex:w3' },
  ]);
  assert.deepEqual(calls, ['DH-2', 'DH-4']);

  // A push changes the derived stage before the ledger status catches up.
  git(backlog.root, 'commit', '-qm', 'new work', '--allow-empty');
  putRef(backlog, branch, git(backlog.root, 'rev-parse', 'HEAD'));
  specs[0].stage = 'REVIEW';
  calls.length = 0;
  assert.deepEqual(pathHolders(backlog)[0], { id: 'DH-1', paths: ['src/0'], by: 'claimed by codex:w0' });
  assert.deepEqual(calls, ['DH-1', 'DH-2', 'DH-4']);
});

test('pathHolders checks merged branches once per effective target on the private route', (t) => {
  const targets = ['main', 'old', 'stable', 'stable'];
  const backlog = model(targets.map((_, i) => ({ id: `DH-${i}`, stage: 'DONE', by: 'codex:w' })));
  backlog.root = makeProject().project;
  const ref = (name) => `refs/hb/workflow/private/${name}`;
  backlog.route = { key: 'private', ref };
  backlog.refs = new Map();
  const stable = git(backlog.root, 'rev-parse', 'HEAD');
  backlog.hb = { integration: 'main', legacyIntegration: 'old', legacyRetiredHead: stable };
  git(backlog.root, 'commit', '-qm', 'main only', '--allow-empty');
  const main = git(backlog.root, 'rev-parse', 'HEAD');
  putRef(backlog, ref('main'), main);
  putRef(backlog, ref('stable'), stable);
  for (const [i, integration] of targets.entries()) {
    Object.assign(backlog.tasks.get(`DH-${i}`).meta, { status: 'DONE', integration });
    putRef(backlog, ref(`hb/task/DH-${i}`), integration === 'stable' ? stable : main);
  }
  const queries = [];
  setGitSpawn({ spawn(command, args, options) {
    if (args[0] === 'for-each-ref' && args.includes('--merged')) queries.push(args);
    return spawnSync(command, args, { ...options, windowsHide: true });
  } });
  t.after(() => setGitSpawn());
  assert.deepEqual(pathHolders(backlog), []);
  assert.deepEqual(queries.map((args) => args[args.indexOf('--merged') + 1]).sort(), [main, stable].sort());
  for (const args of queries) assert.ok(args.includes(ref('hb/task')));
});

// The AC 8 fixture.
const AC8 = [
  { id: 'A', paths: ['src/a.mjs', 'test/a.test.mjs', 'docs/guide.md'], stage: 'IMPLEMENTING', by: 'codex:a' },
  { id: 'G', paths: ['src/g.mjs'], stage: 'REVIEW', by: 'codex:g' },
  { id: 'H', paths: ['src/b.mjs'], stage: 'VERIFY', by: 'codex:h' },
  { id: 'B', paths: ['src/b.mjs', 'test/b.test.mjs', 'docs/guide.md', 'README.md'] },
  { id: 'C', paths: ['src/'] },
  { id: 'D', paths: ['src/d.mjs'], dep: 'A' },
  { id: 'E', paths: ['src/e.mjs', 'README.md'] },
  { id: 'F', paths: ['src/f.mjs'], paused: true },
];
const settings = (max) => ({ ...PARALLEL_DEFAULTS, max });
const ids = (list) => list.map((x) => x.id);

describe('graded overlap', () => {
  test('root, folders, prefixes, `*` entries, exclusive files and the same source file block; documentation and additive files are shared', () => {
    const blocks = [
      [['src/a.mjs'], ['src/a.mjs'], ['src/a.mjs']], [['package.json'], ['package.json']], [['.github'], ['.github']],
      [['src/a.mjs'], ['src/a.mjs']], [['test/a.test.mjs'], ['test/a.test.mjs']], [['package.json'], ['package.json'], ['CHANGELOG.md']], [['CHANGELOG.md'], ['CHANGELOG.md'], ['CHANGELOG.md']],
      [['src/'], ['src/b.mjs']], [['src'], ['src/b.mjs']], [['Makefile'], ['Makefile']],
      [['.'], ['x/y.mjs']], [['./'], ['README.md']], [[''], ['a.md']], [['src/*.mjs'], ['src/a.mjs']], [['src/a*'], ['src/b.mjs']], [['*.md'], ['docs/x.txt']],
    ];
    for (const [a, b, ex] of blocks) {
      assert.ok(pathOverlap(a, b, ex).blocking.length, `${a} vs ${b} blocks`);
      assert.ok(pathOverlap(b, a, ex).blocking.length, `${b} vs ${a} blocks`);
    }
    // DH-1356: the same source file blocks, so tasks that change it run one after another.
    assert.deepEqual(pathOverlap(['src/a.mjs'], ['src/a.mjs']), { blocking: [['src/a.mjs', 'src/a.mjs']], shared: [] });
    assert.deepEqual(pathOverlap(['test/a.test.mjs'], ['test/a.test.mjs']), { blocking: [['test/a.test.mjs', 'test/a.test.mjs']], shared: [] });
    assert.deepEqual(pathOverlap(['package.json'], ['package.json'], ['CHANGELOG.md']), { blocking: [['package.json', 'package.json']], shared: [] });
    // A documentation file (.md, .mdx, .txt, in any case) stays shared, and so does a file inside an additive entry.
    assert.deepEqual(pathOverlap(['README.md', 'docs\\guide.md', 'docs/notes.txt', 'docs/page.mdx', 'NOTES.TXT', 'x/'], ['./README.md', 'docs/guide.md', 'docs/notes.txt', 'docs/page.mdx', 'NOTES.TXT', 'y/']),
      { blocking: [], shared: ['README.md', 'docs\\guide.md', 'docs/notes.txt', 'docs/page.mdx', 'NOTES.TXT'] });
    assert.deepEqual(pathOverlap(['locales/en.json'], ['locales/en.json'], withAdditive([...PARALLEL_DEFAULTS.exclusive], ['locales/'])), { blocking: [], shared: ['locales/en.json'] });
    assert.deepEqual(pathOverlap(['test/a.test.mjs'], ['test/b.test.mjs']), { blocking: [], shared: [] });
  });

  test('a claim is refused on a blocking overlap with a path-holding claim and names the shared files otherwise', () => {
    for (const [a, b] of [[['src/a.mjs'], ['src/a.mjs']], [['.github'], ['.github']], [['src/'], ['src/b.mjs']], [['src/b.mjs'], ['src']], [['.'], ['x.mjs']],
      [['x.mjs'], ['./']], [[''], ['x.mjs']], [['src/*.mjs'], ['src/a.mjs']], [['*.md'], ['docs/x.txt']]]) {
      const m = model([{ id: 'A', paths: a, stage: 'IMPLEMENTING', by: 'codex:a' }, { id: 'B', paths: b }]);
      const holders = [{ id: 'A', paths: a, by: 'claimed by codex:a' }];
      assert.throws(() => claimChecks(m, m.tasks.get('B'), agent('codex:b'), holders, ['src/a.mjs']), /B paths overlap A, claimed by codex:a/, `${a} vs ${b}`);
    }
    // AC 1: the refusal names each blocking pair, every pair against one holder joined by '; '.
    const pair = (paths, held = 'src/shared') => {
      const m = model([{ id: 'A', paths: [held], stage: 'IMPLEMENTING', by: 'codex:a' }, { id: 'B', paths }]);
      return () => claimChecks(m, m.tasks.get('B'), agent('codex:b'), [{ id: 'A', paths: [held], by: 'claimed by codex:a' }], PARALLEL_DEFAULTS.exclusive);
    };
    assert.throws(pair(['src/shared/a.mjs']), { message: 'B paths overlap A, claimed by codex:a: src/shared/a.mjs (B) and src/shared (A)' });
    assert.throws(pair(['src/shared/a.mjs', 'src/shared/b.mjs']), { message: 'B paths overlap A, claimed by codex:a: src/shared/a.mjs (B) and src/shared (A); src/shared/b.mjs (B) and src/shared (A)' });
    assert.deepEqual(pair(['src/forms/Entry.test.tsx'], NAV)(), []);
    for (const [own, held, verb] of [[PATTERN, NAV, 'would reserve'], [NAV, PATTERN, 'reserves']]) {
      assert.throws(pair([own], held), (e) => {
        assert.deepEqual(e.held, [own]);
        assert.deepEqual(proposalOf({ tasks: [], skipped: [{ id: 'B', reason: e.message }] }).holds, [{ id: 'B', other: 'A', paths: [own] }]);
        assert.equal(e.message, `B paths overlap A, claimed by codex:a: ${own} (B) and ${held} (A); ${FORMS_NOTE.replace('would reserve', verb)}`);
        return true;
      });
    }
    const paths = ['README.md', 'docs/guide.md'];
    const m = model([{ id: 'A', paths: [...paths, 'src/a.mjs'], stage: 'IMPLEMENTING', by: 'codex:w1' }, { id: 'B', paths }, { id: 'S', paths: ['src/a.mjs'] }]);
    const holders = [{ id: 'A', paths: [...paths, 'src/a.mjs'], by: 'claimed by codex:w1' }];
    assert.deepEqual(claimChecks(m, m.tasks.get('B'), agent('codex:b'), holders, PARALLEL_DEFAULTS.exclusive), paths.map((p) => ({ path: p, with: 'A' })));
    // DH-1356: the same source file as a claim in flight refuses the claim.
    assert.throws(() => claimChecks(m, m.tasks.get('S'), agent('codex:b'), holders, PARALLEL_DEFAULTS.exclusive),
      { message: 'S paths overlap A, claimed by codex:w1: src/a.mjs (S) and src/a.mjs (A)' });
  });

  test('settings default to max 3 and the six exclusive files, and an invalid value names its key', () => {
    assert.deepEqual(parallelSettings({}), { max: 3, exclusive: ['package.json', 'package-lock.json', 'hornbook.json', 'harness.json', 'hornbook.lock.json', 'harness.lock.json'] });
    assert.deepEqual(parallelSettings({ parallel: { exclusive: ['CHANGELOG.md'] } }), { max: 3, exclusive: ['CHANGELOG.md'] });
    for (const [bad, key] of [[{ max: 0 }, 'parallel\\.max'], [{ max: 1.5 }, 'parallel\\.max'], [{ max: '3' }, 'parallel\\.max'],
      [{ exclusive: 'x' }, 'parallel\\.exclusive'], [{ exclusive: ['a', 1] }, 'parallel\\.exclusive'], ['x', 'parallel '], [null, 'parallel ']]) {
      assert.throws(() => parallelSettings({ parallel: bad }), new RegExp(`hb.json ${key}`));
    }
  });

  test('coarse-paths flags the root, `*`, single folders and lowercase single segments of unclaimed tasks up to READY', () => {
    const rule = BUILTIN.find((r) => r.id === 'coarse-paths');
    const paths = ['test', 'components', 'src/', '.github/', '.', './', '', 'README.md', 'package.json', 'LICENSE', 'Makefile', 'components/new-thing/', 'src/a.mjs',
      '*.md', PATTERN, 'src/*/widgets/*.tsx', '.\\docs\\draft*.md'];
    const flagged = ['test', 'components', 'src/', '.github/', '.', './', ''].map((e) => `${e} covers a whole folder; list the files the task changes and adds`);
    flagged.push(ROOT_NOTE, FORMS_NOTE, 'src/*/widgets/*.tsx would reserve src. List exact files to narrow the claim.',
      '.\\docs\\draft*.md would reserve docs. List exact files to narrow the claim.');
    for (const stage of ['REFINING', 'READY']) assert.deepEqual(rule.check(model([{ id: 'T', paths, stage }]).tasks.get('T'), model([{ id: 'T', paths, stage }])), flagged);
    for (const spec of [{ id: 'T', paths, stage: 'READY', by: 'codex:a' }, { id: 'T', paths, stage: 'REVIEW' }]) assert.deepEqual(rule.check(model([spec]).tasks.get('T'), model([spec])), []);
  });
});

describe('the parallel proposal', () => {
  test('proposes READY tasks in proposal order within the free slots, with shared files, and skips the rest with the first failing check', () => {
    const p = proposeSet(model(AC8), null, 3, settings(4));
    assert.deepEqual([p.max, p.inFlight, p.free, p.reason], [4, ['A', 'G'], 2, null]);
    // No task unblocks another or has a priority; E has fewer path characters than B.
    assert.deepEqual(p.tasks, [
      { id: 'E', title: 'E', paths: AC8[6].paths, shared: [], unblocks: 0, priority: null, chars: sized('E', AC8[6].paths) },
      { id: 'B', title: 'B', paths: AC8[3].paths, shared: [{ path: 'docs/guide.md', with: 'A' }, { path: 'README.md', with: 'E' }], unblocks: 0, priority: null, chars: sized('B', AC8[3].paths) },
    ]);
    assert.deepEqual(ids(p.skipped), ['C', 'D', 'F']);
    assert.match(p.skipped[0].reason, /C paths overlap (A|G)/);
    assert.match(p.skipped[1].reason, /dependency A/);
    assert.match(p.skipped[2].reason, /paused/);
    // A task that passes every check after the proposal is full gets "no free slot"; the others keep their reasons.
    const one = proposeSet(model(AC8), null, 1, settings(4));
    assert.deepEqual(ids(one.tasks), ['E']);
    assert.deepEqual(one.skipped.map((s) => [s.id, s.reason === 'no free slot']), [['C', false], ['D', false], ['F', false], ['B', true]]);
  });

  test('a claim whose lease expired keeps its paths but holds no slot', () => {
    const m = model(AC8);
    m.lease = (id) => (id === 'G' ? { expired: true } : null);
    const p = proposeSet(m, null, 3, settings(2));
    assert.deepEqual([p.inFlight, p.free], [['A'], 1]);
    assert.deepEqual(ids(p.tasks), ['E']);
    // G still holds src/g.mjs, so C (src/) is still refused for the overlap.
    assert.match(p.skipped.find((s) => s.id === 'C').reason, /C paths overlap (A|G)/);
    // With the lease alive the cap of 2 is full.
    assert.equal(proposeSet(model(AC8), null, 3, settings(2)).free, 0);
  });

  test('the actor decides implementer eligibility, as for claim', () => {
    const m = model([...AC8, { id: 'I', paths: ['src/i.mjs'], implementer: 'codex:w9' }, { id: 'J', paths: ['src/j.mjs'], implementer: PERSON }, { id: 'K', paths: ['src/k.mjs'], implementer: 'pool:any' }]);
    const proposed = (actor) => ids(proposeSet(m, actor, 9, settings(9)).tasks);
    assert.deepEqual(proposed(null), ['K', 'E', 'B']);
    assert.deepEqual(proposed(agent('codex:w9')), ['I', 'K', 'E', 'B']);
    assert.deepEqual(proposed(person(PERSON)), ['J', 'K']);
  });

  test('a full cap or no qualifying task gives an empty proposal with a reason', () => {
    const full = proposeSet(model(AC8), null, 2, settings(2));
    assert.deepEqual([full.tasks, full.free, full.reason], [[], 0, 'parallel.max 2 reached; in flight: A, G']);
    assert.ok(full.skipped.some((s) => s.id === 'B' && s.reason === 'no free slot'));
    assert.equal(proposeSet(model(AC8), person('human:other'), 2, settings(4)).reason, 'no task qualifies');
  });
});

// A READY task with these paths (quoted, so `*` and '' survive the front matter).
function addTask(project, title, paths, ready = true) {
  const { id } = task(project, ['new', title, '--json'], { as: COORD });
  refine(project, id, COORD, { path: paths.map((p) => `'${p}'`).join('\n  - ') });
  if (ready) makeReady(project, id);
  return id;
}
const branches = (remote) => git(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/hb/task');

describe('the task script', () => {
  test('next --parallel only reads, claims note shared files, set is for people only, and claim and groom read the settings', () => {
    const { project, remote } = setup(0);
    const a = addTask(project, 'A', ['src/a.mjs', 'docs/guide.md', 'README.md', 'package.json', 'components']);
    const b = addTask(project, 'B', ['src/b.mjs', 'docs/guide.md', 'README.md']);
    const pkg = addTask(project, 'Pkg', ['package.json']);
    const src = addTask(project, 'Src', ['src/a.mjs']);
    const draft = addTask(project, 'Draft', ['src/a.mjs'], false);
    const file = taskPath(project, draft);
    const save = (paths) => {
      fs.writeFileSync(file, setMetaField(fs.readFileSync(file, 'utf8'), 'paths', paths));
      const saved = run(project, ['save', draft, '--json'], { as: COORD });
      assert.equal(saved.status, 0, saved.stderr);
      const { version, ...result } = JSON.parse(saved.stdout);
      assert.ok(version);
      assert.deepEqual(result, { id: draft, ledger: ledgerTip(remote), unchanged: false });
      return saved.stderr;
    };
    assert.doesNotMatch(save([NAV]), /reserve|exact files/i);
    const notes = save(['test', 'src/', '*.md', 'Makefile', 'src/a.mjs', PATTERN]);
    task(project, ['claim', a], { as: 'codex:w1' });
    // AC 7: no actor, HB_READONLY set, nothing written; AC 4: the defaults apply with no parallel key.
    let tip = ledgerTip(remote);
    const before = branches(remote);
    const res = run(project, ['next', '--parallel', '3', '--json'], { env: { HB_READONLY: '1' } });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /--parallel 3 exceeds the 2 free slots/);
    const p = JSON.parse(res.stdout);
    assert.deepEqual(Object.keys(p).sort(), ['free', 'inFlight', 'ledger', 'max', 'reason', 'skipped', 'tasks']);
    assert.deepEqual([p.max, p.inFlight, p.free, p.reason, ids(p.tasks)], [3, [a], 2, null, [b]]);
    assert.deepEqual(p.tasks[0].shared, ['docs/guide.md', 'README.md'].map((f) => ({ path: f, with: a })));
    // DH-1356: a task on the same source file as a claim in flight is skipped, like one on an exclusive file.
    const srcRefusal = `${src} paths overlap ${a}, claimed by codex:w1: src/a.mjs (${src}) and src/a.mjs (${a})`;
    // Skipped tasks follow proposal order, where the smaller Src comes first.
    assert.deepEqual(p.skipped, [
      { id: src, reason: srcRefusal },
      { id: pkg, reason: `${pkg} paths overlap ${a}, claimed by codex:w1: package.json (${pkg}) and package.json (${a})` },
    ]);
    // The line gives why the task is proposed: its unblocks count, its priority (none here) and its run-text size in k.
    const k = (p.tasks[0].chars / 1000).toFixed(1);
    assert.equal(task(project, ['next', '--parallel', '1']), `${b} B (unblocks 0, no priority, ${k}k) (shares docs/guide.md with ${a}, README.md with ${a})\nclaim each task under its own --as name: hb task claim <id> --as <host>:<name>\n`);
    for (const n of ['0', 'x', '1.5']) assert.match(task(project, ['next', '--parallel', n], { fail: true }), /positive whole number/);
    assert.equal(ledgerTip(remote), tip);
    assert.equal(branches(remote), before);
    // AC 1 and AC 2: package.json is exclusive by default and the same source file blocks; documentation files are shared and named.
    assert.match(task(project, ['claim', pkg], { as: 'codex:w3', fail: true }), new RegExp(`${pkg} paths overlap ${a}`));
    const refused = run(project, ['claim', src], { as: 'codex:w4' });
    assert.equal(refused.status, 1, refused.stdout);
    assert.ok(refused.stderr.includes(srcRefusal), refused.stderr);
    const shared = run(project, ['claim', b], { as: 'codex:w2' });
    assert.equal(shared.status, 0, shared.stderr);
    assert.match(shared.stderr, new RegExp(`${b} shares docs/guide\\.md, README\\.md with ${a}`));
    // AC 4: refused settings leave the ledger tip unchanged.
    tip = ledgerTip(remote);
    for (const [args, as, env, message] of [
      [['parallel.max', '3'], 'codex:w1', {}, /codex:w1 may not change parallel\.max: it is changed by a person, the owner/],
      [['parallel.lease', '3'], PERSON, {}, /set changes parallel\.max or parallel\.exclusive/],
      [['parallel.max', '0'], PERSON, {}, /parallel\.max must be a positive integer/],
      [['parallel.exclusive', '["a", 1]'], PERSON, {}, /parallel\.exclusive must be an array of strings/],
      [['parallel.max', '4'], PERSON, { HB_READONLY: '1' }, /HB_READONLY/],
    ]) {
      const r = run(project, ['set', ...args], { as, env });
      assert.equal(r.status, 1, `set ${args.join(' ')} --as ${as}`);
      assert.match(r.stderr, message);
    }
    assert.equal(ledgerTip(remote), tip);
    task(project, ['set', 'parallel.exclusive', '["README.md"]'], { as: PERSON });
    task(project, ['set', 'parallel.max', '4'], { as: PERSON });
    tip = ledgerTip(remote);
    assert.equal(task(project, ['set', 'parallel.max', '4', '--json'], { as: PERSON }).unchanged, true);
    assert.equal(ledgerTip(remote), tip);
    const hb = JSON.parse(git(remote, 'show', 'refs/heads/hb/backlog:hb.json'));
    assert.deepEqual([hb.parallel, hb.leaseHours, hb.maxRunChars], [{ exclusive: ['README.md'], max: 4 }, 24, undefined]);
    // DH-1356: off the exclusive list package.json is still a source file, so Pkg still waits for A.
    assert.ok(task(project, ['claim', pkg], { as: 'codex:w3', fail: true }).includes(`${pkg} paths overlap ${a}, claimed by codex:w1: package.json (${pkg}) and package.json (${a})`));
    // AC 6: with README.md exclusive, A and B block each other.
    // AC 5: the unclaimed draft is flagged per coarse entry; the claimed A is not.
    const findings = task(project, ['groom', '--json', '--no-fetch']).findings;
    const of = (rule) => findings.filter((f) => f.rule === rule).map((f) => `${f.task}: ${f.message}`).sort();
    assert.deepEqual(of('overlap'), [`${a}: claimed paths overlap ${b}`, `${b}: claimed paths overlap ${a}`]);
    const coarse = ['test', 'src/'].map((e) => `${draft}: ${e} covers a whole folder; list the files the task changes and adds`);
    assert.deepEqual(of('coarse-paths'), [...coarse, `${draft}: ${ROOT_NOTE}`, `${draft}: ${FORMS_NOTE}`].sort());
    for (const note of [ROOT_NOTE, FORMS_NOTE]) assert.ok(notes.includes(`note: ${draft}: ${note}`), notes);
  });

  for (const [bad, message] of [[{ max: 0 }, /hb\.json parallel\.max must be a positive integer/], [null, /hb\.json parallel must be an object/]]) {
    test(`an invalid parallel value ${JSON.stringify(bad)} committed by other means stops claim, next, next --parallel and groom`, () => {
      const { project, remote } = setup(0);
      const ledger = path.join(project, 'backlog');
      const file = path.join(ledger, 'hb.json');
      fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), parallel: bad }, null, 2)}
`);
      git(ledger, 'commit', '-qam', 'invalid parallel');
      git(ledger, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
      for (const args of [['claim', 'DH-1', '--as', 'codex:w1'], ['next', '--as', 'codex:w1'], ['next', '--parallel', '2'], ['groom']]) {
        const r = run(project, args);
        assert.equal(r.status, 1, args.join(' '));
        assert.match(r.stderr, message, args.join(' '));
      }
      // Setting the same invalid value again is refused, not reported unchanged.
      if (bad) {
        const tip = ledgerTip(remote);
        const r = run(project, ['set', 'parallel.max', '0'], { as: PERSON });
        assert.equal(r.status, 1, r.stdout);
        assert.match(r.stderr, message);
        assert.equal(ledgerTip(remote), tip);
      }
    });
  }
});
