// When hb ui takes a project for one that is worked on from another computer (DH-3077): two clones of one bare store stand
// for two computers, git's own dates say on which day each of them wrote, and nothing waits. What the pages then say is in
// test/ui-fun-model.test.mjs and test/ui-fun-live.test.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, git, setup, task } from './backlog-helpers.mjs';
import { statePath } from '../src/names.mjs';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { remoteModeReader } = await import('../src/ui-remote-mode.mjs').catch(missing);

const REF = 'refs/remotes/origin/hb/backlog';
// Hour `h` after the first of January 2035, later than the day the shared stores of the tests were made.
const at = (h) => new Date(Date.UTC(2035, 0, 1, h)), days = (n) => n * 24;
const dated = (h) => { const date = `${at(h).getTime() / 1000} +0000`; return { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }; };
// A backlog write of this computer and its fetch of what the other one wrote, both by hb itself.
const writes = (dir, h) => task(dir, ['lesson', `A lesson of hour ${h}`, '--task', 'DH-1'], { as: 'claude:coord', env: { ...dated(h), HB_FETCH_WINDOW: '0' } });
const fetches = (dir, h) => task(dir, ['list', '--json'], { env: { ...dated(h), HB_FETCH_WINDOW: '0' } });
// The other computer's write is made with git alone, as hb puts the present time on a record and takes no other.
const writesThere = (dir, h) => {
  const own = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...dated(h) } }).trim();
  own('fetch', '-q', 'origin', `+refs/heads/hb/backlog:${REF}`);
  own('push', '-q', 'origin', `${own('commit-tree', `${REF}^{tree}`, '-p', REF, '-m', `hour ${h}`)}:refs/heads/hb/backlog`);
};
const runs = (dir, h) => {
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ launch: `l-${h}`, run: `run-${h}`, workflow: 'hornbook-task', at: at(h).toISOString() })}\n`);
};

// This computer (`here`) and the other one. `listed` is what Archon's run list holds here.
function computers() {
  assert.equal(typeof remoteModeReader, 'function', 'hb ui tells whether a project is worked on from another computer');
  const { root, remote, project: here } = setup(1), there = clone(root, remote, 'other');
  const listed = [], project = { dir: here, backlog: 'one' };
  const mode = (projects = [project]) => remoteModeReader({ projects, ownRuns: async () => ({ runs: listed }) })(project);
  return { here, there, listed, project, mode };
}
// This computer wrote and ran on day 1, and the other one on day 13.
function elsewhere() {
  const both = computers();
  writes(both.here, days(1));
  runs(both.here, days(1));
  writesThere(both.there, days(13));
  fetches(both.here, days(13) + 1);
  return both;
}

test('a project is in remote mode when only another computer has worked on it for more than a day, until this one writes or runs', async () => {
  const { here, there, project } = elsewhere(), read = remoteModeReader({ projects: [project], ownRuns: async () => ({ runs: [] }) });
  const fetched = new Date(Number(fs.readFileSync(path.join(here, '.git/hb/last-fetch'), 'utf8'))).toISOString();
  assert.deepEqual(await read(project), { fetched }, 'it says when its backlog was last read');
  writes(here, days(13) + 2);
  assert.equal(await read(project), null, 'a backlog write here ends it at the next look');
  writesThere(there, days(16));
  fetches(here, days(16) + 1);
  assert.ok((await read(project))?.fetched, 'it comes back once the work goes on there alone');
  runs(here, days(16) + 2);
  assert.equal(await read(project), null, 'a run started here ends it at the next look');
});

const HERE = {
  'a run at work here': ({ listed }) => { listed.push({ id: 'a', status: 'running' }); },
  'an open landing here': ({ here }) => {
    fs.mkdirSync(statePath(here, 'integration/lane'), { recursive: true });
    fs.writeFileSync(statePath(here, 'integration/lane/current.json'), JSON.stringify({ id: 'lane-1', steps: [{ task: 'DH-1', merge: 'a1' }] }));
  },
  'a second checkout on this computer that is worked in': async ({ project, there, mode }) => {
    runs(there, days(13));
    assert.equal(await mode([project, { dir: there, backlog: 'one' }]), null);
    assert.ok((await mode([project, { dir: there, backlog: 'another' }]))?.fetched, 'another backlog says nothing of this one');
    return true;
  },
};
for (const [name, change] of Object.entries(HERE)) {
  test(`a project never gets remote mode with ${name}`, async () => {
    const both = elsewhere();
    assert.ok((await both.mode())?.fetched, 'without it the project is in remote mode');
    if (!await change(both)) assert.equal(await both.mode(), null);
  });
}

test('a project never gets remote mode while somebody works here by hand alone, or with both computers at work within a day', async () => {
  const { here, there, mode } = computers();
  writes(here, days(1));
  assert.equal(await mode(), null, 'only backlog writes of this computer, and no run journal');
  runs(here, days(5));
  writesThere(there, days(6));
  fetches(here, days(6) + 1);
  assert.equal(await mode(), null, 'a run here on the day of the other computer’s write');
});

test('a project without a shared backlog never gets remote mode', async () => {
  const { here, mode } = computers();
  runs(here, days(1));
  git(here, 'update-ref', '-d', REF);
  assert.equal(await mode(), null);
});

test('a run that has stood paused since the work moved away does not end remote mode', async () => {
  const { listed, mode } = elsewhere();
  listed.push({ id: 'a', status: 'paused' });
  assert.ok((await mode())?.fetched);
});

const DARK = {
  'git keeps no log of the shared backlog': (here) => fs.rmSync(path.join(here, '.git/logs', REF)),
  'the run journal cannot be read': (here) => { fs.rmSync(statePath(here, 'runs.jsonl')); fs.mkdirSync(statePath(here, 'runs.jsonl')); },
};
for (const [name, darken] of Object.entries(DARK)) {
  test(`remote mode is not claimed when ${name}`, async () => {
    const { here, mode } = elsewhere();
    darken(here);
    assert.deepEqual(await mode(), { unclear: true });
  });
}
