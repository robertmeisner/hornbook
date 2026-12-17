// hornbook-adjudicate evidence cited as a bare full commit id, for a finding about a commit as a whole (DH-2313,
// issue 292): the save step accepts it when it names a commit, and refuses it with a reason otherwise.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { evidenceProblems } from '../components/backlog/lib/adjudicate.mjs';
import { git, tmp } from './backlog-helpers.mjs';

// A repository with one commit C holding a.md.
const repo = tmp();
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'maintenance.auto', 'false');
fs.writeFileSync(path.join(repo, 'a.md'), 'one\n');
git(repo, 'add', '-A');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'one');
const C = git(repo, 'rev-parse', 'HEAD');
const blob = git(repo, 'rev-parse', 'HEAD:a.md');
const artifacts = tmp();
const problems = (ref) => evidenceProblems({ findings: [{ receipt: 'r.json', finding: 'B1', evidence: [ref] }] }, { artifacts, repo });

test('a bare full commit id of an existing commit is accepted evidence', () => {
  assert.match(C, /^[0-9a-f]{40}$/);
  assert.deepEqual(problems(C), []);
});

test('a full-length id that is not a commit in the repository does not resolve', () => {
  const unknown = 'f'.repeat(40);
  assert.deepEqual(problems(unknown), [`r.json#B1: evidence ${unknown} does not resolve in the project`]);
  assert.deepEqual(problems(blob), [`r.json#B1: evidence ${blob} does not resolve in the project`]);
});

test('a short bare hash stays an unknown form', () => {
  const short = C.slice(0, 7);
  const out = problems(short);
  assert.equal(out.length, 1);
  assert.ok(out[0].startsWith(`r.json#B1: evidence ${short} is neither evidence/<file> nor <commit>:<path>[:<line>]`), out[0]);
  assert.ok(out[0].includes('nor a full <commit> id'), out[0]);
});
