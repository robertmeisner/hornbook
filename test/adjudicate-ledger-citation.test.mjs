// hornbook-adjudicate evidence cited as `ledger:<path>[:<line>]` (DH-2297, issue 288): the save step reads it at the
// ledger commit the run's selection.json names, and refuses it with a reason when that commit is not available.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evidenceProblems } from '../components/backlog/lib/adjudicate.mjs';
import { git, tmp } from './backlog-helpers.mjs';

// A repository whose commit C holds tasks/dh-1.md (2 lines), and an artifacts folder beside it.
const repo = tmp();
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'maintenance.auto', 'false');
fs.mkdirSync(path.join(repo, 'tasks'));
fs.writeFileSync(path.join(repo, 'tasks/dh-1.md'), 'one\ntwo\n');
git(repo, 'add', '-A');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'ledger');
const C = git(repo, 'rev-parse', 'HEAD');

const artifacts = (selection) => {
  const dir = tmp();
  if (selection) fs.writeFileSync(path.join(dir, 'selection.json'), JSON.stringify(selection));
  return dir;
};
const problems = (art, ref) => evidenceProblems({ findings: [{ receipt: 'r.json', finding: 'B1', evidence: [ref] }] }, { artifacts: art, repo });

test('ledger:<path>:<line> resolves at the ledger commit selection.json names, with the commit form line check', () => {
  const art = artifacts({ ledger: C, findings: [] });
  assert.deepEqual(problems(art, 'ledger:tasks/dh-1.md:1'), []);
  assert.deepEqual(problems(art, 'ledger:tasks/dh-1.md'), []);
  assert.deepEqual(problems(art, 'ledger:tasks/dh-1.md:9'), ['r.json#B1: evidence ledger:tasks/dh-1.md:9: line 9 is past the end of the file']);
  assert.deepEqual(problems(art, 'ledger:tasks/none.md'), ['r.json#B1: evidence ledger:tasks/none.md does not resolve in the project']);
});

test('ledger:<path> without a readable selection.json or a hexadecimal ledger is refused with the reason', () => {
  const none = problems(artifacts(null), 'ledger:tasks/dh-1.md:1');
  assert.equal(none.length, 1);
  assert.match(none[0], /^r\.json#B1: evidence ledger:tasks\/dh-1\.md:1: .*selection\.json/);
  const bad = problems(artifacts({ ledger: 'hb/backlog' }), 'ledger:tasks/dh-1.md:1');
  assert.equal(bad.length, 1);
  assert.match(bad[0], /selection\.json.*hexadecimal/);
});
