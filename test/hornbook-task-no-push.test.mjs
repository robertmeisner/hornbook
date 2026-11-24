// DH-138: a build commits on the task branch and never pushes it. hb run publishes a claimed task's branch when its run
// passes, and the commit checks count from the run's start commit, not from origin's task branch. These are text checks
// on the component sources: the hornbook-task prompts and commit checks, the drafting guidance and the documents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { guideText } from './guide-text.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
const YAML = read('components/workflows/hornbook-task/hornbook-task.yaml');
const FIELDS = read('components/workflows/.shared/task-fields.md');
const NO_MERGE = 'do not merge, rebase, pull or cherry-pick another branch';
const NO_PUSH = 'Never push the task branch: commit on this branch only. For a claimed task, hb run tries to publish the branch to origin when the run passes.';
const FIX_LAST = 'Fix any failures in the latest $ARTIFACTS_DIR/post-fix/<round>/checks.json and its check logs as well as these review findings, run the checks closest to the change, then commit: $review.output.blockers';
const lastLine = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean).at(-1);

// The text of a node, from its `- id:` line to the next node (two to eight spaces, then `- id:`).
function node(src, id) {
  const lines = src.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^ *- id: ${id}( |$)`).test(l));
  assert.ok(start >= 0, `node ${id} is in hornbook-task.yaml`);
  let end = start + 1;
  while (end < lines.length && !/^ {2,8}- id: /.test(lines[end])) end++;
  return lines.slice(start, end).join('\n');
}

test('the implement and fix prompts say never to push, and keep the rule against merging', () => {
  const implement = node(YAML, 'implement');
  const fix = node(YAML, 'fix');
  for (const [id, text] of [['implement', implement], ['fix', fix]]) {
    assert.ok(text.includes(NO_PUSH), `${id} prompt says never to push the task branch`);
    assert.ok(text.includes('Integration-target merges already on the task branch before this run are allowed. During this run,'));
    assert.ok(text.includes(NO_MERGE), `${id} prompt keeps the rule against merging`);
  }
  assert.equal(lastLine(fix), FIX_LAST);
  assert.match(node(YAML, 'review'), /existence of a prior integration merge is not itself a defect/);
  assert.match(node(YAML, 'review'), /git show --remerge-diff/);
});

test('commit checks count from the run\'s artifacts folder, never from origin\'s task branch', () => {
  const lines = YAML.split('\n').filter((l) => l.includes('gate.mjs commits'));
  assert.equal(lines.length, 3, lines.join('\n'));
  assert.match(read('components/workflows/.shared/gate.mjs'), /\[process\.argv\[1\], 'commits', outDir\]/);
  assert.match(read('components/workflows/.shared/gate.mjs'), /\[process\.argv\[1\], 'checks', outDir, 'implement'\]/);
  for (const line of lines) {
    assert.ok(line.includes('gate.mjs commits "$ARTIFACTS_DIR"'), line);
    assert.doesNotMatch(line, /origin\//, line);
  }
  assert.doesNotMatch(YAML, /gate\.mjs commits "origin\//);
});

test('the drafting guidance asks no implementer push and states the publish rule', () => {
  assert.doesNotMatch(FIELDS, /Local remote push only/);
  assert.ok(FIELDS.includes('A task never asks the implementer to push the task branch'), 'the guidance says a task never asks for a push');
  assert.ok(FIELDS.includes('hb run --check <run-id>'), 'the guidance names the retry');
  const permissions = FIELDS.split('\n').find((l) => l.startsWith('- **permissions:**'));
  assert.ok(permissions, 'task-fields.md has a permissions bullet');
  assert.ok(permissions.includes('committing on the task branch'), permissions);
  const examples = /Examples are ([^.]*)\./.exec(permissions)?.[1] ?? '';
  assert.ok(examples && !/push/.test(examples), `the permission examples name no push: ${examples}`);
});

// Each document covers the start-commit count, the start-commit binding, the claimed-task publish rule, the no-task rule
// and the retry; none says the commits check counts since origin's task branch.
const DOCS = ['docs/readme-reference.md', 'docs/guide.md', 'docs/workflows.md', 'docs/capabilities.md', 'components/authoring/hb-archon/examples.md'];
const REQUIRED = [
  ['the start-commit count', 'since the run started'],
  ['the start commit in provenance.json', 'provenance.json'],
  ["the binding to Archon's checkout baseline", "Archon's checkout baseline"],
  ['the claimed-task publish rule', 'for a claimed task'],
  ['the no-task rule', 'never published'],
  ['the retry after a refused publish', 'retried with `hb run --check <run-id>` once its cause is fixed'],
];
for (const doc of DOCS) {
  test(`${doc} describes the start-commit rule, the claimed-task publish and the retry`, () => {
    const text = (doc === 'docs/guide.md' ? guideText() : read(doc)).replace(/\s+/g, ' ');
    for (const [what, phrase] of REQUIRED) assert.ok(text.includes(phrase), `${doc} covers ${what}: "${phrase}"`);
    assert.doesNotMatch(text, /since origin\/hb\/task/, `${doc} does not count since origin's task branch`);
    assert.doesNotMatch(text, /commits?[^.]{0,80}since origin/, `${doc} does not count commits since origin`);
    assert.doesNotMatch(text, /gate\.mjs commits "origin\//, `${doc} does not pass an origin ref to the commits check`);
  });
}
