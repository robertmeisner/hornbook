// DH-1116 (from DH-1113's split): the paused hint of hb task status names the coordinator's words-form resume, so an
// agent records a person's decision from the chat instead of handing them a command.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixtures, refine, task, writeJsonFile } from './backlog-helpers.mjs';
import { removeFolder } from './remove-folder.mjs';
import { TEST_TMP } from './temp-root.mjs';

test('a paused agent-owned task whose handover names a person gives the coordinator the words-form resume', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'human:robert', { po: 'claude:coord', owner: 'claude:coord', coordinator: 'claude:coord' });
  task(project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: 'claude:coord' });
  const nextAction = () => task(project, ['status', 'DH-1', '--json']).actionable.next_action;
  // No person can lift it yet: the hint stays as it was.
  assert.doesNotMatch(nextAction(), /--person/);
  const dir = fs.mkdtempSync(path.join(TEST_TMP, 'hb-dh1116-'));
  try {
    const authorization = { owner: 'human:robert', delegate: 'claude:coord', roles: ['po', 'owner', 'coordinator'], tasks: ['DH-1'],
      words: 'Appoint claude:coord to these roles.', source: 'owner chat 2026-11-20 message 7' };
    task(project, ['handover', 'DH-1', '--authorization', writeJsonFile(dir, 'auth.json', authorization)], { as: 'claude:coord' });
  } finally { removeFolder(dir); }
  const hint = nextAction();
  assert.match(hint, /^The PO, owner or delegated human must resume DH-1 with hb task resume DH-1 --channel "<channel>" --as <actor>;/);
  assert.ok(hint.includes('hb task resume DH-1 --person human:robert --words "<their exact words>" --source "<where and when they said them>" --as claude:coord'), hint);
});

// DH-1118: the sentence's full stop stays outside the printed command, so a copied command records under the real actor.
test('the paused hint prints the words-form resume command with nothing glued to its --as actor', () => {
  const { project } = fixtures.tasks(1);
  refine(project, 'DH-1', 'human:robert', { po: 'claude:coord', owner: 'human:robert', coordinator: 'claude:coord' });
  task(project, ['pause', 'DH-1', '--reason', 'owner hold'], { as: 'claude:coord' });
  const hint = task(project, ['status', 'DH-1', '--json']).actionable.next_action;
  const command = hint.match(/`(hb task resume DH-1 --person [^`]*)`/)?.[1];
  assert.ok(command, hint);
  assert.equal(command.split(' ').at(-2), '--as');
  assert.equal(command.split(' ').at(-1), 'claude:coord');
});
