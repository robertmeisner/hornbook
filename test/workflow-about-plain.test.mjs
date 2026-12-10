// DH-1689: every shipped workflow's and step's hb:about opens with a plain sentence a newcomer understands;
// technical detail may follow in later sentences.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { aboutProblems, readAbout } from '../src/workflow-about.mjs';

const root = path.join(import.meta.dirname, '../components/workflows');
const shipped = fs.readdirSync(root).filter((name) => !name.startsWith('.'))
  .map((name) => [name, fs.readFileSync(path.join(root, name, `${name}.yaml`), 'utf8')]);
const read = shipped.map(([name, yaml]) => [name, readAbout(yaml, name)]);

// Hyphenated step ids and workflow names are identifiers; one-word ids (load, review, fix) are ordinary words.
const ids = new Set(read.flatMap(([name, { steps }]) => [name, ...Object.keys(steps)]).filter((id) => id.includes('-')));

function firstSentence(text) {
  return text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
}

// The reasons a first sentence is not plain, [] when it is.
function notPlain(sentence) {
  return [
    [/\//, 'a path'],
    [/\b[\w-]+\.(?:json|md|ya?ml|mjs|cjs|js|txt|log|sh)\b/, 'a file name'],
    [/`/, 'a backticked command'],
    [/\bhb [a-z]/, 'an hb command'],
    [/(?:^|[\s(])--?[a-z]/, 'a flag'],
    [/\b[A-Z]{2,}-\d+\b/, 'a task id'],
  ].filter(([re]) => re.test(sentence)).map(([, why]) => why)
    .concat(sentence.split(/[^\w-]+/).filter((word) => ids.has(word)).map((id) => `the step id ${id}`));
}

test('notPlain catches each kind', () => {
  assert.deepEqual(notPlain('Checks the work and writes provenance.json.'), ['a file name']);
  assert.deepEqual(notPlain('Leaves backlog/ untouched.'), ['a path']);
  assert.deepEqual(notPlain('Starts with `hb run`.'), ['a backticked command', 'an hb command']);
  assert.deepEqual(notPlain('Waits until hb run records an answer.'), ['an hb command']);
  assert.deepEqual(notPlain('Records an answer with --answer.'), ['a flag']);
  assert.deepEqual(notPlain('Follows DH-1421.'), ['a task id']);
  assert.deepEqual(notPlain('Runs after save-proposal in hornbook-task.'), ['the step id save-proposal', 'the step id hornbook-task']);
  assert.deepEqual(notPlain('A fresh reviewer reads the change and says whether it is ready.'), []);
  assert.equal(firstSentence('Builds the task. Then writes provenance.json.'), 'Builds the task.');
});

test('every shipped workflow and step is described', () => {
  assert.ok(shipped.length > 0, 'shipped workflows found');
  for (const [name, yaml] of shipped) assert.deepEqual(aboutProblems(name, yaml), [], name);
  for (const [name, { steps }] of read) assert.ok(Object.keys(steps).length > 0, `${name}: steps found`);
});

test('every first sentence is plain', () => {
  const bad = [];
  for (const [name, { about, steps }] of read) {
    for (const [who, text] of [['the workflow', about], ...Object.entries(steps).map(([id, s]) => [`step ${id}`, s.about])]) {
      const why = notPlain(firstSentence(text ?? ''));
      if (why.length) bad.push(`${name} ${who}: ${why.join(', ')}: ${firstSentence(text)}`);
    }
  }
  assert.deepEqual(bad, []);
});
