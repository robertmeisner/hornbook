// DH-1496: hb brief counts the optimisation log's active entries and those overdue for a re-test or archive.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TEST_TMP } from './temp-root.mjs';
import { brief, briefText } from '../src/brief.mjs';
import { git, setup, task } from './backlog-helpers.mjs';

process.env.HB_HOME = path.join(TEST_TMP, 'home');
process.env.HB_FETCH_WINDOW = '0';
const COORD = 'claude:coord';
// Half-life 7 (the default): 15 days gives a weight of 0.226, below the 0.25 flag; the same day gives 1.
const NOW = '2026-11-20T12:00:00.000Z';
const archon = { runs: () => ({ runs: [] }), get: () => ({}) };
const LINE = /^ {2}optimisation: /m;
const add = (p, option, date) => task(p, ['optimise', 'add', '--option', option, '--effect', 'faster', '--status', 'works',
  '--evidence', 'measured', '--date', date, '--json'], { as: COORD });
const read = (p) => brief(p, { fetch: false, now: NOW, archon });

const { project, remote, root } = setup(0);

test('no optimisation log: no line and no counts', () => {
  const r = read(project);
  assert.equal(r.optimisation, undefined);
  assert.doesNotMatch(briefText(r, NOW), LINE);
});

test('the brief counts active entries and the overdue ones', () => {
  add(project, 'option one', '2026-11-05');
  add(project, 'option two', '2026-11-05');
  add(project, 'option three', '2026-11-20');
  const r = read(project);
  assert.deepEqual(r.optimisation, { active: 3, overdue: 2 });
  assert.match(briefText(r, NOW), /^ {2}optimisation: 3 active, 2 overdue for a re-test or archive \(hb task optimise list\)$/m);
});

test('an unreadable log says why and leaves the other parts', () => {
  const clone = path.join(fs.mkdtempSync(path.join(root, 'ledger-')), 'ledger');
  git(root, 'clone', '-q', '-b', 'hb/backlog', remote, clone);
  fs.appendFileSync(path.join(clone, 'optimisation.jsonl'), 'this is not json\n');
  git(clone, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qam', 'Corrupt log');
  git(clone, 'push', '-q', 'origin', 'HEAD:refs/heads/hb/backlog');
  git(project, 'fetch', '-q', 'origin');
  const r = read(project);
  assert.match(r.optimisation?.unavailable ?? '', /JSON/);
  assert.equal(r.backlog.unavailable, undefined, 'the backlog part is read');
  assert.equal(r.goals.unavailable, undefined, 'the goals part is read');
  assert.match(briefText(r, NOW), /^ {2}optimisation: unavailable: .*JSON/m);
});
