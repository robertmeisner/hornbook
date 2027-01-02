// DH-2740 (issue 404): in a clone with cut-off history git cannot confirm a landing, so hb names the fetch that brings the
// history back, in the status, the next step, the start screen and the brief, and never sends anyone to land the work again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brief } from '../src/brief.mjs';
import { advance, fixtures, git, makeReady, sharedSnapshot, task, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { PRIVATE, privateRoute } from './private-route-fixture.mjs';

process.env.HB_FETCH_WINDOW = '0';

const COORD = 'claude:coord', CLAIMANT = 'codex:w1';
const HOUR = 3600 * 1000;
const COMPONENT = fileURLToPath(new URL('../components/backlog', import.meta.url));
const FETCH = 'git fetch --unshallow origin';

// DH-1 landed and waits for its acceptance; DH-2 is reviewed and really waits for its landing.
const landedPair = () => sharedSnapshot('shallow clone landed pair', () => {
  const p = fixtures.tasks(2);
  for (const [id, stage] of [['DH-1', 'ACCEPTANCE'], ['DH-2', 'VERIFY']]) {
    makeReady(p.project, id);
    task(p.project, ['claim', id], { as: CLAIMANT });
    advance(p.project, id, stage);
  }
  return p;
});
// A clone of the newest commit only. Git ignores --depth for a clone by path, so it reads a file:// address,
// with the literal path: a private workflow remote takes no percent escape.
const shallow = (root, remote, options = []) => {
  const dir = path.join(root, 'shallow');
  git(root, 'clone', '-q', '--depth', '1', ...options, decodeURI(pathToFileURL(remote).href), dir);
  for (const [key, value] of [['user.name', 'tester'], ['user.email', 'tester@example.com'], ['core.autocrlf', 'false'], ['maintenance.auto', 'false']]) git(dir, 'config', key, value);
  fs.cpSync(COMPONENT, path.join(dir, '.harness/bin'), { recursive: true });
  assert.equal(git(dir, 'rev-parse', '--is-shallow-repository'), 'true');
  return dir;
};
const commitsOnMain = (project, n) => {
  git(project, 'checkout', '-q', 'main');
  for (let i = 0; i < n; i++) git(project, 'commit', '-q', '--allow-empty', '-m', `later ${i}`);
  git(project, 'push', '-q', 'origin', 'main');
};
const status = (dir, id) => task(dir, ['status', id, '--json']);
const reasons = (dir, id) => status(dir, id).gates.find((g) => g.into === 'ACCEPTANCE').reasons;

test('a landed task in a shallow clone names the fetch, and is at ACCEPTANCE after it', () => {
  for (const later of [0, 2]) {
    const { root, remote, project } = landedPair();
    commitsOnMain(project, later);
    const dir = shallow(root, remote);
    const found = reasons(dir, 'DH-1');
    assert.equal(found.length, 1, `${later} later commits: ${found.join('; ')}`);
    const command = /git fetch --unshallow \S+/.exec(found[0])?.[0];
    assert.equal(command, FETCH, found[0]);
    assert.match(task(dir, ['status', 'DH-1']), /git fetch --unshallow origin/);
    execSync(command, { cwd: dir, stdio: 'ignore', windowsHide: true });
    assert.equal(status(dir, 'DH-1').stage, 'ACCEPTANCE', `${later} later commits`);
  }
});

test('start and brief in a shallow clone propose the fetch, not a lane', () => {
  const { root, remote } = landedPair();
  const dir = shallow(root, remote);
  const head = task(dir, ['status', 'DH-1', '--json']).reviewedHead;
  task(dir, ['land-yes', `DH-1@${head}`], { as: COORD });
  task(dir, ['land-yes', 'DH-1', '--take-back', '--reason', 'a doubt'], { as: COORD });
  const step = (id, as) => task(dir, ['next-step', id], { as });
  const start = task(dir, ['start'], { as: COORD });
  const own = start.slice(start.indexOf('next, for DH-1 at VERIFY:'));
  assert.match(own, new RegExp(`^next, for DH-1 at VERIFY:\\n {2}DH-1 .*${FETCH}`));
  assert.doesNotMatch(start, /hb lane prep/);
  const text = task(dir, ['brief']);
  assert.match(text, new RegExp(`DH-1 VERIFY .*${FETCH}`));
  assert.doesNotMatch(text, /DH-1 VERIFY verify: integrate|hb task land-yes DH-1/);
  for (const as of [COORD, CLAIMANT, 'human:robert', 'claude:reviewer']) {
    assert.match(step('DH-1', as), new RegExp(FETCH), as);
    assert.doesNotMatch(step('DH-1', as), /hb lane|hb deliver|integrate it/, as);
  }
  assert.match(step('DH-2', COORD), /^next: hb lane prep DH-2$/m);
});

test('the best next moves leave out a landed task', () => {
  const { root, remote } = landedPair();
  const dir = shallow(root, remote);
  const review = task(dir, ['history', '--task', 'DH-2', '--json']).history.filter((r) => r.type === 'review').at(-1);
  const now = new Date(Date.parse(review.at) + 3 * HOUR).toISOString();
  const result = brief(dir, { fetch: false, now, as: COORD, archon: { runs: () => ({ runs: [] }), get: () => ({}) },
    monitor: { pump: { state: 'idle', reason: 'test' }, settings: { builds: 2, grooms: 1, land: false } } });
  const [first] = result.nextMoves;
  assert.equal(first?.command, 'hb lane prep DH-2', JSON.stringify(result.nextMoves));
  assert.match(first.reason, /^DH-2 has waited 3h 00m/);
  assert.equal(result.flow.oldestVerify.task, 'DH-2');
});

test('on a private route the fetch names the private remote', () => {
  const p = landedPair();
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{}\n');
  git(p.project, 'checkout', '-q', 'main');
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'manifest');
  git(p.project, 'push', '-q', 'origin', 'main');
  const { privateRepo } = privateRoute(p);
  const dir = shallow(p.root, privateRepo, ['-o', PRIVATE]);
  git(dir, 'remote', 'add', 'origin', p.publicRepo ?? p.remote);
  assert.deepEqual(reasons(dir, 'DH-1').map((r) => /git fetch --unshallow \S+/.exec(r)?.[0]), [`git fetch --unshallow ${PRIVATE}`]);
  assert.match(task(dir, ['next-step', 'DH-1'], { as: COORD }), new RegExp(`git fetch --unshallow ${PRIVATE}`));
});

// DH-2848: with every branch but only its newest commit, git cannot count a task's own commits either.
test('a shallow clone of all branches names the fetch for landed and other work', () => {
  const { root, remote, project } = landedPair();
  commitsOnMain(project, 2);
  const dir = shallow(root, remote, ['--no-single-branch']);
  assert.equal(status(dir, 'DH-1').stage, 'VERIFY', JSON.stringify(status(dir, 'DH-1').gates.at(-1)));
  assert.match(task(dir, ['status', 'DH-1']), new RegExp(FETCH));
  assert.match(task(dir, ['next-step', 'DH-1'], { as: COORD }), new RegExp(FETCH));
  const [reason, ...more] = status(dir, 'DH-2').gates.find((g) => g.into === 'REVIEW').reasons;
  assert.match(reason, new RegExp(`^cannot compare .*${FETCH}`));
  assert.deepEqual(more, []);
  assert.match(task(dir, ['status', 'DH-2']), new RegExp(FETCH));
  execSync(FETCH, { cwd: dir, stdio: 'ignore', windowsHide: true });
  assert.equal(status(dir, 'DH-1').stage, 'ACCEPTANCE');
  assert.equal(status(dir, 'DH-2').stage, 'VERIFY');
});

test('a write in a shallow clone leaves the card of a task that was sent back as it is (DH-3136)', () => {
  const { root, remote, project } = landedPair();
  task(project, ['reject', 'DH-1', '--to', 'REVIEW', '--reason', 'look again', '--channel', 'chat: no'], { as: 'human:robert' });
  commitsOnMain(project, 2);
  const dir = shallow(root, remote, ['--no-single-branch']);
  const card = () => /^status: (\w+)$/m.exec(git(remote, 'grep', '-h', '^status:', 'hb/backlog', '--', 'tasks/dh-1 *'))[1];
  assert.equal(card(), 'REVIEW');
  assert.equal(status(dir, 'DH-1').stage, 'IMPLEMENTING', 'the shallow clone reads another stage');
  task(dir, ['new', 'Another task'], { as: COORD });
  assert.equal(card(), 'REVIEW');
});

test('on a private route a shallow clone of all branches names the private remote', () => {
  const p = landedPair();
  fs.writeFileSync(path.join(p.project, 'harness.json'), '{}\n');
  git(p.project, 'checkout', '-q', 'main');
  git(p.project, 'add', 'harness.json');
  git(p.project, 'commit', '-qm', 'manifest');
  git(p.project, 'push', '-q', 'origin', 'main');
  const { privateRepo } = privateRoute(p);
  const dir = shallow(p.root, privateRepo, ['-o', PRIVATE, '--no-single-branch']);
  git(dir, 'remote', 'add', 'origin', p.remote);
  assert.equal(status(dir, 'DH-1').stage, 'VERIFY');
  for (const id of ['DH-1', 'DH-2']) assert.deepEqual(task(dir, ['status', id]).match(/git fetch --unshallow \S+/g), [`git fetch --unshallow ${PRIVATE}`], id);
});

test('a complete clone keeps its reasons', () => {
  const { project } = landedPair();
  const integrated = git(project, 'rev-parse', 'origin/main'), reviewedHead = git(project, 'rev-parse', 'origin/hb/task/DH-2');
  // The task branch's head is no ancestor of main, so the range is wrong.
  task(project, ['record', 'DH-2', 'verify', '--file', writeJsonFile(tmp(), 'v.json', { integrated, integration: 'main', range: { base: reviewedHead, head: integrated }, reviewedHead, checks: [{ name: 'test', exitCode: 0 }] })], { as: COORD });
  assert.ok(reasons(project, 'DH-2').includes('the compared range base is not an ancestor of its head'), JSON.stringify(reasons(project, 'DH-2')));
  assert.match(task(project, ['next-step', 'DH-2'], { as: COORD }), /^next: hb lane prep DH-2$/m);
  assert.equal(status(project, 'DH-1').stage, 'ACCEPTANCE');
});
