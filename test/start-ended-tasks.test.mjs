// DH-2627: hb task start reads finished (DONE or CLOSED) tasks from the store hb task brief keeps (DH-2294), and either
// command fills it for the other. Every case runs the command itself, in-process.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { commonDir } from '../components/backlog/lib/cache.mjs';
import { advance, link, makeReady, run, setup, snapshot, task, taskPath } from './backlog-helpers.mjs';

const NOW = '2000-01-01T00:00:00.000Z';
const OPEN = ['DH-4', 'DH-5', 'DH-6'];
const ACTORS = ['claude:coord', 'human:robert', 'codex:w1', 'claude:newcomer', undefined];

// DH-1 DONE; DH-2 CLOSED while paused; DH-3 their parent, so DONE; DH-4 READY and depending on DH-1; DH-5 paused; DH-6 open.
const fixture = () => snapshot('start ended tasks', () => {
  const p = setup(6);
  const { project } = p;
  for (const id of ['DH-1', 'DH-2']) link(project, id, 'DH-3');
  const file = taskPath(project, 'DH-4');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('dependencies: []', 'dependencies:\n  - DH-1'));
  task(project, ['save', 'DH-4', '--json'], { as: 'claude:coord' });
  makeReady(project, 'DH-1');
  task(project, ['claim', 'DH-1'], { as: 'codex:w1' });
  advance(project, 'DH-1', 'DONE');
  makeReady(project, 'DH-4');
  for (const id of ['DH-2', 'DH-5']) task(project, ['pause', id, '--reason', 'hold'], { as: 'claude:coord' });
  task(project, ['close', 'DH-2', '--kind', 'obsolete', '--reason', 'No longer needed.'], { as: 'human:robert' });
  return p;
}).project;

const read = (project, cmd, { as, json = false, env } = {}) => {
  const res = run(project, [cmd, '--no-fetch', '--now', NOW, ...(json ? ['--json'] : [])], { as, env });
  assert.equal(res.status, 0, res.stderr);
  return res.stdout;
};
// Every screen: each actor's text and JSON.
const screens = (project, env) => ACTORS.flatMap((as) => [read(project, 'start', { as, env }), read(project, 'start', { as, env, json: true })]);
const storeFiles = (project) => {
  const root = path.join(commonDir(project), 'hb/cache');
  return (fs.existsSync(root) ? fs.readdirSync(root) : []).map((d) => path.join(root, d, 'brief-ended.json')).filter((f) => fs.existsSync(f));
};
const dropStore = (project) => { for (const f of storeFiles(project)) fs.rmSync(f); };
// The screens worked out from scratch: no stored file, and a read-only cache that writes none.
const scratch = (project) => { dropStore(project); return screens(project, { HB_TASK_CACHE: 'read' }); };

// The ids one start works out. deriveTask puts each result, the only values with an id and gates, into a Map memo; the
// command gives its memo to nobody, so the Map itself is watched for that one call.
function workedOut(project, as = 'claude:coord') {
  const ids = new Set();
  const { set } = Map.prototype;
  Map.prototype.set = function (key, value) {
    if (value?.id === key && Array.isArray(value.gates)) ids.add(key);
    return set.call(this, key, value);
  };
  try { read(project, 'start', { as }); } finally { Map.prototype.set = set; }
  return [...ids].sort();
}

test('a second start works out only the open tasks', () => {
  const project = fixture();
  dropStore(project);
  assert.deepEqual(workedOut(project), ['DH-1', 'DH-2', 'DH-3', ...OPEN]);
  assert.deepEqual(workedOut(project), OPEN);
  assert.deepEqual(workedOut(project, 'human:robert'), OPEN);
});

test('a start after only a brief works out only the open tasks', () => {
  const project = fixture();
  dropStore(project);
  read(project, 'brief');
  assert.deepEqual(workedOut(project), OPEN);
});

test('a start that names nobody fills the store too', () => {
  const project = fixture();
  dropStore(project);
  read(project, 'start');
  assert.deepEqual(workedOut(project), OPEN);
});

test('the start screen is the same with an empty, a filled, a deleted and a damaged store', () => {
  const project = fixture();
  const want = scratch(project);
  assert.deepEqual(storeFiles(project), [], 'a read-only cache writes no store');
  assert.match(want[2], /hb task resume DH-5/, 'the paused open task is offered to the person');
  assert.deepEqual(screens(project), want);
  assert.equal(storeFiles(project).length, 1);
  assert.deepEqual(screens(project), want);
  dropStore(project);
  assert.deepEqual(screens(project), want);
  for (const damaged of ['{not json', '{"common":1,"entries":[]}']) {
    fs.writeFileSync(storeFiles(project)[0], damaged);
    assert.deepEqual(screens(project), want);
  }
});

test('a reopened task is worked out again and shown as from scratch', () => {
  const project = fixture();
  read(project, 'start', { as: 'claude:coord' });
  task(project, ['reopen', 'DH-2', '--channel', 'chat: bring it back'], { as: 'human:robert' });
  assert.ok(workedOut(project).includes('DH-2'));
  const stored = screens(project);
  assert.deepEqual(stored, scratch(project));
});
