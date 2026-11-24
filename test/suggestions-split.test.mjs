// DH-719: under file_to "split" (the default) a harness suggestion goes to the local queue and nothing else leaves the machine.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { checkPublic, projectNames } from '../src/public-text.mjs';
import { appendFriction, fileImprovements } from '../src/retrospect.mjs';
import { fileSuggestions, queueFile, readQueue } from '../src/suggestions.mjs';
import { statePath } from '../src/names.mjs';

const HB = path.resolve(import.meta.dirname, '../bin/hb.mjs');
const HOME = path.join(TEST_TMP, 'home');
process.env.HB_HOME = HOME;

const ITEMS = [
  { kind: 'harness', change: 'Say which file the gate reads', evidence: 'harness.json' },
  { kind: 'project', change: 'Rename the helper', evidence: 'util.mjs' },
];
let n = 0;
// A final run record with its step's suggestion file, and a task runner that logs each call.
function stage(fileTo, { suggestions = 'file', items = ITEMS } = {}) {
  const root = fs.mkdtempSync(path.join(TEST_TMP, 'sg-'));
  const artifacts = path.join(root, 'artifacts');
  fs.mkdirSync(path.join(artifacts, 'suggestions'), { recursive: true });
  fs.writeFileSync(path.join(artifacts, 'suggestions/implement.json'), JSON.stringify(items));
  const record = { run: `run-${(n += 1)}`, artifacts, status: 'completed', nodes: { implement: 'completed' }, provenance: { task: 'DH-1' },
    settings: { improvement: { retrospective: 'off', ...(fileTo ? { file_to: fileTo } : {}), suggestions } } };
  const calls = [];
  const runTask = (args) => { calls.push(args); return { filed: true, task: 'DH-9' }; };
  const project = path.join(root, 'proj');
  fs.mkdirSync(project);
  return { project, record, calls, runTask, state: () => JSON.parse(fs.readFileSync(path.join(artifacts, 'suggestions.json'), 'utf8')) };
}
const filedTitles = (s) => s.calls.filter((a) => a[0] === 'improvement').map((a) => a[a.indexOf('--title') + 1]);
const file = (s) => fileSuggestions(s.project, s.record, { runTask: s.runTask });
const reset = () => fs.rmSync(HOME, { recursive: true, force: true });

test('by default a harness item is queued once, a project item is filed, and checking again adds nothing', () => {
  reset();
  const s = stage(undefined);
  const res = file(s);
  assert.deepEqual(filedTitles(s), ['Suggestion: Rename the helper']);
  assert.equal(res.queued, 1);
  assert.match(res.line, /, 1 queued$/);
  const row = readQueue().at(0);
  assert.deepEqual([row.kind, row.change, row.evidence, row.run, row.step, row.project], ['harness', ITEMS[0].change, 'harness.json', s.record.run, 'implement', s.project]);
  const state = s.state();
  assert.deepEqual([state['harness|Say which file the gate reads'].status, state['harness|Say which file the gate reads'].queued], ['skipped', 'queued']);
  assert.equal(state['project|Rename the helper'].status, 'filed');
  assert.equal(state['project|Rename the helper'].queued, undefined);
  file(s);
  assert.equal(readQueue().length, 1);
  assert.equal(s.calls.filter((a) => a[0] === 'improvement').length, 1);
  // A second state of the same run, as after a lost suggestions.json, still queues the item once.
  fs.rmSync(path.join(s.record.artifacts, 'suggestions.json'));
  file(s);
  assert.equal(readQueue().length, 1);
});

test('each file_to value routes a harness item as documented and a project item always to the backlog', () => {
  for (const [fileTo, queued, backlog] of [['split', 1, 0], ['upstream', 1, 0], ['both', 1, 1], ['project', 0, 1]]) {
    reset();
    const s = stage(fileTo);
    file(s);
    assert.equal(readQueue().length, queued, fileTo);
    assert.deepEqual(filedTitles(s).filter((t) => t.includes('Say which')).length, backlog, fileTo);
    assert.equal(filedTitles(s).filter((t) => t.includes('Rename')).length, 1, fileTo);
  }
});

test('the keep setting queues nothing', () => {
  reset();
  const s = stage('split', { suggestions: 'keep' });
  const res = file(s);
  assert.deepEqual(readQueue(), []);
  assert.equal(res.queued, undefined);
  assert.deepEqual(Object.values(s.state()).filter((e) => e && e.status).map((e) => e.status), ['kept', 'kept']);
});

test('a retry repeats only the destination that is incomplete', () => {
  reset();
  const s = stage('both');
  fs.mkdirSync(queueFile(), { recursive: true }); // a folder where the queue file belongs makes the append fail
  const first = file(s);
  assert.equal(first.failed, 1);
  assert.equal(s.state()['harness|Say which file the gate reads'].status, 'filed');
  fs.rmSync(queueFile(), { recursive: true });
  const callsBefore = s.calls.length;
  const second = file(s);
  assert.equal(second.failed, 0);
  assert.equal(s.calls.length, callsBefore);
  assert.equal(readQueue().length, 1);
});

test('hb suggestions lists the queue as text and as JSON and leaves it as it was', () => {
  reset();
  file(stage(undefined));
  const before = fs.readFileSync(queueFile(), 'utf8');
  const run = (...args) => spawnSync(process.execPath, [HB, 'suggestions', ...args], { cwd: TEST_TMP, encoding: 'utf8', windowsHide: true, env: { ...process.env, HB_HOME: HOME } });
  const text = run();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /Say which file the gate reads/);
  const json = JSON.parse(run('--json').stdout);
  assert.deepEqual(json.suggestions, readQueue());
  assert.equal(fs.readFileSync(queueFile(), 'utf8'), before);
});

const check = (change, evidence = 'x', names = []) => checkPublic({ change, evidence }, names);

test('the privacy check passes plain text and bare file names', () => {
  assert.deepEqual(check('Say which file the gate reads', 'harness.json'), { public: true, blocked: [] });
  assert.deepEqual(check('Read the rule', '.archon/workflows/hornbook/.shared/policy.md and .claude/skills/hb-guide/SKILL.md, .harness/bin/task.mjs'), { public: true, blocked: [] });
});

test('the privacy check names each rule that fails', () => {
  for (const [text, rule] of [
    ['Fix Acme', 'project-name'], ['See /home/me/x', 'absolute-path'], ['See ~/notes', 'absolute-path'], ['Open C:\\Users\\me', 'absolute-path'],
    ['See https://example.org/a', 'url'], ['Mail me@example.org', 'email'], ['Asked human:robert', 'actor-id'], ['Pool pool:agents', 'actor-id'],
    ['Asked human:pat,please', 'actor-id'], ['Owner (human:robert).', 'actor-id'], ['Lane pool:123', 'actor-id'], ['Ping a,claude:dh-coordinator', 'actor-id'],
    ['Closes ABC-123', 'task-id'], ['Edit src/util.mjs', 'path'],
  ]) assert.ok(check(text, 'x', ['acme']).blocked.includes(rule), text);
  assert.equal(check('Fix Acme', 'x', ['acme']).public, false);
  assert.deepEqual(check('fine', 'in ACME land', ['acme']).blocked, ['project-name']);
  assert.deepEqual(check('Fix Acme', 'x', []), { public: true, blocked: [] });
});

test('the project names come from harness.json, the folder and the origin, and short names are ignored', () => {
  const dir = path.join(TEST_TMP, 'names', 'Widgets');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'Acme-App' }));
  assert.deepEqual(projectNames(dir), ['widgets', 'acme-app']);
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true });
  git('init', '-q');
  git('remote', 'add', 'origin', 'git@github.com:Owner/repo-x.git');
  assert.deepEqual(projectNames(dir), ['widgets', 'acme-app', 'owner', 'repo-x']);
  fs.writeFileSync(path.join(dir, 'harness.json'), JSON.stringify({ name: 'ab' }));
  assert.ok(!projectNames(dir).includes('ab'));
});

test('a queued item whose text holds a private path is stored as not public with its rule', () => {
  reset();
  const s = stage(undefined, { items: [{ kind: 'harness', change: 'Fix it', evidence: 'see /tmp/x' }] });
  file(s);
  const [row] = readQueue();
  assert.deepEqual([row.public, row.blocked], [false, ['absolute-path']]);
});

test('split writes no upstream draft and still files the repeated cause on the backlog; upstream and both write one', () => {
  const run = (fileTo) => {
    const p = fs.mkdtempSync(path.join(TEST_TMP, 'retro-'));
    appendFriction(p, [{ kind: 'run', cause: 'final-gate-failed', evidence: 'a', at: 'x', detail: 'd' }, { kind: 'run', cause: 'final-gate-failed', evidence: 'b', at: 'y', detail: 'd' }]);
    const calls = [];
    const finding = { cause: 'final-gate-failed', title: 'The final gate failed', summary: 'A run failed.', repro: 'Run it.' };
    const res = fileImprovements(p, { findings: [finding], config: { retrospective: 'always', file_to: fileTo }, runTask: (a) => { calls.push(a); return { filed: true, task: 'DH-5' }; } });
    return { res, calls, drafts: fs.existsSync(statePath(p, 'upstream')) };
  };
  const split = run('split');
  assert.deepEqual([split.drafts, split.res.filed.length, split.calls.length], [false, 1, 1]);
  assert.equal(run('upstream').drafts, true);
  assert.equal(run('both').drafts, true);
});
