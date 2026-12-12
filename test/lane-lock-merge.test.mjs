import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { lanePrep } from '../src/lane.mjs';
import { lockFingerprint } from '../src/resolve.mjs';
import { git } from './backlog-helpers.mjs';
import { fixture } from './lane-fixture.mjs';

const file = 'harness.lock.json';
const tasks = ['DH-1', 'DH-2'];
function lock(pi = '1', ponytail = '1', core = '1') {
  const components = { pi: { version: pi }, ponytail: { version: ponytail }, core: { version: core } };
  const bases = { parent: { version: '1', commit: 'abc' } };
  return JSON.stringify({ lockVersion: 1, fingerprint: lockFingerprint(components, bases), components, bases }, null, 2) + '\n';
}

function projectFor(second) {
  return fixture({ lock: lock(), adds: { 'DH-1': { [file]: lock('2') }, 'DH-2': { [file]: second } } }).project;
}

test('two upgrades join a landing over a newer core with only their entries and checksum changed', () => {
  const project = projectFor(lock('1', '2'));
  fs.writeFileSync(path.join(project, file), lock('1', '1', '2'));
  git(project, 'commit', '-qam', 'release core');
  git(project, 'push', '-q', 'origin', 'main');
  const prep = lanePrep(project, tasks);
  assert.deepEqual(prep.added, tasks, prep.lines.join('\n'));
  assert.equal(git(project, 'show', `${prep.head}:${file}`), lock('2', '2', '2').trimEnd());
});

test('different upgrades of the same tool leave the first intact and identify the conflict', () => {
  const project = projectFor(lock('3'));
  const prep = lanePrep(project, tasks);
  assert.deepEqual(prep.added, ['DH-1']);
  assert.deepEqual(prep.missing, ['DH-2']);
  assert.match(prep.lines.join('\n'), /DH-2: harness\.lock\.json: .*\bpi\b/);
  assert.equal(git(project, 'show', `${prep.head}:${file}`), lock('2').trimEnd());
});
