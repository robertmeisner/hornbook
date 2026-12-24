// DH-126: the implement and fix prompts of hornbook-task.yaml name the failure evidence of an earlier try, run only the
// checks closest to the change, and never let a time finding weaken a test. DH-2831: they start one command at a time and
// name the test files of the change together in it. The text is read from the workflow source with whitespace collapsed;
// nothing is run and no file is written.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const YAML = path.join(root, 'components/workflows/hornbook-task/hornbook-task.yaml');

// The text from a start marker up to the next end marker, whitespace collapsed to single spaces.
function section(src, from, to) {
  const start = src.indexOf(from);
  assert.ok(start >= 0, `${from} is in hornbook-task.yaml`);
  const end = src.indexOf(to, start + from.length);
  assert.ok(end > start, `${to} follows ${from} in hornbook-task.yaml`);
  return src.slice(start, end).replace(/\s+/g, ' ');
}

const nodes = (src) => ({
  // The implement node alone: the decision, wait and continued-try nodes that follow it have prompts of their own.
  implement: section(src, '  - id: implement', '  - id: implement-decision'),
  fix: section(src, '        - id: fix', '  - id: final-gate'),
});

const SHARED = [
  'a time or speed finding never justifies removing or weakening an assertion or a case',
  'make the test faster instead',
  'closest to your change',
  'one command at a time',
  'name them together in that command',
  'focused check',
  'full project checks',
  '$ARTIFACTS_DIR/checks.json',
  '$ARTIFACTS_DIR/check-<name>.log',
];
const REQUIRED = {
  implement: [...SHARED, 'null included', 'key is not null', 'in full', 'head', 'HEAD', '$ARTIFACTS_DIR/deliverables.json'],
  fix: [...SHARED, '$ARTIFACTS_DIR/reviews/', '$ARTIFACTS_DIR/deliverables.json'],
};
// DH-776: the yielded-commands rule reaches both prompts through the node core ({{policy-core}}), so the source holds it no longer.
const YIELDED = [
  'retain the complete result and any command, session or cell handle',
  'host continuation facility',
  'pending alone is not failure or a reason to duplicate work',
];
const FORBIDDEN = {
  implement: ['run only the checks this step names', '--reuse', ...YIELDED],
  fix: ['run only the checks this step names', ...YIELDED],
};

// The problems with the prompt texts, one line each; an empty list means the prompts are as DH-126 requires.
function problems(texts) {
  const out = [];
  for (const [node, phrases] of Object.entries(REQUIRED)) {
    for (const p of phrases) if (!texts[node].includes(p)) out.push(`${node}: missing "${p}"`);
  }
  for (const [node, phrases] of Object.entries(FORBIDDEN)) {
    for (const p of phrases) if (texts[node].includes(p)) out.push(`${node}: must not contain "${p}"`);
  }
  return out;
}

const real = () => nodes(fs.readFileSync(YAML, 'utf8').replace(/\r\n/g, '\n'));

test('the implement and fix prompts carry the failure evidence, closest-checks and time rules', () => {
  assert.deepEqual(problems(real()), []);
});

test('each required phrase is reported when it is removed from its prompt', () => {
  const texts = real();
  for (const [node, phrases] of Object.entries(REQUIRED)) {
    for (const p of phrases) {
      const changed = { ...texts, [node]: texts[node].replaceAll(p, '') };
      assert.ok(
        problems(changed).includes(`${node}: missing "${p}"`),
        `removing "${p}" from ${node} is reported`,
      );
    }
  }
});

test('the implement and fix prompts take the policy core by marker, not by sending the agent to the policy file', () => {
  const texts = real();
  for (const node of ['implement', 'fix']) {
    assert.equal(texts[node].split('{{policy-core}}').length - 1, 1, `${node} holds the marker once`);
    assert.ok(!texts[node].includes('.shared/policy.md'), `${node} names no policy file`);
  }
  assert.ok(texts.implement.includes('do not reread the skills'), 'a later try rereads only what it must not: the skills');
});

test('implement works from the approved task and distinguishes delivery verification', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const implement = nodes(yaml).implement;
  for (const phrase of ['approved task', 'source requirements', 'External, historical and operator-only verification belongs to delivery', 'Do not assume an unknown source requirement is complete', 'coordinator block even without a commit', 'first finish every part of the work that does not depend on it', 'A coordinator decision recorded in the run input', 'is never an ownership question']) assert.ok(implement.includes(phrase), phrase);
  assert.doesNotMatch(yaml, /criteria.json|commit sequence|design-review|design-gate/);
});

test('each task agent reads the named verified context as background', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  for (const [start, end] of [
    ['  - id: implement', '  - id: implement-result'],
    ['        - id: review', '        - id: save-review'],
    ['        - id: fix\n', '        - id: fix-check'],
  ]) {
    const prompt = section(yaml, start, end);
    assert.match(prompt, /task-context\.json/);
    assert.match(prompt, /if it is unavailable, stop and report the missing context/);
    assert.match(prompt, /canonical task controls scope, criteria and authority/);
  }
});

test('implementation, review and repair follow the outcome and real boundaries', () => {
  const yaml = fs.readFileSync(YAML, 'utf8');
  const implement = section(yaml, '  - id: implement', '  - id: implement-result');
  const review = section(yaml, '        - id: review\n', '        - id: save-review');
  const fix = section(yaml, '        - id: fix\n', '        - id: fix-check');
  for (const text of [implement, review, fix]) {
    for (const phrase of ['ordinary local implementation', 'Paths and Implementation Plan are advisory', 'proportionate related refactoring', 'Scope', 'Excluded', 'context notes cannot grant', 'secrets', 'generated']) assert.ok(text.includes(phrase), phrase);
    assert.doesNotMatch(text, /only when normative Permissions explicitly permit|without explicit permission, the listed Paths remain the boundary/);
  }
  for (const text of [implement, fix]) {
    for (const phrase of ['path-ownership', 'one batched', 'clear', 'shared', 'blocked', 'unknown', 'not a reservation']) assert.ok(text.includes(phrase), phrase);
    assert.doesNotMatch(text, /exclusive file outside this task's own claim/);
  }
});

// DH-976: the review prompt's resolved rule is the recorder's rule (repairsFrom, DH-883): the ancestor proof for every source
// head, and for a dropped lane candidate also a proper descendant of the merge's second parent that origin's task branch holds.
test('the review prompt marks a finding resolved by the recorder rule: the ancestor proof, and for a dropped lane candidate its second parent', () => {
  const review = section(fs.readFileSync(YAML, 'utf8').replace(/\r\n/g, '\n'), '        - id: review\n', '        - id: save-review');
  const ancestor = [
    'accepted-repair notes of $ARTIFACTS_DIR/run-input.json',
    "the `head` of that round's review in $ARTIFACTS_DIR/reviews/",
    'Mark a finding resolved only when git proves it: `git merge-base --is-ancestor <source head> HEAD` succeeds and the source head is not equal to HEAD',
    'For every other source head, including a merge that origin\'s task or integration branch contains, only the ancestor rule applies',
  ];
  const dropped = [
    'a dropped lane candidate: a source head that is a merge with exactly two parents',
    'neither `origin/hb/task/<task id>` nor `origin/<integration>` contains',
    'although it is not an ancestor of HEAD',
    "when HEAD differs from the merge's second parent (`<source head>^2`)",
    '`origin/hb/task/<task id>` exists and contains that second parent',
    'HEAD descends from it (`git merge-base --is-ancestor <source head>^2 HEAD`)',
    'HEAD is a proper descendant of the reviewed head the merge held',
  ];
  for (const phrase of [...ancestor, ...dropped]) assert.ok(review.includes(phrase), `the review prompt holds "${phrase}"`);
  assert.ok(!review.includes('A resolved result requires a newer descendant of the source head'), 'the stricter one-rule sentence is gone');
});
