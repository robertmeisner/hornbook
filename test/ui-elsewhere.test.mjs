// Which tasks hb ui takes for built on another computer (DH-3081): two clones of one bare store stand for two computers,
// each claims with the real backlog script, and the test gives the time of the look. What the pages say of such a build is
// in test/ui-fun-live.test.mjs, and of a project opened by its address in test/ui-remote.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, git, makeReady, setup, sharedSnapshot, task } from './backlog-helpers.mjs';
import { recordRun } from './ui-remote-fixture.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { statePath } from '../src/names.mjs';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { elsewhereReader } = await import('../src/ui-elsewhere.mjs').catch(missing);

const REF = 'refs/remotes/origin/hb/backlog', MIN = 60000, fresh = { env: { HB_FETCH_WINDOW: '0' } };
const claims = (dir) => task(dir, ['claim', 'DH-1'], { as: 'codex:w1', ...fresh });
const writes = (dir) => task(dir, ['lesson', 'A lesson', '--task', 'DH-1'], { as: 'claude:coord', ...fresh });
const both = () => sharedSnapshot('ready for either computer', () => {
  const p = setup(1);
  makeReady(p.project, 'DH-1');
  return p;
}, [import.meta.filename]);

// This computer (`here`), the other one and, for `claimed`, the time of the claim as the backlog has it.
function computers() {
  assert.equal(typeof elsewhereReader, 'function', 'hb ui tells which tasks are built on another computer');
  const { root, remote, project: here } = both(), there = clone(root, remote, 'other');
  const project = { key: 'shop', name: 'shop', dir: here, backlog: 'one' }, more = [];
  // As the page does: a fetch of the backlog, then the report at what came.
  const report = () => { fetchLedger(here); return task(here, ['report', '--no-fetch', '--json']); };
  const at = () => Date.parse(task(there, ['report', '--json'], fresh).claims[0].at);
  const ran = (dir, ms) => {
    const file = statePath(dir, 'runs.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify({ launch: 'l-1', run: 'run-1', workflow: 'hornbook-task', task: 'DH-1', at: new Date(ms).toISOString() })}\n`);
  };
  // What the page is told `minutes` after the claim; the projects of `more` stand on it too.
  const seen = (minutes, claimed = at()) => {
    const told = report(), projects = [project, ...more];
    for (const p of projects) Object.assign(p, { ledger: told.ledger, claims: told.claims });
    const read = elsewhereReader({ projects, now: () => new Date(claimed + minutes * MIN) });
    return projects.map((p) => read(p, projects).map((b) => `${b.task} ${b.holder} ${b.minutes}`));
  };
  return { root, here, there, project, more, at, ran, seen };
}
const SHOWN = (minutes) => [[`DH-1 codex:w1 ${minutes}`]], NONE = [[]];

// Each row: what happened on the two computers, and what the page then shows.
const ROWS = {
  'a claim of four minutes waits': ({ there, seen }) => { claims(there); return [seen(4), NONE]; },
  'a claim of six minutes shows': ({ there, seen }) => { claims(there); return [seen(6), SHOWN(6)]; },
  'a run started here since the claim makes it own work': ({ here, there, at, ran, seen }) => { claims(there); ran(here, at() + MIN); return [seen(6), NONE]; },
  'that run stands in the main checkout’s journal, and the page shows a linked worktree': ({ root, here, there, project, at, ran, seen }) => {
    claims(there);
    project.dir = path.join(root, 'linked');
    git(here, 'worktree', 'add', '-q', '--detach', project.dir);
    ran(here, at() + MIN);
    return [seen(6), NONE];
  },
  'a claim this computer wrote is own work without a run': ({ here, there, seen }) => { claims(here); writes(there); return [seen(60), NONE]; },
  'a claim that came by a fetch between two writes of this computer shows': ({ here, there, seen }) => { writes(here); claims(there); seen(6); writes(here); return [seen(6), SHOWN(6)]; },
  'a claim newer than the last run here shows': ({ here, there, at, ran, seen }) => { claims(there); ran(here, at() - MIN); return [seen(6), SHOWN(6)]; },
  'a recorded end after the claim ends it, an earlier one does not': ({ there, at, seen }) => {
    claims(there);
    const end = (run, ms) => recordRun(there, 'DH-1', { run, at: new Date(ms).toISOString(), startedAt: new Date(ms - MIN).toISOString(), verdict: 'blocked' });
    end('aaaaaaaa-1', at() - MIN);
    assert.deepEqual(seen(6), SHOWN(6));
    end('bbbbbbbb-1', at() + 5 * MIN);
    return [seen(6), NONE];
  },
  'a paused task is not built': ({ there, at, seen }) => { claims(there); const claimed = at(); task(there, ['pause', 'DH-1', '--reason', 'waits for a word'], { as: 'codex:w1', ...fresh }); return [seen(6, claimed), NONE]; },
  'a project opened by its address has no work of this computer and no wait': ({ here, there, project, at, ran, seen }) => { claims(there); project.remote = true; ran(here, at() + MIN); return [seen(1), SHOWN(1)]; },
  'a claim written in another checkout on the page is own work': ({ there, more, seen }) => { claims(there); more.push({ key: 'other', name: 'other', dir: there, backlog: 'one' }); return [seen(6), [[], []]]; },
  'two checkouts of one backlog show it once': ({ root, here, there, more, seen }) => { claims(there); const second = clone(root, git(here, 'remote', 'get-url', 'origin'), 'second'); more.push({ key: 'second', name: 'second', dir: second, backlog: 'one' }); return [seen(6), [...SHOWN(6), []]]; },
  'without git’s log only the journal tells own work': ({ here, seen }) => { claims(here); fs.rmSync(path.join(here, '.git/logs', REF)); return [seen(6, Date.parse(task(here, ['report', '--json'], fresh).claims[0].at)), SHOWN(6)]; },
};
for (const [name, happened] of Object.entries(ROWS)) {
  test(name, () => { const [seen, expected] = happened(computers()); assert.deepEqual(seen, expected); });
}

test('a report of an older task script, which names no claims, gives no build', () => {
  const { project } = computers();
  assert.deepEqual(elsewhereReader({ projects: [project], now: () => new Date() })(project, [project]), []);
});
