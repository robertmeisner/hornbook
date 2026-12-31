// DH-1720 (issue #181): only a person lifts a pause, so the next step of a paused agent-owned task names only people as
// resumers and gives the agent coordinator the words form, and `hb task help pause` says how that person's words are
// recorded. Who may resume does not change: the agent's own resume is still refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixtures, refine, run, task, tmp, writeJsonFile } from './backlog-helpers.mjs';

const condition = (project, id) => task(project, ['status', id, '--json']).condition;

// DH-2's po, owner and coordinator are claude:coord, with an accepted handover naming human:robert; DH-2 is paused.
function setup() {
  const { project } = fixtures.tasks(2);
  refine(project, 'DH-2', 'human:robert', { po: 'claude:coord', owner: 'claude:coord', coordinator: 'claude:coord' });
  const authorization = { owner: 'human:robert', delegate: 'claude:coord', roles: ['po', 'owner', 'coordinator'], tasks: ['DH-2'],
    words: 'Appoint claude:coord to po, owner and coordinator for DH-2.', source: 'owner chat 2026-12-09' };
  task(project, ['handover', 'DH-2', '--authorization', writeJsonFile(tmp(), 'authorization.json', authorization)], { as: 'claude:coord' });
  task(project, ['pause', 'DH-2', '--reason', 'owner hold'], { as: 'claude:coord' });
  return project;
}

test('the paused next step names the human owner and the words form, never the agent PO or owner (AC #2)', () => {
  const project = setup();
  const res = run(project, ['next-step', 'DH-2'], { as: 'claude:coord' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /human:robert/);
  assert.match(res.stdout, /hb task resume DH-2 --person human:robert --words /);
  assert.doesNotMatch(res.stdout, /\(claude:coord\)/);
});

test('the agent coordinator still may not resume by itself, and the human owner\'s words recorded by it lift the pause (AC #3)', () => {
  const project = setup();
  const refused = run(project, ['resume', 'DH-2', '--channel', 'chat: lift the pause'], { as: 'claude:coord' });
  assert.equal(refused.status, 1, refused.stdout);
  assert.match(refused.stderr, /may not resume/);
  assert.match(refused.stderr, /hb task land-yes DH-2 --take-back/);
  assert.equal(condition(project, 'DH-2'), 'PAUSED');

  const words = run(project, ['resume', 'DH-2', '--person', 'human:robert', '--words', 'Resume DH-2.', '--source', 'owner chat 2026-12-09'], { as: 'claude:coord' });
  assert.equal(words.status, 0, words.stderr);
  assert.equal(condition(project, 'DH-2'), null);
});

test('hb task help pause says only a person lifts a pause and how its words are recorded; help scope-change does not (AC #4)', () => {
  const { project } = fixtures.tasks(1);
  const pause = run(project, ['help', 'pause']);
  assert.equal(pause.status, 0, pause.stderr);
  const lines = pause.stdout.split('\n');
  const usage = lines.findIndex((l) => /^ {2}pause <id> --reason R/.test(l));
  assert.ok(usage >= 0, pause.stdout);
  const under = lines[usage + 1] ?? '';
  assert.match(under, /^ {3,}.*lifted only by a person/);
  for (const flag of ['--person', '--words', '--source']) assert.ok(under.includes(flag), under);
  assert.match(pause.stdout, /hb task land-yes <id> --take-back/);
  assert.doesNotMatch(run(project, ['help', 'scope-change']).stdout, /lifted only by a person/);
});
