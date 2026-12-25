// DH-2962: hb task save and hb task edit store a head that every YAML reader accepts, whatever somebody typed into it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseTask, validHead } from '../components/backlog/lib/format.mjs';
import { fixtures, git, task, taskPath, tmp, writeJsonFile } from './backlog-helpers.mjs';
import { strictHead } from './strict-head.mjs';

const ME = 'claude:coord';
const TITLE = `"Fast" lane: Pat's board #1`;
const ENVIRONMENT = 'Node 24: "no" network # none';
const stored = (project) => git(path.join(project, 'backlog'), 'show', `HEAD:${path.relative(path.join(project, 'backlog'), taskPath(project, 'DH-1')).replaceAll('\\', '/')}`);
const type = (project, change) => { const file = taskPath(project, 'DH-1'); fs.writeFileSync(file, change(fs.readFileSync(file, 'utf8'))); };

test('a saved head with a quotation mark, a colon and a repeated field is valid, and every value reads back as typed', () => {
  const { project } = fixtures.tasks(1);
  type(project, (t) => t.replace(/^title: .*$/m, `# kept remark\ntitle: ${TITLE}`)
    .replace(/^environment: .*$/m, `environment: ${ENVIRONMENT}`)
    .replace(/^permissions: .*$/m, 'permissions: first\npermissions: @sara may look'));
  const typed = parseTask(fs.readFileSync(taskPath(project, 'DH-1'), 'utf8')).meta;
  task(project, ['save', 'DH-1'], { as: ME });
  const text = stored(project);
  const head = strictHead(text);
  assert.deepEqual([head.title, head.environment, head.permissions], [TITLE, ENVIRONMENT, '@sara may look']);
  assert.deepEqual(parseTask(text).meta, typed);
  assert.match(text, /^# kept remark$/m);
  assert.equal(task(project, ['save', 'DH-1'], { as: ME }).split('\n')[0], 'DH-1 unchanged');
});

test('a valid list on one line stays as typed, and one that a strict reader refuses is written validly', () => {
  const card = (list) => `---\nid: DH-1\nexpected_children: ${list}\n---\n\nText\n`;
  for (const list of ['[]', "['DH-7', 'DH-8']", "[DH-7, 'Pat''s: one, two']"]) assert.equal(validHead(card(list)), card(list));
  for (const [list, items] of [['[@sara, DH-8]', ['@sara', 'DH-8']], ['[a: b, #c]', ['a: b', '#c']]]) {
    assert.deepEqual(strictHead(validHead(card(list))).expected_children, items);
  }
});

test('an edit from a file repairs the whole head, and an old card nobody edited stays as it is', () => {
  const { project } = fixtures.tasks(1);
  const backlog = path.join(project, 'backlog');
  type(project, (t) => t.replace(/^title: .*$/m, `title: ${TITLE}`));
  git(backlog, 'commit', '-qam', 'An old card');
  git(backlog, 'push', '-q', 'origin', 'HEAD:hb/backlog');
  const old = stored(project);
  assert.throws(() => strictHead(old), /strict reader refuses: title/);
  assert.equal(task(project, ['save', 'DH-1'], { as: ME }).split('\n')[0], 'DH-1 unchanged');
  assert.equal(stored(project), old);
  task(project, ['edit', 'DH-1', '--file', writeJsonFile(tmp(), 'edit.json', { environment: ENVIRONMENT })], { as: ME });
  const head = strictHead(stored(project));
  assert.deepEqual([head.title, head.environment], [TITLE, ENVIRONMENT]);
});
