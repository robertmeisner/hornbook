// Which tasks hb ui takes for built on another computer (DH-3081): two clones of one bare store stand for two computers,
// each claims with the real backlog script, and the test gives the time of the look. The rows of one test share its
// computers, as they cost the most time here, and each row names its own failure. What the pages say of such a build is in
// test/ui-fun-live.test.mjs, and of a project opened by its address in test/ui-remote.test.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { clone, git, makeReady, setup, sharedSnapshot, task } from './backlog-helpers.mjs';
import { recordRun } from './ui-remote-fixture.mjs';
import { fetchLedger } from '../components/backlog/lib/ledger.mjs';
import { commonDir, recordFetch } from '../components/backlog/lib/cache.mjs';
import { runRoute } from '../src/task-branch.mjs';
import { statePath } from '../src/names.mjs';

const missing = (e) => { if (e.code === 'ERR_MODULE_NOT_FOUND') return {}; throw e; };
const { elsewhereReader } = await import('../src/ui-elsewhere.mjs').catch(missing);

const REF = 'refs/remotes/origin/hb/backlog', MIN = 60000, fresh = { env: { HB_FETCH_WINDOW: '0' } };
const claims = (dir, id) => task(dir, ['claim', id], { as: 'codex:w1', ...fresh });
const writes = (dir, id) => task(dir, ['lesson', 'A lesson', '--task', id], { as: 'claude:coord', ...fresh });
const OWN = '.git/hb/own-claims'; // where the backlog script notes the claims it writes
const SHOWN = (minutes) => [`codex:w1 ${minutes}`], NONE = [];

// Two computers and four tasks that either can take; `here` is the one whose page is looked at.
function computers() {
  const { root, remote, project: here } = sharedSnapshot('ready for either computer', () => {
    const p = setup(4);
    for (const id of ['DH-1', 'DH-2', 'DH-3', 'DH-4']) makeReady(p.project, id);
    return p;
  }, [import.meta.filename]);
  return { root, remote, here, there: clone(root, remote, 'other') };
}
const page = (dir, more) => ({ key: path.basename(dir), name: path.basename(dir), dir, backlog: 'one', ...more });
// When the task was claimed, as the backlog has it.
const at = (dir, id) => Date.parse(task(dir, ['report', '--json'], fresh).claims.find((c) => c.id === id).at);
// A page of these projects, asked again and again as hb ui is: what it says of a task `minutes` after its claim. It fetches
// the backlog of the first project and reads the report at what came. `last` is when, in minutes after the claim, that
// backlog was last read; it is read at the time of the look unless a row says otherwise.
function looks(...projects) {
  assert.equal(typeof elsewhereReader, 'function', 'hb ui tells which tasks are built on another computer');
  let ms;
  const read = elsewhereReader({ projects, now: () => new Date(ms) });
  return (id, minutes, claimed, last = minutes) => {
    fetchLedger(projects[0].dir);
    const told = task(projects[0].dir, ['report', '--no-fetch', '--json']);
    const from = claimed ?? Date.parse(told.claims.find((c) => c.id === id)?.at);
    ms = from + minutes * MIN;
    for (const { dir } of projects) if (from) readAt(dir, from + last * MIN);
    for (const p of projects) Object.assign(p, { ledger: told.ledger, claims: told.claims });
    const says = projects.map((p) => read(p, projects).filter((b) => b.task === id).map((b) => `${b.holder} ${b.minutes}${b.quiet === undefined ? '' : `, nothing heard for ${b.quiet}`}`));
    return says.length > 1 ? says : says[0];
  };
}
// The backlog of this checkout counts as read at `ms`.
function readAt(dir, ms) {
  const { now } = Date;
  Date.now = () => ms;
  try { recordFetch(commonDir(dir), runRoute(dir).key); } finally { Date.now = now; }
}
const look = (dir, id, minutes) => looks(page(dir))(id, minutes);
const ran = (dir, id, ms) => {
  const file = statePath(dir, 'runs.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify({ launch: 'l-1', run: `run-${ms}`, workflow: 'hornbook-task', task: id, at: new Date(ms).toISOString() })}\n`);
};

test('two computers of one project', async (t) => {
  const { root, remote, here, there } = computers(), seen = looks(page(here)), row = (name, fn) => t.test(name, fn);
  claims(there, 'DH-1');
  const claimed = at(there, 'DH-1');
  await row('a claim of four minutes waits', () => assert.deepEqual(seen('DH-1', 4), NONE));
  await row('a claim of six minutes shows', () => assert.deepEqual(seen('DH-1', 6), SHOWN(6)));
  // DH-3104: the heartbeat is written now, so its time is the last moment at which the claim alone would be too old.
  await row('a claim of seven hours is quiet, and one that its holder renewed is not', () => {
    assert.deepEqual(seen('DH-1', 420), ['codex:w1 420, nothing heard for 420']);
    task(there, ['heartbeat', 'DH-1'], { as: 'codex:w1', ...fresh });
    const renewed = Date.parse(task(there, ['report', '--json'], fresh).claims.find((c) => c.id === 'DH-1').seen);
    assert.ok(renewed > claimed, 'the report gives the time of the last record');
    assert.deepEqual([seen('DH-1', 360, renewed), seen('DH-1', 361, renewed)], [SHOWN(360), ['codex:w1 361, nothing heard for 361']]);
  });
  // DH-3105: while the remote does not answer nothing can be heard, so the hours count to the last reading.
  await row('a claim of 30 minutes stays at work while the backlog cannot be read again', () => {
    claims(there, 'DH-2');
    assert.deepEqual(seen('DH-2', 400, undefined, 30), SHOWN(400), 'the last reading came right after it');
    assert.deepEqual(seen('DH-2', 400, undefined, 399), ['codex:w1 400, nothing heard for 399'], 'a newer reading brought no sign');
  });
  await row('a claim newer than the last run here shows', () => { ran(here, 'DH-1', claimed - MIN); assert.deepEqual(seen('DH-1', 6), SHOWN(6)); });
  await row('two checkouts of one backlog show it once', () => assert.deepEqual(looks(page(here), page(clone(root, remote, 'second')))('DH-1', 6), [SHOWN(6), NONE]));
  await row('a claim written in another checkout on the page is own work', () => assert.deepEqual(looks(page(here), page(there))('DH-1', 6), [NONE, NONE]));
  await row('a run started here since the claim makes it own work, also on the page of a linked worktree', () => {
    const linked = path.join(root, 'linked');
    git(here, 'worktree', 'add', '-q', '--detach', linked);
    ran(here, 'DH-1', claimed + MIN);
    assert.deepEqual([seen('DH-1', 6), look(linked, 'DH-1', 6)], [NONE, NONE]);
  });
  await row('a project opened by its address has no work of this computer and no wait', () => assert.deepEqual(looks(page(here, { remote: true }))('DH-1', 1), SHOWN(1)));

  await row('a claim this computer wrote is own work without a run', () => { claims(here, 'DH-2'); writes(there, 'DH-2'); assert.deepEqual(seen('DH-2', 60), NONE); });
  await row('a claim that came by a fetch between two writes of this computer shows', () => { writes(here, 'DH-3'); claims(there, 'DH-3'); seen('DH-3', 6); writes(here, 'DH-3'); assert.deepEqual(seen('DH-3', 6), SHOWN(6)); });
  await row('a recorded end after the claim ends it, an earlier one does not', () => {
    const from = at(there, 'DH-3'), end = (run, ms) => recordRun(there, 'DH-3', { run, at: new Date(ms).toISOString(), startedAt: new Date(ms - MIN).toISOString(), verdict: 'blocked' });
    end('aaaaaaaa-1', from - MIN);
    assert.deepEqual(seen('DH-3', 6), SHOWN(6));
    end('bbbbbbbb-1', from + 5 * MIN);
    assert.deepEqual(seen('DH-3', 6), NONE);
  });
  // The remote runs the fetch when it has taken the push and has not answered yet.
  await row('a claim is own work although the page fetched it before the push was answered', () => {
    const hook = path.join(remote, 'hooks/post-receive'), at = (dir) => dir.split(path.sep).join('/');
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, `#!/bin/sh\nunset $(git rev-parse --local-env-vars)\ngit -C "${at(here)}" fetch -q origin\n`, { mode: 0o755 });
    claims(here, 'DH-4');
    fs.rmSync(hook);
    assert.doesNotMatch(git(here, 'reflog', '-1', '--format=%gs', REF), /push/, 'the fetch came first');
    assert.deepEqual(seen('DH-4', 6), NONE);
  });
  await row('a claim of an older task script, which noted none, is own work by git’s log, and without the log only the journal tells', () => {
    fs.rmSync(path.join(here, OWN), { force: true });
    assert.deepEqual(look(here, 'DH-2', 6), NONE);
    fs.rmSync(path.join(here, '.git/logs', REF));
    assert.deepEqual(look(here, 'DH-2', 6), SHOWN(6));
  });
});

test('other ways to stand on the project', async (t) => {
  const { root, remote, there } = computers(), row = (name, fn) => t.test(name, fn);
  claims(there, 'DH-1');
  const early = clone(root, remote, 'early');
  await row('the first write of a fresh clone hides no build that was under way before it', () => { writes(early, 'DH-1'); assert.deepEqual(look(early, 'DH-1', 6), SHOWN(6)); });
  await row('a claim that cannot be noted is written all the same, and git’s log tells it', () => {
    fs.rmSync(path.join(early, OWN), { force: true });
    fs.mkdirSync(path.join(early, OWN), { recursive: true });
    claims(early, 'DH-2');
    assert.deepEqual(look(early, 'DH-2', 6), NONE);
  });
  await row('a claim written in a linked worktree of a shallow clone is own work', () => {
    const shallow = clone(root, remote, 'shallow', ['--depth', '1']), linked = path.join(root, 'linked');
    git(shallow, 'worktree', 'add', '-q', '--detach', linked);
    claims(linked, 'DH-3');
    assert.deepEqual(look(shallow, 'DH-3', 6), NONE);
  });
  await row('on a private workflow remote an own claim is own work and one from elsewhere shows', () => {
    const kept = path.join(root, 'private.git'), routed = clone(root, remote, 'routed');
    fs.cpSync(remote, kept, { recursive: true });
    git(routed, 'remote', 'add', 'hb-private', kept.split(path.sep).join('/'));
    fs.writeFileSync(path.join(routed, 'hornbook.json'), JSON.stringify({ name: 'shop', version: '1.0.0', checks: 'none', workflowRemote: 'hb-private' }));
    claims(routed, 'DH-4');
    const seen = looks(page(routed));
    assert.deepEqual([seen('DH-4', 6), seen('DH-1', 6)], [NONE, SHOWN(6)]);
  });
  await row('a paused task is not built', () => {
    const claimed = at(there, 'DH-1');
    task(there, ['pause', 'DH-1', '--reason', 'waits for a word'], { as: 'codex:w1', ...fresh });
    assert.deepEqual(looks(page(early))('DH-1', 6, claimed), NONE);
  });
  await row('of a report of an older task script, which names no last record, the time of the claim counts', () => {
    const { ledger, claims: [{ id, actor, at }] } = task(there, ['report', '--json'], fresh), project = page(early, { remote: true, ledger, claims: [{ id, actor, at }] });
    const quiet = (hours) => { const ms = Date.parse(at) + hours * 60 * MIN; readAt(early, ms); return elsewhereReader({ projects: [project], now: () => new Date(ms) })(project, [project]).map((b) => b.quiet ?? null); };
    assert.deepEqual([quiet(6), quiet(7)], [[null], [420]]);
  });
  await row('a report of an older task script, which names no claims, gives no build', () => {
    const project = page(early);
    assert.deepEqual(elsewhereReader({ projects: [project], now: () => new Date() })(project, [project]), []);
  });
});
