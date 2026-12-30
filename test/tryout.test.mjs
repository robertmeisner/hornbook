// DH-3069: hornbook-tryout sends two or three searchers and one refuter to use a reviewed change, and lists only the faults
// the refuter confirmed. Its scripts are fed fixture answers here: local fixture project, no network, no model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { advance, git, makeProject, makeReady, refine, sharedSnapshot, task, tmp } from './backlog-helpers.mjs';
import { prepareRun } from '../src/run-prepare.mjs';
import { parseNodes } from '../src/models.mjs';
import { checkTryoutStart, tryoutLines } from '../src/tryout.mjs';

Object.assign(process.env, { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'gc.auto', GIT_CONFIG_VALUE_0: '0', GIT_CONFIG_KEY_1: 'maintenance.auto', GIT_CONFIG_VALUE_1: 'false' });

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT = path.join(ROOT, 'components/workflows/.shared/tryout.mjs');
const YAML = path.join(ROOT, 'components/workflows/hornbook-tryout/hornbook-tryout.yaml');
const COORD = 'claude:coord';
const readJson = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const put = (dir, name, value) => {
  fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
  fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value));
};
const script = (cwd, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_ACTOR: '' } });
const passes = (cwd, ...args) => {
  const res = script(cwd, ...args);
  assert.equal(res.status, 0, res.stderr);
  return res.stdout.trim();
};

// One task per stage the start check tells apart. Each of them changes one document and nothing else.
const STAGES = { 'DH-1': 'REVIEW', 'DH-2': 'VERIFY', 'DH-3': 'ACCEPTANCE', 'DH-4': 'DONE' };
function claimed(p, id, { on, ...fields } = {}) {
  task(p, ['new', `Explain ${id}`], { as: COORD });
  refine(p, id, COORD, { path: `docs/${id.toLowerCase()}`, description: `Readers of the page learn what ${id} is.`, ...fields });
  makeReady(p, id);
  task(p, ['claim', id, ...(on ? ['--on', on] : [])], { as: 'codex:w1' });
}
const built = () => sharedSnapshot('tryout', () => {
  const p = makeProject();
  task(p.project, ['init', '--prefix', 'DH'], { as: COORD });
  for (const [id, stage] of Object.entries(STAGES)) {
    claimed(p.project, id);
    advance(p.project, id, stage);
  }
  return p;
}, [fileURLToPath(import.meta.url)]);
let shared;
const project = () => (shared ??= built()).project;

test('hb starts a tryout only for a task with a reviewed change that is not finished', () => {
  const p = project();
  const start = (id) => () => prepareRun(p, 'hornbook-tryout', '', { task: id, actor: COORD });
  assert.throws(() => prepareRun(p, 'hornbook-tryout', '', {}), /hornbook-tryout needs --task.*hb run hornbook-tryout --task <id>/s);
  assert.throws(start('DH-1'), /DH-1 has no reviewed change yet \(it is at REVIEW\).*start the tryout again/s);
  assert.throws(start('DH-4'), /DH-4 is finished \(DONE\).*new task/s);
  for (const id of ['DH-2', 'DH-3']) {
    checkTryoutStart(id, (args) => task(p, args));
    // The fixture has no installed release, so a start that passes the check stops there and at nothing of the tryout.
    assert.throws(start(id), (e) => !/tryout|reviewed change|finished/.test(e.message), id);
  }
});

test('a task that changed only a document is loaded with its change, its base and its aim, and without a test command', () => {
  const p = project();
  for (const id of ['DH-2', 'DH-3']) {
    const out = tmp();
    passes(p, 'load', out, `${id}\nProvider profile: claude-personal x`);
    const change = readJson(out, 'change.json');
    const shown = task(p, ['show', id, '--json']);
    assert.deepEqual([change.task, change.base, change.head], [id, shown.derived.batchBaseline, shown.derived.reviewedHead]);
    assert.deepEqual(change.files, [`docs/${id.toLowerCase()}/${id}.txt`]);
    assert.deepEqual([change.title, change.description, change.acceptance], [`Explain ${id}`, `Readers of the page learn what ${id} is.`, ['It works']]);
    assert.deepEqual(Object.keys(change).filter((k) => /test|check|command/i.test(k)), []);
  }
  const early = script(p, 'load', tmp(), 'DH-1');
  assert.equal(early.status, 1);
  assert.match(early.stderr, /DH-1 is at REVIEW/);
});

test('a task branch that took in other work before its review is loaded with its own change only', () => {
  const p = built().project;
  const loaded = (id) => {
    const out = tmp();
    passes(p, 'load', out, id);
    return readJson(out, 'change.json');
  };
  const own = (id) => [`docs/${id.toLowerCase()}/${id}.txt`];
  claimed(p, 'DH-5');
  claimed(p, 'DH-6');
  // Another task lands after both claims, and each branch merges it before its review, as hb task refresh does.
  git(p, 'checkout', '-q', '-B', 'other', 'origin/main');
  fs.writeFileSync(path.join(p, 'other.txt'), 'another task\n');
  git(p, 'add', 'other.txt');
  git(p, 'commit', '-qm', 'another task lands');
  git(p, 'push', '-q', 'origin', 'HEAD:main');
  const landed = git(p, 'rev-parse', 'HEAD');
  for (const id of ['DH-5', 'DH-6']) {
    advance(p, id, 'REVIEW');
    git(p, 'merge', '-q', '--no-ff', '-m', 'refresh', landed);
    git(p, 'push', '-q', 'origin', `HEAD:hb/task/${id}`);
    advance(p, id, 'VERIFY');
    // This clone last saw the integration branch before that landing; load asks the remote.
    git(p, 'update-ref', 'refs/remotes/origin/main', `${landed}~1`);
    const change = loaded(id);
    assert.deepEqual([change.base, change.files], [landed, own(id)], `${id} at VERIFY`);
  }
  // DH-6 lands by a merge, so the integration branch holds its reviewed head: their merge base is that head itself.
  const { head } = loaded('DH-6');
  git(p, 'checkout', '-q', '-B', 'landing', landed);
  git(p, 'merge', '-q', '--no-ff', '-m', 'integrate DH-6', head);
  git(p, 'push', '-q', 'origin', 'HEAD:main');
  const integrated = git(p, 'rev-parse', 'HEAD');
  const notes = tmp();
  put(notes, 'v.json', { integrated, integration: 'main', range: { base: landed, head: integrated }, reviewedHead: head, checks: [{ name: 'test', exitCode: 0 }] });
  task(p, ['record', 'DH-6', 'verify', '--file', path.join(notes, 'v.json')], { as: COORD });
  assert.equal(task(p, ['show', 'DH-6', '--json']).derived.stage, 'ACCEPTANCE');
  const change = loaded('DH-6');
  assert.deepEqual([change.base, change.head, change.files], [landed, head, own('DH-6')], 'DH-6 at ACCEPTANCE');
  // A task started on DH-5's reviewed branch begins at that start commit: DH-5's change is not its own.
  const first = loaded('DH-5').head;
  claimed(p, 'DH-7', { on: 'DH-5', dependencies: '[DH-5]' });
  advance(p, 'DH-7', 'VERIFY');
  const early = loaded('DH-7');
  assert.deepEqual([early.base, early.files], [first, own('DH-7')], 'DH-7 started on DH-5');
});

const VIEWS = [{ name: 'a newcomer', task: 'follow the page' }, { name: 'what must not get through', task: 'feed it wrong input' }, { name: 'readers of the output', task: 'read each line' }];
const found = (title) => ({ title, severity: 'should', steps: ['open the page'], expected: 'a total', happened: 'no total', seen: 'seen' });
const answer = (finding, more = {}) => ({
  finding, verdict: 'confirmed', reason: 'it happens each time', severity: 'blocker', steps: ['open the page', 'read line 3'], expected: 'the total', happened: 'an empty line',
  seen: 'seen', inBase: 'no', baseNote: '', repair: { tried: false, note: 'the page has to be written anew' }, ...more,
});

// The artifacts of a run whose searchers answered: searches holds one list of titles per searcher, null for one that failed.
function searched(searches, { cwd = null } = {}) {
  const out = tmp();
  put(out, 'provenance.json', { run: 'run-1', baseline: cwd ? git(cwd, 'rev-parse', 'HEAD') : null });
  put(out, 'change.json', { task: 'DH-2', title: 'Explain DH-2', version: 'v1', base: 'b'.repeat(40), head: 'c'.repeat(40), files: ['docs/a.md'] });
  put(out, 'viewpoints.json', { viewpoints: VIEWS.slice(0, searches.length) });
  searches.forEach((titles, i) => titles && put(out, `searches/${i + 1}.json`, { used: 'read the page', findings: titles.map(found) }));
  return out;
}

test('the list holds only what the refuter confirmed, and counts every other finding with its reason', () => {
  const out = searched([['No total', 'Wrong colour', 'Slow page'], ['Accepts a blank'], null]);
  assert.equal(passes(out, 'collect', out), 'findings');
  put(out, 'repairs/2-1.patch', 'diff --git a/a b/a\n');
  put(out, 'refutation.json', { answers: [
    answer('1-1'),
    answer('1-2', { verdict: 'refuted', reason: 'the colour is the one the task asks for' }),
    answer('2-1', { severity: 'should', inBase: 'yes', repair: { tried: true, note: 'refuses a blank; the page then says why' } }),
  ] });
  passes(out, 'save', out);
  const list = readJson(out, 'proposal.json');
  assert.deepEqual(list.faults.map((f) => f.id), ['1-1', '2-1']);
  // The refuter's own steps, words and severity stand in the list, not the searcher's.
  assert.deepEqual([list.faults[0].title, list.faults[0].severity, list.faults[0].steps, list.faults[0].happened], ['No total', 'blocker', ['open the page', 'read line 3'], 'an empty line']);
  assert.deepEqual(list.leftOut.map((l) => [l.id, l.why, l.reason]), [
    ['1-2', 'refuted', 'the colour is the one the task asks for'], ['1-3', 'unanswered', 'the refuter gave no answer'],
  ]);
  assert.deepEqual(list.counts, { found: 4, listed: 2, refuted: 1, unanswered: 1, incomplete: 0, searchers: 3, unfinished: 1 });
  // A tried repair is its own patch file, named with the hash of its bytes.
  assert.deepEqual(list.faults[1].repair, { patch: 'repairs/2-1.patch', sha256: createHash('sha256').update('diff --git a/a b/a\n').digest('hex'), note: 'refuses a blank; the page then says why' });
  assert.deepEqual(list.faults[0].repair, { none: 'the page has to be written anew' });

  // hb run --check says the same in plain words, and never reads the failed searcher as one that found nothing.
  const lines = tryoutLines({ workflow: 'hornbook-tryout', artifacts: out, gates: { 'final-gate': 'completed' } }).join('\n');
  for (const said of [/2 faults held up.*2 findings left out/, /blocker.*No total/, /open the page.*read line 3/, /Expected: the total/, /Happened: an empty line/, /base has it too/,
    /Wrong colour.*refuted.*the colour is the one the task asks for/, /Slow page.*no answer/, /readers of the output.*did not finish/]) assert.match(lines, said);
  // The path stands as this system writes it, with backslashes on Windows.
  assert.ok(lines.includes(path.join(out, 'repairs', '2-1.patch')), lines);
  // A list the final gate refused is not shown as one that holds.
  // A searcher failed: the list is complete, but only a passed run is confirmed.
  assert.match(lines, /cannot be confirmed.*start the tryout again.*hb run hornbook-tryout --task \S+ --as <you>.*its owner.*hb task reject \S+ --to REVIEW .*hb task record \S+ review --file/);
  assert.doesNotMatch(lines, /--digest/);
  assert.doesNotMatch(tryoutLines({ workflow: 'hornbook-tryout', artifacts: out, gates: { 'final-gate': 'failed' } }).join('\n'), /No total/);
  // A list that a counted receipt already holds names the receipt, and nothing asks for a confirmation.
  const kept = tryoutLines({ workflow: 'hornbook-tryout', artifacts: out, verdict: 'passed', gates: { 'final-gate': 'completed' }, adjudicated: { receipt: 'receipts/T-1/x-adjudication-1.json' } }).join('\n');
  assert.match(kept, /No total/);
  assert.match(kept, /receipts\/T-1\/x-adjudication-1\.json/);
  assert.doesNotMatch(kept, /--digest|--set-aside|only your confirmation/);
  assert.equal(tryoutLines({ workflow: 'hornbook-recheck', artifacts: out, gates: {} }), null);
});

test('a refuter that never answered confirms nothing, a claimed repair without its patch is none, and a half answer is left out', () => {
  const silent = searched([['No total'], []]);
  passes(silent, 'collect', silent);
  passes(silent, 'save', silent);
  assert.deepEqual(readJson(silent, 'proposal.json').counts, { found: 1, listed: 0, refuted: 0, unanswered: 1, incomplete: 0, searchers: 2, unfinished: 0 });

  const half = searched([['No total', 'Blank'], []]);
  passes(half, 'collect', half);
  put(half, 'refutation.json', { answers: [answer('1-1', { steps: [], expected: ' ' }), answer('1-2', { repair: { tried: true, note: 'one line' } })] });
  passes(half, 'save', half);
  const list = readJson(half, 'proposal.json');
  assert.deepEqual(list.leftOut, [{ id: '1-1', viewpoint: 'a newcomer', title: 'No total', why: 'incomplete', reason: 'the refuter confirmed it without its steps, expected' }]);
  assert.match(list.faults[0].repair.none, /left no patch/);
});

test('nothing to refute costs no refuter, and a tryout without one finished searcher has no result', () => {
  const clean = searched([[], []]);
  assert.equal(passes(clean, 'collect', clean), 'none');
  passes(clean, 'save', clean);
  assert.deepEqual(readJson(clean, 'proposal.json').faults, []);
  const none = searched([null, null]);
  const res = script(none, 'collect', none);
  assert.equal(res.status, 1);
  assert.match(res.stderr, /no searcher finished/);
});

test('two or three points of view are taken and any other number is refused', () => {
  const choose = (n) => { const out = tmp(); put(out, 'viewpoints.json', { viewpoints: [...VIEWS, VIEWS[0]].slice(0, n) }); return script(out, 'viewpoints', out); };
  assert.deepEqual([2, 3].map((n) => choose(n).stdout.trim()), ['two', 'three']);
  for (const n of [1, 4]) assert.match(choose(n).stderr, /2 or 3 points of view/);
});

// A run in a real checkout whose list is complete, for the final gate.
function finished() {
  const cwd = tmp();
  git(cwd, 'init', '-q', '-b', 'main');
  git(cwd, 'config', 'user.name', 'tester');
  git(cwd, 'config', 'user.email', 'tester@example.com');
  put(cwd, 'docs/a.md', 'a\n');
  put(cwd, 'backlog/tasks/a.md', 'a\n');
  const commit = () => { git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'x'); };
  commit();
  const out = searched([['No total'], ['Accepts a blank']], { cwd });
  passes(cwd, 'collect', out);
  put(out, 'repairs/1-1.patch', 'diff\n');
  put(out, 'refutation.json', { answers: [answer('1-1', { repair: { tried: true, note: 'adds the total' } }), answer('2-1', { verdict: 'refuted' })] });
  passes(cwd, 'save', out);
  return { cwd, out, commit };
}

test('the final gate passes a complete list and refuses one that lacks a part of a fault or a finding', () => {
  const { cwd, out } = finished();
  passes(cwd, 'check', out);
  const whole = readJson(out, 'proposal.json');
  const refused = (change, why) => {
    const list = structuredClone(whole);
    change(list);
    put(out, 'proposal.json', list);
    const res = script(cwd, 'check', out);
    assert.equal(res.status, 1, String(why));
    assert.match(res.stderr, why);
  };
  for (const key of ['title', 'steps', 'expected', 'happened', 'severity', 'seen', 'inBase', 'repair']) refused((l) => { delete l.faults[0][key]; }, new RegExp(`1-1 lacks .*${key}`));
  refused((l) => { l.faults[0].inBase = 'unknown'; }, /1-1 lacks .*baseNote/);
  refused((l) => { l.faults[0].repair = { patch: 'repairs/1-1.patch', note: 'x' }; }, /1-1 lacks .*repair/);
  refused((l) => { l.leftOut[0].reason = ''; }, /2-1 .*without a reason/);
  refused((l) => { l.leftOut = []; }, /2-1 is missing/);
  refused((l) => { l.counts.refuted = 0; }, /counts/);
  put(out, 'proposal.json', whole);
  put(out, 'repairs/1-1.patch', 'another\n');
  assert.match(script(cwd, 'check', out).stderr, /1-1 lacks .*repair/);
});

test('the final gate refuses a run that changed a file or the backlog, committed or not', () => {
  for (const file of ['docs/a.md', 'backlog/tasks/a.md']) {
    const { cwd, out, commit } = finished();
    put(cwd, file, 'changed\n');
    assert.match(script(cwd, 'check', out).stderr, new RegExp(`changed the project.*${path.basename(file)}`, 's'));
    commit();
    assert.match(script(cwd, 'check', out).stderr, /changed the project.*commit/s);
  }
});

test('every model step starts fresh and may not change the checkout; a failed searcher cannot stop the others', () => {
  const text = fs.readFileSync(YAML, 'utf8');
  const { lines, nodes } = parseNodes(text);
  const value = (node, key) => lines[node.keys.find((k) => k.name === key)?.line]?.split(':').slice(1).join(':').trim();
  const ai = nodes.filter((n) => n.ai);
  assert.deepEqual(ai.map((n) => n.id), ['choose', 'search-1', 'search-2', 'search-3', 'refute']);
  for (const n of ai) assert.deepEqual([value(n, 'context'), value(n, 'mutates_checkout')], ['fresh', 'false'], n.id);
  const body = (id) => { const from = text.search(new RegExp(`^  - id: ${id}\\b`, 'm')); const next = text.slice(from + 5).search(/^ {2}- id: /m); return text.slice(from, next < 0 ? undefined : from + 5 + next); };
  // Archon fails a step that reads the output of a failed one, even under all_done, so these read the saved files.
  for (const id of ['collect', 'save-proposal', 'final-gate']) {
    assert.match(body(id), /^ {4}trigger_rule: all_done$/m, id);
    assert.doesNotMatch(body(id), /\.output/, id);
  }
  assert.match(body('search-3'), /when: "\$viewpoints\.output == 'three'"/);
  // The three searchers do the same work from another point of view, and nobody but a reader uses a document.
  const search = (n) => body(`search-${n}`).replace(/^[\s\S]*?prompt: \|\n/, '').replaceAll(`searcher ${n}`, 'searcher N').replace(`entry ${n} `, 'entry N ');
  assert.equal(search(1), search(2));
  assert.equal(search(1), search(3));
  for (const id of ['choose', 'search-1', 'refute']) assert.match(body(id), /readers, viewers or listeners/, id);
  // DH-3070: a program started under the run's own id reads it as part of this run, and a test helper that is told no
  // folder writes into the person's cache.
  for (const { id } of ai) {
    const line = body(id).split('\n').find((l) => /unset/.test(l) && /HB_, ARCHON_/.test(l)) ?? '';
    assert.match(line, /WORKFLOW_ID/, id);
    assert.match(body(id), /HB_TEST_TMP and HB_TEST_FIXTURES [^.]*inside your (own )?folder/, id);
  }
});
